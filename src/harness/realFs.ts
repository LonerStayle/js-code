/**
 * src/harness/realFs.ts — 실제 파일시스템 백엔드 (TS 신규 — 파이썬 원본 없음).
 *
 * World.fs(Map<string, FileEntry>)와 같은 표면을 가진 디스크 파사드.
 * fsTools·reminders(at멘션)·context(전처리)가 전부 Map API(get/has/set/keys/size)로만
 * 접근하므로, 이 파사드를 꽂으면 나머지 코드 변경 없이 실제 폴더를 편집하게 된다.
 * "파일시스템만 진짜, 루프 장치(SR·캐시 관측·MCP 시뮬)는 그대로"가 설계 의도.
 *
 * 안전 장치:
 *   - 루트 밖 경로: 읽기는 miss(has=false), 쓰기는 예외 — 루트 밖은 절대 못 건드린다
 *   - clear()는 예외 — resetFs류가 실 폴더를 비우는 사고 방지
 *   - .env는 목록·읽기에서 제외 (키 유출 방지), .git/node_modules 등은 워크 제외
 *   - 바이너리·1MB 초과 파일은 내용 대신 표지 문자열
 *   - mtime은 디스크 stat(mtimeMs)이 단일 진실 — 하드 게이트2(낡은 읽기)가 실제
 *     외부 편집(에디터·린터)에도 그대로 작동한다
 */
import * as nodeFs from 'node:fs'
import * as nodePath from 'node:path'
import { exec } from 'node:child_process'
import type { FileEntry } from './state.js'
import type { CommandResult } from './fsTools.js'

const IGNORE_DIRS = new Set([
  '.git', 'node_modules', '__pycache__', '.venv', 'venv', 'dist', 'build', '.next', '.worktrees',
])
const IGNORE_FILES = new Set(['.env', '.DS_Store'])
const MAX_READ_BYTES = 1024 * 1024 // 이보다 크면 내용 대신 표지 (READ_MAX_LINES는 그 뒤 줄 단위 상한)

export class RealFsMap implements Map<string, FileEntry> {
  readonly root: string

  constructor(root: string) {
    this.root = nodePath.resolve(root)
    if (!nodeFs.existsSync(this.root) || !nodeFs.statSync(this.root).isDirectory()) {
      throw new Error(`실제 FS 루트가 디렉토리가 아닙니다: ${this.root}`)
    }
  }

  /** 루트 안 절대경로면 그 경로, 밖이면 null (경로 탈출 차단) */
  private contain(p: string): string | null {
    const abs = nodePath.resolve(p)
    return abs === this.root || abs.startsWith(this.root + nodePath.sep) ? abs : null
  }

  has(key: string): boolean {
    const abs = this.contain(key)
    if (!abs || IGNORE_FILES.has(nodePath.basename(abs))) return false
    try {
      return nodeFs.statSync(abs).isFile()
    } catch {
      return false
    }
  }

  get(key: string): FileEntry | undefined {
    const abs = this.contain(key)
    if (!abs || !this.has(key)) return undefined
    const st = nodeFs.statSync(abs)
    let content: string
    if (st.size > MAX_READ_BYTES) {
      content = `(파일이 너무 큽니다: ${st.size} bytes — 표시 생략)`
    } else {
      const buf = nodeFs.readFileSync(abs)
      content = buf.subarray(0, 8192).includes(0)
        ? `(바이너리 파일: ${st.size} bytes)`
        : buf.toString('utf8')
    }
    return { content, mtime: st.mtimeMs }
  }

  set(key: string, value: FileEntry): this {
    const abs = this.contain(key)
    if (!abs) throw new Error(`루트(${this.root}) 밖 경로에는 쓸 수 없습니다: ${key}`)
    if (IGNORE_FILES.has(nodePath.basename(abs))) {
      throw new Error(`보호된 파일에는 쓸 수 없습니다: ${key}`)
    }
    nodeFs.mkdirSync(nodePath.dirname(abs), { recursive: true })
    // value.mtime(목 논리시계)은 무시 — 실제 mtime은 디스크가 결정하고 get()이 stat으로 읽는다
    nodeFs.writeFileSync(abs, value.content, 'utf8')
    return this
  }

  delete(key: string): boolean {
    const abs = this.contain(key)
    if (!abs || !this.has(key)) return false
    nodeFs.unlinkSync(abs)
    return true
  }

  clear(): void {
    throw new Error('실제 FS 모드에서는 clear() 금지 — 실 폴더 삭제 방지')
  }

  private *walk(dir: string): Generator<string> {
    let entries: nodeFs.Dirent[]
    try {
      entries = nodeFs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const d of [...entries].sort((a, b) => a.name.localeCompare(b.name))) {
      if (d.isDirectory()) {
        if (!IGNORE_DIRS.has(d.name)) yield* this.walk(nodePath.join(dir, d.name))
      } else if (d.isFile() && !IGNORE_FILES.has(d.name)) {
        yield nodePath.join(dir, d.name)
      }
    }
  }

  *keys(): IterableIterator<string> {
    yield* this.walk(this.root)
  }

  get size(): number {
    let n = 0
    for (const _ of this.keys()) n += 1
    return n
  }

  *entries(): IterableIterator<[string, FileEntry]> {
    for (const k of this.keys()) {
      const v = this.get(k)
      if (v) yield [k, v]
    }
  }

  *values(): IterableIterator<FileEntry> {
    for (const [, v] of this.entries()) yield v
  }

  forEach(cb: (value: FileEntry, key: string, map: Map<string, FileEntry>) => void, thisArg?: unknown): void {
    for (const [k, v] of this.entries()) cb.call(thisArg, v, k, this)
  }

  [Symbol.iterator](): IterableIterator<[string, FileEntry]> {
    return this.entries()
  }

  readonly [Symbol.toStringTag] = 'RealFsMap'
}

/**
 * 실제 셸 실행 — run_command의 실FS 모드 구현. cwd=루트, 60초 타임아웃, 출력 10MB 상한
 * (최종 tool_result 상한은 8단계 매퍼 mapBashResult의 BASH_MAX_RESULT_CHARS가 담당).
 * ⚠ acceptAll 권한 모드에서는 모델이 임의 명령을 실행한다 — 끄려면 --no-shell.
 */
export function realRunCommand(root: string, command: string): Promise<CommandResult> {
  return new Promise((resolve) => {
    exec(command, { cwd: root, timeout: 60_000, maxBuffer: 10 * 1024 * 1024 }, (err, stdout, stderr) => {
      const killed = err !== null && (err as { killed?: boolean }).killed === true
      const code = err === null ? 0
        : typeof (err as { code?: unknown }).code === 'number' ? ((err as { code: number }).code) : 1
      resolve({
        stdout: stdout ?? '',
        stderr: (stderr ?? '') + (killed ? '\n(60초 타임아웃으로 중단됨)' : ''),
        exit_code: code,
      })
    })
  })
}
