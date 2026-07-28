/**
 * src/harness/fsTools.ts — cc_harness/fs_tools.py 1:1 포팅.
 *
 * 파일시스템 도구 한 벌 — 소프트 넛지 / 하드 게이트 / 인라인 SR을 스위치로 합성.
 *
 * cc_tools.py의 read/edit/write '한 벌 + 스위치 2개' 설계를 보존하되,
 * 전역 dict 대신 World(세션 소유)에 바인딩되는 FsTools 클래스로 승격했다.
 * cc_system_reminder.ipynb의 인라인 SR(빈 파일·사이버리스크)과 nested-rule 트리거(_touch)도
 * 같은 도구 구현 안에 스위치로 합류한다.
 *
 * 관측 (기획서 §4.4 ③): 게이트 판정 → edit_gate_result, 편집 성공 자가갱신 → state_self_updated,
 * 소프트 넛지 발동 → nudge_emitted. 코어는 화면을 모른다 — 오직 bus.emit()만 (§1.4 경계 규칙).
 */
import { bus } from '../bus.js'
import { GLOB_LIMIT, GREP_HEAD_LIMIT, READ_MAX_LINES } from './config.js'
import { realRunCommand } from './realFs.js'
import { CYBER_RISK_REMINDER, EMPTY_FILE_WARNING, SUSPICIOUS } from './reminders.js'
import type { World } from './state.js'

export const TRUNCATION_NUDGE = '(결과가 잘렸습니다. 더 구체적인 경로나 패턴을 사용해 보세요.)'
export const FILE_UNCHANGED_STUB =
  '마지막으로 읽은 이후 파일이 변하지 않았습니다. 이 대화의 앞선 Read 결과 내용이 ' +
  '여전히 유효합니다 - 다시 읽지 말고 그것을 참조하세요.'

// ── 파이썬 stdlib 대응 헬퍼 (re.escape / str.splitlines / str.count / repr) ──

function escapeRegex(ch: string): string {
  // re.escape 대응 — 정규식 특수문자 이스케이프
  return ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function splitLines(s: string): string[] {
  // str.splitlines() 대응 — 끝의 개행은 빈 줄을 만들지 않는다 ("a\nb\n" → ['a','b'], "" → [])
  if (s === '') return []
  const lines = s.split('\n')
  if (lines[lines.length - 1] === '') lines.pop()
  return lines
}

function countOccurrences(s: string, sub: string): number {
  // str.count 대응 — 비중첩 카운트. 파이썬 특례: 빈 문자열은 len+1
  if (sub === '') return s.length + 1
  let n = 0
  let i = 0
  while ((i = s.indexOf(sub, i)) !== -1) {
    n += 1
    i += sub.length
  }
  return n
}

function pyListRepr(items: string[]): string {
  // 파이썬 f-string의 리스트 표기(repr) 대응 — ['a', 'b'] — 도구 결과 문구 보존용
  return '[' + items.map((s) => `'${s.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`).join(', ') + ']'
}

// ── difflib.get_close_matches 대응 (오타 넛지용) ────────────────────
// SequenceMatcher.ratio()의 matching-blocks 알고리즘 축약 이식.
// (junk/autojunk 휴리스틱은 생략 — 경로 길이 < 200이라 원본에서도 미발동)

function findLongestMatch(
  a: string, b: string, alo: number, ahi: number, blo: number, bhi: number,
  b2j: Map<string, number[]>,
): [number, number, number] {
  let besti = alo
  let bestj = blo
  let bestsize = 0
  let j2len = new Map<number, number>()
  for (let i = alo; i < ahi; i++) {
    const newj2len = new Map<number, number>()
    for (const j of b2j.get(a[i]) ?? []) {
      if (j < blo) continue
      if (j >= bhi) break
      const k = (j2len.get(j - 1) ?? 0) + 1
      newj2len.set(j, k)
      if (k > bestsize) {
        besti = i - k + 1
        bestj = j - k + 1
        bestsize = k
      }
    }
    j2len = newj2len
  }
  return [besti, bestj, bestsize]
}

function sequenceRatio(a: string, b: string): number {
  // ratio = 2*M/T (M = 매칭 블록 총 길이, T = 두 문자열 길이 합)
  const b2j = new Map<string, number[]>()
  for (let j = 0; j < b.length; j++) {
    const arr = b2j.get(b[j])
    if (arr) arr.push(j)
    else b2j.set(b[j], [j])
  }
  let total = 0
  const queue: [number, number, number, number][] = [[0, a.length, 0, b.length]]
  while (queue.length) {
    const [alo, ahi, blo, bhi] = queue.pop()!
    const [i, j, k] = findLongestMatch(a, b, alo, ahi, blo, bhi, b2j)
    if (k > 0) {
      total += k
      queue.push([alo, i, blo, j], [i + k, ahi, j + k, bhi])
    }
  }
  const t = a.length + b.length
  return t ? (2 * total) / t : 1
}

function getCloseMatches(word: string, possibilities: string[], n = 1, cutoff = 0.6): string[] {
  const scored: [number, string][] = []
  for (const x of possibilities) {
    const r = sequenceRatio(x, word)
    if (r >= cutoff) scored.push([r, x])
  }
  scored.sort((p, q) => q[0] - p[0]) // 동점은 원래 순서 유지 (sort 안정성)
  return scored.slice(0, n).map(([, x]) => x)
}

// ── glob 번역 ───────────────────────────────────────────────────────

function globToRegex(pattern: string): RegExp {
  // fnmatch는 '**'를 모르고 '*'가 '/'를 넘어가 버림 → 진짜 glob 의미론으로 번역
  // '**/' = 0개 이상의 디렉토리, '*' = '/' 제외 임의 문자열
  let out = ''
  let i = 0
  while (i < pattern.length) {
    if (pattern.slice(i, i + 3) === '**/') {
      out += '(?:.*/)?'
      i += 3
    } else if (pattern.slice(i, i + 2) === '**') {
      out += '.*'
      i += 2
    } else if (pattern[i] === '*') {
      out += '[^/]*'
      i += 1
    } else if (pattern[i] === '?') {
      out += '[^/]'
      i += 1
    } else {
      out += escapeRegex(pattern[i])
      i += 1
    }
  }
  return new RegExp('^' + out + '$')
}

function fnmatch(name: string, pattern: string): boolean {
  // 파이썬 fnmatch.fnmatch 축약 이식 — '*' 임의 문자열, '?' 한 글자, '[seq]'/'[!seq]' 문자 클래스
  let out = ''
  let i = 0
  while (i < pattern.length) {
    const c = pattern[i]
    if (c === '*') {
      out += '.*'
      i += 1
    } else if (c === '?') {
      out += '.'
      i += 1
    } else if (c === '[') {
      let j = i + 1
      if (j < pattern.length && (pattern[j] === '!' || pattern[j] === ']')) j += 1
      while (j < pattern.length && pattern[j] !== ']') j += 1
      if (j >= pattern.length) {
        out += '\\['
        i += 1
      } else {
        let stuff = pattern.slice(i + 1, j).replace(/\\/g, '\\\\')
        if (stuff.startsWith('!')) stuff = '^' + stuff.slice(1)
        out += `[${stuff}]`
        i = j + 1
      }
    } else {
      out += escapeRegex(c)
      i += 1
    }
  }
  return new RegExp(`^(?:${out})$`, 's').test(name)
}

export function numberedLines(lines: string[], start: number, end: number): string {
  // read 결과의 '줄번호+탭' 표시 — 표시용일 뿐 파일 내용이 아니다 (edit description 경고와 한 쌍)
  const out: string[] = []
  for (let i = start; i < end; i++) out.push(`${String(i + 1).padStart(6)}\t${lines[i]}`)
  return out.join('\n')
}

/** 목 셸 결과 구조체 — 8단계 도구별 매퍼(pipeline.mapBashResult)가 접는 입력. 키는 파이썬 dict 원형 유지 */
export interface CommandResult {
  stdout: string
  stderr: string
  exit_code: number
}

export class FsTools {
  /**
   * World 1개에 바인딩된 FS 도구 묶음.
   *
   * 스위치 3개:
   *   nudges    → 소프트 넛지 (오타 제안·재읽기 스텁·잘림 리다이렉트)
   *   gates     → 하드 readFileState 게이트 (읽기 강제·낡은읽기·성공 후 자가갱신)
   *   inlineSr  → 빈 파일 경고·사이버리스크 지침을 tool_result 안에 인라인
   * 셋 다 끄면 게이트도 넛지도 없는 맨몸 도구.
   */

  world: World
  nudges: boolean
  gates: boolean
  inlineSr: boolean
  trackRules: boolean // nested-rule 트리거 적립 (리마인더 ⑥용)

  constructor(
    world: World,
    opts: { nudges?: boolean; gates?: boolean; inlineSr?: boolean; trackRules?: boolean } = {},
  ) {
    this.world = world
    this.nudges = opts.nudges ?? true
    this.gates = opts.gates ?? true
    this.inlineSr = opts.inlineSr ?? true
    this.trackRules = opts.trackRules ?? true
  }

  private touch(path: string): void {
    if (this.trackRules) this.world.touch(path)
  }

  // ── read/edit/write 한 벌 ──────────────────────────────────────
  readFile(filePath: string, offset?: number, limit?: number): string {
    const w = this.world
    if (!filePath.startsWith('/')) {
      // 입장권 검사: read의 입장권은 '절대경로' — 지어낼 수 없고 앞 단계 출력에서 조달해야 한다
      return 'ERROR: file_path는 상대경로가 아닌 절대경로여야 합니다.'
    }
    if (!w.fs.has(filePath)) {
      if (this.nudges) {
        const close = getCloseMatches(filePath, [...w.fs.keys()], 1)
        if (close.length) {
          bus.emit({ evt: 'nudge_emitted', type: 'typo_suggest', detail: `${filePath} → ${close[0]}` })
        }
        const hint = close.length ? ` 혹시 ${close[0]} 파일을 찾으시나요?` : ''
        return `ERROR: 파일이 존재하지 않습니다.${hint}` // 오타 넛지 (CC suggestPathUnderCwd)
      }
      return 'ERROR: 파일이 존재하지 않습니다.'
    }

    this.touch(filePath)
    const entry = w.fs.get(filePath)!

    if (this.inlineSr && entry.content === '') {
      // 빈 파일 인라인 경고 — 결과 자체가 경고 SR (CC FileReadTool.ts:706)
      if (this.gates) {
        w.readFileState.set(filePath, { timestamp: entry.mtime, isPartialView: false })
      }
      return EMPTY_FILE_WARNING
    }

    const lines = splitLines(entry.content)
    const start = offset ? offset - 1 : 0
    let end = limit ? Math.min(start + limit, lines.length) : lines.length
    end = Math.min(end, start + READ_MAX_LINES)
    // 부분읽기 판정: 파라미터 사용 여부가 아니라 '실제로 안 본 줄이 있는가' —
    // offset=1·limit=2000처럼 전체를 커버하는 읽기는 '읽음'으로 인정 (게이트 교착 방지)
    const isPartial = start > 0 || end < lines.length

    // 재읽기 절약 스텁 — 같은 범위 + 파일 안 바뀜이면 본문 대신 스텁 한 줄 (소프트 넛지).
    // 스텁도 '읽기'다 — CC처럼 readFileState는 갱신하고 표시만 절약한다 (게이트 교착 방지)
    const lr = w.lastRead.get(filePath)
    if (this.nudges && lr && lr[0] === entry.mtime && lr[1] === (offset ?? null) && lr[2] === (limit ?? null)) {
      if (this.gates) {
        w.readFileState.set(filePath, { timestamp: entry.mtime, isPartialView: isPartial })
      }
      bus.emit({ evt: 'nudge_emitted', type: 'reread_stub', detail: `${filePath}: 같은 범위 재읽기 → 스텁 반환` })
      return FILE_UNCHANGED_STUB
    }

    let body = numberedLines(lines, start, end)
    if (end < lines.length && this.nudges) {
      // 에러 리다이렉트: 막지 않고 '대신 이렇게'를 결과에 심는다
      body +=
        '\n... (파일에 더 많은 줄이 있습니다. offset/limit 파라미터로 필요한 부분만 ' +
        '읽거나, 파일 통독 대신 특정 내용을 검색하세요.)'
      bus.emit({ evt: 'nudge_emitted', type: 'read_redirect', detail: `${filePath}: ${end}/${lines.length}줄에서 잘림` })
    }
    if (this.inlineSr && SUSPICIOUS.test(entry.content)) {
      // 사이버리스크 인라인 지침 — 결과 꼬리에 부착 (CC FileReadTool.ts:730)
      body += '\n' + CYBER_RISK_REMINDER
    }
    if (this.gates) {
      // readFileState 기록 — 부분읽기는 isPartialView=true (게이트에서 '읽음' 불인정)
      w.readFileState.set(filePath, { timestamp: entry.mtime, isPartialView: isPartial })
    }
    if (this.nudges) {
      w.lastRead.set(filePath, [entry.mtime, offset ?? null, limit ?? null])
    }
    return body
  }

  writeGates(filePath: string): string | null {
    // (파이썬 _write_gates — 세션의 2단계 validator도 이 게이트를 선행 검사로 재사용하므로 public)
    // edit·write 공용 2중 게이트 — 에러 문구는 CC 원문 번역. 판정마다 edit_gate_result 방출 (§4.4 ③)
    const st = this.world.readFileState.get(filePath)
    const fileMtime = this.world.fs.get(filePath)!.mtime
    if (st === undefined || st.isPartialView) {
      // 게이트1: 안 읽음 — CC errorCode 6
      bus.emit({
        evt: 'edit_gate_result', path: filePath, gate: 'gate1_not_read',
        st_timestamp: st ? st.timestamp : null, file_mtime: fileMtime,
      })
      return 'ERROR: 파일을 아직 읽지 않았습니다. 쓰기 전에 먼저 읽으세요.'
    }
    if (fileMtime > st.timestamp) {
      // 게이트2: 낡은 읽기 — CC errorCode 7
      bus.emit({
        evt: 'edit_gate_result', path: filePath, gate: 'gate2_stale',
        st_timestamp: st.timestamp, file_mtime: fileMtime,
      })
      return (
        'ERROR: 읽은 이후 파일이 수정되었습니다 - 사용자에 의해서든 린터에 의해서든. ' +
        '쓰기 전에 다시 읽으세요.'
      )
    }
    bus.emit({
      evt: 'edit_gate_result', path: filePath, gate: 'pass',
      st_timestamp: st.timestamp, file_mtime: fileMtime,
    })
    return null
  }

  /** edit 공통 코어 — 정확 일치 교체. 성공/에러 문자열을 반환한다 (게이트는 호출측 책임). */
  exactReplace(filePath: string, oldString: string, newString: string, replaceAll = false): string {
    const w = this.world
    const content = w.fs.get(filePath)!.content
    const n = countOccurrences(content, oldString)
    if (n === 0) {
      return `ERROR: 바꿀 문자열을 파일에서 찾지 못했습니다.\n문자열: ${oldString}`
    }
    if (n > 1 && !replaceAll) {
      // 다중매칭 넛지 — 복구 방법 2가지를 정확히 알려준다
      bus.emit({ evt: 'nudge_emitted', type: 'multi_match', detail: `${filePath}: ${n}곳 매칭, replace_all=false` })
      return (
        `ERROR: 바꿀 문자열이 ${n}곳에서 발견되었지만 replace_all이 false입니다. ` +
        '전부 바꾸려면 replace_all을 true로 설정하세요. 한 곳만 바꾸려면 ' +
        '컨텍스트를 더 넓혀 대상을 유일하게 지정하세요.'
      )
    }
    // 함수형 치환으로 '$' 패턴 해석 차단 — 파이썬 str.replace(전체 치환)와 동일 의미
    w.fs.set(filePath, { content: content.replaceAll(oldString, () => newString), mtime: w.tick() })
    // ⑧ 기반 신호 — 하드 게이트2·소프트 재읽기 스텁의 판정 입력 (외부 변경은 external_modify가 담당)
    bus.emit({ evt: 'file_mtime_bumped', path: filePath, mtime: w.fs.get(filePath)!.mtime })
    return `${filePath} 파일이 수정되었습니다. ${n}곳을 교체했습니다.`
  }

  editFile(filePath: string, oldString: string, newString: string, replaceAll = false): string {
    // gates=false(소프트): '읽기 강제' 게이트가 없다 — 그런데도 old_string이 파일 원문과
    //   정확히 일치해야 하므로, read 없이 old_string을 지어낼 수 없다 = old_string 자체가 입장권.
    // gates=true(하드): 읽기 강제 + 낡은읽기 게이트 + 성공 후 자가갱신.
    const w = this.world
    if (!w.fs.has(filePath)) {
      return 'ERROR: 파일이 존재하지 않습니다.'
    }
    this.touch(filePath)
    if (this.gates) {
      if (oldString === newString) {
        return 'ERROR: 바꿀 내용이 없습니다: old_string과 new_string이 완전히 동일합니다.'
      }
      const gate = this.writeGates(filePath)
      if (gate) return gate
    }
    const result = this.exactReplace(filePath, oldString, newString, replaceAll)
    if (this.gates && !result.startsWith('ERROR')) {
      // 성공 후 자가갱신 — 연속 edit이 게이트2에 걸리지 않게
      w.readFileState.set(filePath, { timestamp: w.fs.get(filePath)!.mtime, isPartialView: false })
      bus.emit({ evt: 'state_self_updated', path: filePath, new_timestamp: w.fs.get(filePath)!.mtime })
    }
    return result
  }

  writeFile(filePath: string, content: string): string {
    const w = this.world
    this.touch(filePath)
    let msg: string
    if (w.fs.has(filePath)) {
      if (this.gates) {
        const gate = this.writeGates(filePath) // 기존 파일 덮어쓰기 전 같은 2중 검사
        if (gate) return gate
      }
      w.fs.set(filePath, { content, mtime: w.tick() })
      msg = `${filePath} 파일이 수정되었습니다.`
    } else {
      w.fs.set(filePath, { content, mtime: w.tick() })
      msg = `파일이 생성되었습니다: ${filePath}`
    }
    // ⑧ 기반 신호 — edit/write 경로의 mtime 갱신 관측 (외부 변경은 external_modify가 담당)
    bus.emit({ evt: 'file_mtime_bumped', path: filePath, mtime: w.fs.get(filePath)!.mtime })
    if (this.gates) {
      w.readFileState.set(filePath, { timestamp: w.fs.get(filePath)!.mtime, isPartialView: false })
      bus.emit({ evt: 'state_self_updated', path: filePath, new_timestamp: w.fs.get(filePath)!.mtime })
    }
    return msg
  }

  // ── 검색 도구 ──────────────────────────────────────────────────
  globFiles(pattern: string): string {
    const w = this.world
    // 실FS 모드 QoL: 상대 패턴('src/**/*.ts')은 루트 기준 절대 패턴으로 승격
    if (w.realRoot && !pattern.startsWith('/')) pattern = w.realRoot + '/' + pattern
    const regex = globToRegex(pattern)
    const matches = [...w.fs.keys()].filter((p) => regex.test(p))
    if (!matches.length) {
      return '일치하는 파일이 없습니다'
    }
    matches.sort((a, b) => w.fs.get(b)!.mtime - w.fs.get(a)!.mtime) // 수정시간순 — CC와 동일
    if (matches.length > GLOB_LIMIT) {
      bus.emit({ evt: 'nudge_emitted', type: 'truncation', detail: `glob ${pattern}: ${matches.length}개 → 앞 ${GLOB_LIMIT}개만 표시` })
      return matches.slice(0, GLOB_LIMIT).join('\n') + '\n' + TRUNCATION_NUDGE // 잘림 넛지
    }
    return matches.join('\n')
  }

  grepFiles(
    pattern: string,
    path?: string | null,
    glob?: string | null,
    outputMode: string = 'files_with_matches',
    headLimit?: number | null,
  ): string {
    const w = this.world
    const regex = new RegExp(pattern)
    let scope = [...w.fs.keys()].sort().filter((p) => p.startsWith(path || '/'))
    if (glob) {
      scope = scope.filter((p) => fnmatch(p.slice(p.lastIndexOf('/') + 1), glob))
    }
    const fileHits: string[] = []
    const contentLines: string[] = []
    const counts: string[] = []
    for (const p of scope) {
      const lines = splitLines(w.fs.get(p)!.content)
      const hits: [number, string][] = []
      lines.forEach((ln, i) => {
        if (regex.test(ln)) hits.push([i + 1, ln])
      })
      if (hits.length) {
        fileHits.push(p)
        counts.push(`${p}: ${hits.length}`)
        for (const [n, ln] of hits) contentLines.push(`${p}:${n}:${ln}`)
      }
    }
    if (!fileHits.length) {
      return '일치하는 내용이 없습니다'
    }
    // 기본 output_mode가 files_with_matches — "어느 파일인지 먼저, 상세는 그다음"
    // 순서를 처방 문구가 아니라 '기본값'이 만든다 (CC 연계⑤: 그런 처방 문구는 실제로 없음)
    if (outputMode === 'content') {
      const cap = headLimit || GREP_HEAD_LIMIT
      const note =
        contentLines.length > cap ? `\n(전체 ${contentLines.length}줄 중 앞 ${cap}줄만 표시)` : ''
      return contentLines.slice(0, cap).join('\n') + note
    }
    if (outputMode === 'count') {
      return counts.join('\n')
    }
    return `${fileHits.length}개 파일에서 발견\n` + fileHits.join('\n')
  }

  agentSearch(query: string): string {
    // 탈출구의 목적지: 목 서브에이전트. 내부에서 여러 라운드 glob/grep/read를 돌고
    // '요약만' 메인 컨텍스트에 반환한다 (CC 연계⑦ 위임→요약 — 가장 강력한 토큰 절약)
    const w = this.world
    const found = query.match(/[A-Za-z_]{3,}/g)
    const keywords = found && found.length ? found : ['try', 'except', 'raise', 'error']
    const hits: string[] = []
    for (const p of [...w.fs.keys()].sort()) {
      splitLines(w.fs.get(p)!.content).forEach((ln, i) => {
        if (keywords.some((k) => ln.toLowerCase().includes(k.toLowerCase()))) {
          hits.push(`${p}:${i + 1}: ${ln.trim()}`)
        }
      })
    }
    const digest = hits.slice(0, 20).join('\n') || '(키워드 일치 없음)'
    return (
      `[목 서브에이전트] 파일 ${w.fs.size}개를 내부 3라운드(glob -> grep ${pyListRepr(keywords.slice(0, 5))} -> read)로 ` +
      `탐색했습니다. 이 요약만 메인 컨텍스트에 들어갑니다:\n${digest}`
    )
  }

  todoWrite(todos: World['todos']): string {
    this.world.todos = todos
    // 성공 넛지 — 결과 문구가 다음 행동(계속 추적하라)을 지시 (CC TodoWrite 원문 번역)
    return (
      '할 일 목록이 수정되었습니다. 계속 todo 목록으로 진행 상황을 추적하세요. ' +
      '해당된다면 현재 작업을 계속 진행하세요'
    )
  }

  // ── 목 셸 (파이프라인 8단계 매퍼·조건부 동시성 데모용) ─────────
  runCommand(command: string): CommandResult | Promise<CommandResult> {
    // 결과를 '문자열'이 아니라 '구조체'로 반환한다 — 8단계 도구별 매퍼가 이걸 접는다.
    // (문자열 도구는 매퍼가 항등함수라, 구조체 도구가 있어야 매핑 인터페이스의 의미가 보인다)
    const w = this.world
    if (w.realRoot) {
      // 실FS 모드: 진짜 셸 (cwd=루트, 60초 타임아웃) — 목 분기들은 목 전용
      return realRunCommand(w.realRoot, command)
    }
    const cmd = command.trim()
    if (cmd.startsWith('cat ')) {
      const path = cmd.slice('cat '.length).trim()
      if (w.fs.has(path)) {
        return { stdout: w.fs.get(path)!.content, stderr: '', exit_code: 0 }
      }
      return { stdout: '', stderr: `cat: ${path}: No such file or directory`, exit_code: 1 }
    }
    if (cmd.startsWith('ls')) {
      return { stdout: [...w.fs.keys()].sort().join('\n'), stderr: '', exit_code: 0 }
    }
    if (cmd.includes('pytest') || cmd.includes('test')) {
      return {
        stdout: 'collected 3 items\n\ntest_orders.py .F.\n',
        stderr: 'FAILED test_orders.py::test_calc_total - assert 27500 == 25000  # ORDER-482',
        exit_code: 1,
      }
    }
    return { stdout: `$ ${cmd}\n(실행됨)`, stderr: '', exit_code: 0 }
  }

  static readonly READ_ONLY_COMMANDS = new Set(['ls', 'cat', 'head', 'tail', 'pwd'])

  commandIsReadOnly(args: Record<string, unknown>): boolean {
    // CC Bash 조건부 동시성 판정: "이 명령이 읽기 전용인가"만 본다 — 파일 겹침 분석 아님
    const cmd = typeof args.command === 'string' ? args.command : ''
    return FsTools.READ_ONLY_COMMANDS.has(cmd.trim().split(/\s+/)[0])
  }
}
