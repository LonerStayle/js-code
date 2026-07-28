/**
 * 세션 소유 가변 상태 — World 하나에 봉인.
 *
 * 기존 cc_* 모듈·노트북의 전역 가변 상태(FS/LAST_READ/READ_FILE_STATE/TODOS,
 * MOCK_TODAY/RULES/MEMORIES/MESSAGE_QUEUE)를 전부 인스턴스로 승격했다.
 * → 세션 여러 개를 동시에 띄워도 상태가 섞이지 않고, 노트북 재실행에도 안전하다.
 *
 * (파이썬 원본: cc_harness/state.py)
 */
import { bus } from '../bus.js'
import { SOURCE_FS, EXTRA_FILES } from './mockFs.js'
import { RealFsMap } from './realFs.js'

/** 목 FS 항목 — path -> { content, mtime } */
export interface FileEntry {
  content: string
  mtime: number
}

/** 하드 게이트용 읽음 기록 — path -> { timestamp, isPartialView } */
export interface ReadRecord {
  timestamp: number
  isPartialView: boolean
}

/** 소프트 재읽기 스텁 추적 — path -> (mtime, offset, limit) 튜플 */
export type LastRead = [mtime: number, offset: number | null, limit: number | null]

/** todo_write 도구가 쌓는 항목 (schemas.ts TODO_WRITE_TOOL 스키마와 동일) */
export interface TodoItem {
  content: string
  status: 'pending' | 'in_progress' | 'completed'
}

/** 메모리 저장소 항목 — 사이드쿼리형 수집기용 */
export interface Memory {
  name: string
  keywords: string[]
  ageDays: number
  content: string
}

// 디렉토리 규칙 — CC nested CLAUDE.md/rules 대응 (트리거 축적형 수집기용)
export const DEFAULT_RULES: Record<string, string> = {
  '/project/src': '- src의 파이썬 함수를 수정할 때 타입힌트를 유지한다.\n- 함수명은 snake_case로 짓는다.',
}

// 메모리 저장소 — 사이드쿼리형 수집기용 (CC는 소넷 별도 호출, 여기선 키워드 목)
export const DEFAULT_MEMORIES: Memory[] = [
  {
    name: 'deploy-checklist',
    keywords: ['배포'],
    ageDays: 3,
    content: '배포 전에는 반드시 /project/src/app/config.py의 DEBUG를 False로 바꾼다.',
  },
  {
    name: 'style-guide',
    keywords: ['스타일', '컨벤션'],
    ageDays: 40,
    content: '이 프로젝트의 문자열은 작은따옴표를 쓴다.',
  },
]

/** 파이썬 content.strip("\n") 대응 — 양끝의 개행 문자만 제거 */
function stripNewlines(s: string): string {
  return s.replace(/^\n+/, '').replace(/\n+$/, '')
}

/** 목 파일시스템(mtime 포함) + 목 환경(날짜·규칙·메모리·메시지 큐) — 세션 1개가 소유. */
export class World {
  clock = 0
  fs = new Map<string, FileEntry>() // path -> {content, mtime}
  readFileState = new Map<string, ReadRecord>() // 하드 게이트: path -> {timestamp, isPartialView}
  lastRead = new Map<string, LastRead>() // 소프트 재읽기 스텁 추적: path -> (mtime, offset, limit)
  todos: TodoItem[] = []
  // ── 리마인더용 목 환경 ──
  today: string
  rules: Record<string, string>
  nestedTriggers = new Set<string>() // 도구가 만진 새 규칙 디렉토리 적립
  injectedRuleDirs = new Set<string>() // 이미 주입한 디렉토리
  memories: Memory[]
  messageQueue: string[] = [] // 미드턴 유저 메시지 큐
  realRoot: string | null = null // 실FS 모드 루트 (null = 목 orderhub) — TS 신규

  constructor(today = '2026-07-23', seedExtras = true, realRoot: string | null = null) {
    this.today = today
    this.rules = { ...DEFAULT_RULES }
    this.memories = DEFAULT_MEMORIES.map((m) => ({ ...m }))
    if (realRoot) {
      // 실FS 모드: 디스크 파사드를 꽂는다 — 시드 없음(실 폴더가 곧 상태), resetFs 호출 금지
      this.realRoot = new RealFsMap(realRoot).root
      this.fs = new RealFsMap(this.realRoot)
    } else {
      this.resetFs(seedExtras)
    }
  }

  // ── 목 파일시스템 ──
  tick(): number {
    this.clock += 1
    return this.clock
  }

  seed(path: string, content: string): void {
    // 빈 파일은 빈 그대로 (빈 파일 인라인 경고 데모용)
    this.fs.set(path, {
      content: content ? stripNewlines(content) + '\n' : '',
      mtime: this.tick(),
    })
  }

  /** 공통 목 코드베이스(orderhub, 40파일)로 FS를 초기화한다. 시드된 파일 수를 반환. */
  resetFs(seedExtras = true): number {
    this.fs.clear()
    for (const [path, content] of Object.entries(SOURCE_FS)) {
      this.seed(path, content)
    }
    if (seedExtras) {
      for (const [path, content] of Object.entries(EXTRA_FILES)) {
        this.seed(path, content)
      }
    }
    return this.fs.size
  }

  /** 모델 모르게 파일이 바뀌는 상황(사용자 편집·린터) 시뮬레이션 — 하드 게이트2 실습용. */
  externalModify(path: string, content: string): void {
    this.fs.set(path, { content: stripNewlines(content) + '\n', mtime: this.tick() })
    // 원본 print(f"⚡ (외부 수정 발생) {path} — mtime ...") → bus 이벤트
    bus.emit({ evt: 'external_modify', path, new_mtime: this.fs.get(path)!.mtime })
  }

  // ── 외부 사건 시뮬레이션 (리마인더 트리거) ──
  advanceDate(newDate: string): void {
    this.today = newDate
    // (원본 print 생략: "⚡ (외부 사건) 날짜가 {new_date}로 바뀜" — 매칭 이벤트 없음.
    //  주입 시점에는 reminders가 sr_injected{label:'date_change'}를 emit한다)
  }

  queueUserMessage(text: string): void {
    this.messageQueue.push(text)
    // 원본 print(f"⚡ (외부 사건) 작업 중 사용자 메시지 도착: {text!r}") → 큐 접수 피드백 이벤트
    bus.emit({ evt: 'queue_added', index: this.messageQueue.length, text })
  }

  touch(path: string): void {
    // 도구 실행부가 경로를 만질 때 호출 — CC nestedMemoryAttachmentTriggers 대응
    for (const ruleDir of Object.keys(this.rules)) {
      if (path.startsWith(ruleDir) && !this.injectedRuleDirs.has(ruleDir)) {
        this.nestedTriggers.add(ruleDir)
      }
    }
  }
}
