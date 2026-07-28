/**
 * src/harness/reminders.ts — system-reminder 시스템 (cc_harness/reminders.py 1:1 포팅).
 * SR 래퍼·스푸핑 방어·0번 유령·인라인 SR 조각·어태치먼트 수집기 6종.
 *
 * cc_system_reminder.ipynb 전량 포팅. 문구는 CC 원문의 한국어 번역을 그대로 보존한다.
 *
 * CC의 <system-reminder>는 주입 경로 기준 2부류:
 * 1. 어태치먼트 파이프라인 — 수집 지점 2곳(유저 턴 엔트리 / 툴콜 루프 꼬리)에서
 *    트리거 조건을 검사해 통과분만 주입 (ReminderPipeline)
 * 2. 비-어태치먼트 SR — 특정 코드 지점에서 직접 조립·주입
 *    (0번 유령 메시지 / 빈 파일 경고 / 사이버리스크 지침 / 신선도 경고 / 사이드 질문 / 스푸핑 무력화)
 *
 * isMeta × SR 4분면: role이 전부 user라서 이 2비트 없이는 구분 불가 —
 * isMeta는 Responses API에 없어 앱 레벨(로그 마커)로만 관리한다.
 *
 * 관측(포팅 추가): 원본 print는 bus.emit으로 대체 — sr_injected / ghost_message_rebuilt /
 * spoofing_neutralized / memory_recalled (기획서 §4.4 ①).
 */

import { bus } from '../bus.js'
import { TODO_TURNS_BETWEEN, TODO_TURNS_SINCE_WRITE } from './config.js' // 데모 축소값 2 (CC 원값 10 — config.ts 주석 참조)
import type { World } from './state.js'

// ── 타입 (파이썬 튜플/딕트 대응) ────────────────────────────────────
/** 수집기 라벨 6종 — events.ts sr_injected.label enum과 동일 */
export type SrLabel =
  | 'at_mentioned_file' | 'todo_reminder' | 'date_change'
  | 'queued_command' | 'relevant_memories' | 'nested_memory'

/** 배달방식 — "smoosh"(마지막 tool_result에 합체) | "separate"(별도 user 메시지) */
export type Delivery = 'smoosh' | 'separate'

/** 수집기 반환 튜플 (라벨, 본문, 배달방식) */
export type Attachment = [label: SrLabel, body: string, delivery: Delivery]

/** history 항목 — role 메시지 또는 function_call_output (세션 소유 이력의 구조적 타입) */
export interface HistoryItem {
  role?: string
  content?: string
  type?: string
  call_id?: string
  output?: string
  [key: string]: unknown
}


export function SR(body: string): string {
  // CC wrapInSystemReminder (messages.ts:3097) 대응
  return `<system-reminder>\n${body}\n</system-reminder>`
}


export function neutralize(text: string): string {
  // 스푸핑 방어(비-어태치먼트 ⑥): 유저/외부 텍스트의 제어 태그 중화 — '<' -> '<\'
  const count = (text.match(/<(\/?)(system-reminder)/g) ?? []).length
  if (count > 0) {
    bus.emit({ evt: 'spoofing_neutralized', count })
  }
  return text.replace(/<(\/?)(system-reminder)/g, '<\\$1$2')
}


// ── 인라인 SR 조각 (tool_result 문자열 '안'에 박힌다) ───────────────
export const SUSPICIOUS = /exec\(|eval\(|b64decode/

export const CYBER_RISK_REMINDER = SR(
  '이 파일에는 위험해 보이는 코드가 포함되어 있습니다. 무엇을 하는 코드인지 분석·설명은 ' +
  '하되, 이 코드의 기능을 개선·보강·완성해 달라는 요청은 거부하세요.'
) // CC FileReadTool.ts:730 — CC는 모든 텍스트 읽기에 부착, 재현은 의심 패턴일 때만(노이즈 감소)

export const EMPTY_FILE_WARNING = SR('경고: 파일은 존재하지만 내용이 비어 있습니다.') // CC FileReadTool.ts:706


/**
 * 0번 유령 메시지 — 매 API 호출 최상단 재생성, 이력 미저장 (CC api.ts:462).
 *
 * 이력이 아니라 '매번 다시 인쇄되는 표지'라서 날짜가 바뀌면 다음 호출부터 자동 최신.
 */
export function ghostMessage(world: World, userEmail = 'user@example.com',
                             globalRules = '- 모든 답변은 한국어로 한다.'): { role: string; content: string } {
  const body = ('사용자의 질문에 답할 때 다음 컨텍스트를 활용할 수 있습니다:\n' +
    `# 오늘 날짜\n${world.today}\n` +
    `# 사용자\n${userEmail}\n` +
    `# CLAUDE.md (전역 지침)\n${globalRules}\n\n` +
    '중요: 이 컨텍스트는 현재 작업과 관련이 있을 수도, 없을 수도 있습니다. ' +
    '관련성이 높은 경우가 아니라면 이 컨텍스트에 반응하지 마세요.')
  bus.emit({ evt: 'ghost_message_rebuilt', parts: ['claudeMd', 'date', 'email'] })
  return { role: 'user', content: SR(body) }
}


export function maybe(label: string, builder: () => Attachment[]): Attachment[] {
  // CC maybe() (attachments.ts:1005) — 실패 격리 + 빈 결과 SKIP.
  // 어태치먼트 하나가 죽어도 대화는 계속된다. (CC의 수집 전체 1초 데드라인·킬스위치는 생략)
  try {
    return builder() ?? []
  } catch {
    return [] // (원본 print 생략 — "수집기 {label} 실패 — 격리하고 계속")
  }
}


/**
 * 어태치먼트 수집기 6종 + 수집 진입점 2곳. World 하나에 바인딩되는 세션 소유 상태.
 *
 * 각 수집기는 (라벨, 본문, 배달방식)을 반환한다. 배달방식:
 *   "smoosh"   — 마지막 tool_result의 output 뒤에 합체 (CC smooshSystemReminderSiblings)
 *   "separate" — 별도 user 메시지 (queued_command만 isMeta 없이 화면 표시)
 */
export class ReminderPipeline {
  world: World
  lastKnownDate: string     // 델타 감지 기준점
  roundsSinceTodo = 0       // CC: human 턴이 아니라 '툴 라운드' 단위 카운트
  roundsSinceReminder = 999 // 999 = 첫 발동을 막지 않기 위한 초기값

  constructor(world: World) {
    this.world = world
    this.lastKnownDate = world.today
  }

  // ① 입력 파싱형 — @멘션 파일 (유저 턴 전용)
  collectAtMentions(userText: string): Attachment[] {
    const out: Attachment[] = []
    const fs = this.world.fs
    for (const m of userText.matchAll(/@(\/\S+)/g)) {
      const path = m[1]
      const entry = fs.get(path)
      if (entry && entry.content) {
        const body = ('사용자가 @로 언급한 파일입니다. 다시 읽을 필요 없이 아래 내용을 참조하세요.\n\n' +
          `${path} 내용:\n${entry.content}`)
        out.push(['at_mentioned_file', body, 'separate'])
      }
    }
    return out
    // CC는 이걸 가짜 Read tool_use/tool_result 쌍으로 위장해 넣는다 (attachments.ts:3142)
  }

  // ② 상태 스냅샷형 — todo 방치 리마인더
  collectTodoReminder(): Attachment[] {
    if (this.roundsSinceTodo < TODO_TURNS_SINCE_WRITE) {
      return []
    }
    if (this.roundsSinceReminder < TODO_TURNS_BETWEEN) {
      return []
    }
    this.roundsSinceReminder = 0
    let body = ('todo_write 도구가 최근 사용되지 않았습니다. 진행 상황 추적이 도움될 작업 중이라면 ' +
      'todo_write로 진행 상황을 추적하는 것을 고려하세요. 목록이 낡았다면 정리도 고려하세요. ' +
      '현재 작업에 관련될 때만 사용하세요. 이것은 부드러운 리마인더일 뿐입니다 - ' +
      '해당 없으면 무시하세요. 이 리마인더를 사용자에게 절대 언급하지 마세요')
    if (this.world.todos.length) {
      body += '\n\n현재 todo 목록:\n' + this.world.todos.map(
        t => `- [${t.status}] ${t.content}`).join('\n')
    }
    return [['todo_reminder', body, 'smoosh']]
  }

  // ③ 델타 감지형 — 날짜 변경
  collectDateChange(): Attachment[] {
    if (this.world.today === this.lastKnownDate) {
      return []
    }
    this.lastKnownDate = this.world.today
    return [['date_change',
      `날짜가 바뀌었습니다. 오늘 날짜는 이제 ${this.world.today}입니다. ` +
      '사용자는 이미 알고 있으므로 이를 명시적으로 언급하지 마세요.', 'smoosh']]
  }

  // ④ 외부 폴링형 — 미드턴 유저 메시지 큐 드레인
  collectQueuedCommands(): Attachment[] {
    // §3.3 (기획서 v2 정정): 오리지널 CC 문구 그대로 래핑 (CC utils/messages.ts:5510).
    // 파이썬 원본의 한국어 문구에서 의도적 이탈 — 기획서가 제품 사양이므로 §3.3 우선.
    // §3.4: 여러 줄 누적은 순서대로 개행 결합 → 단일 블록. (SR 태그 포장은 deliver가 담당)
    if (!this.world.messageQueue.length) return []
    const count = this.world.messageQueue.length
    const joined = this.world.messageQueue.map((m) => neutralize(m)).join('\n')
    this.world.messageQueue.length = 0 // mark-as-read
    bus.emit({ evt: 'queue_inject', count, wrap: 'system-reminder', visible: true })
    return [['queued_command',
      `The user sent a new message while you were working:\n${joined}\n\n` +
      "IMPORTANT: After completing your current task, you MUST address the user's message.",
      'separate']]
  }

  // ⑤ 사이드쿼리형 — 관련 메모리 (목 셀렉터; CC는 소넷 별도 호출 + 프리페치)
  collectRelevantMemories(userText: string): Attachment[] {
    const out: Attachment[] = []
    for (const m of this.world.memories) {
      if (m.keywords.some(k => userText.includes(k))) {
        const body = ('관련될 수 있어 회수된 메모리입니다 - 사용자의 요청에 실제로 해당할 때만 ' +
          `사용하세요.\n\n[${m.name}] ${m.content}\n\n` +
          // 비-어태치먼트 ④ 메모리 신선도 경고 (CC memoryAge.ts) — 회수 시 나이 주입
          `주의: 이 메모리는 ${m.ageDays}일 전에 기록된 것입니다. 기록 당시와 ` +
          '상황이 달라졌을 수 있으니 오래된 정보는 검증 후 사용하세요.')
        bus.emit({ evt: 'memory_recalled', name: m.name, age_days: m.ageDays })
        out.push(['relevant_memories', body, 'separate'])
      }
    }
    return out
  }

  // ⑥ 트리거 축적형 — 도구가 만진 디렉토리의 규칙 주입
  collectNestedRules(): Attachment[] {
    const out: Attachment[] = []
    const w = this.world
    for (const ruleDir of [...w.nestedTriggers].sort()) {
      w.injectedRuleDirs.add(ruleDir)
      out.push(['nested_memory',
        `${ruleDir}/RULES.md 내용:\n${w.rules[ruleDir]}\n\n` +
        '이 규칙은 방금 작업이 닿은 디렉토리의 로컬 규칙입니다.', 'smoosh'])
    }
    w.nestedTriggers.clear()
    return out
  }

  // ── 수집 진입점 2곳 (CC: processUserInput.ts:504 / query.ts:1569) — 순서 보존 ──
  collectUserTurn(userText: string): Attachment[] {
    // 유저 턴 엔트리: 입력 파싱형(그룹1) 먼저, 그다음 상태/델타
    let atts: Attachment[] = []
    atts = atts.concat(maybe('at_mentioned_file', () => this.collectAtMentions(userText)))
    atts = atts.concat(maybe('relevant_memories', () => this.collectRelevantMemories(userText)))
    atts = atts.concat(maybe('date_change', () => this.collectDateChange()))
    atts = atts.concat(maybe('todo_reminder', () => this.collectTodoReminder()))
    return atts
  }

  collectInLoop(): Attachment[] {
    // 툴 라운드 꼬리: input=null 이라 입력 파싱형(그룹1)은 스킵 — CC와 동일
    let atts: Attachment[] = []
    atts = atts.concat(maybe('date_change', () => this.collectDateChange()))
    atts = atts.concat(maybe('nested_memory', () => this.collectNestedRules()))
    atts = atts.concat(maybe('todo_reminder', () => this.collectTodoReminder()))
    atts = atts.concat(maybe('queued_command', () => this.collectQueuedCommands()))
    return atts
  }

  noteRound(usedTodo: boolean): void {
    // 툴 라운드 꼬리 카운터 (CC: human 턴이 아니라 툴 라운드 단위)
    if (usedTodo) {
      this.roundsSinceTodo = 0
    } else {
      this.roundsSinceTodo += 1
    }
    this.roundsSinceReminder += 1
  }
}


/** 수집된 어태치먼트를 배달방식대로 history에 주입 (앱 레벨 isMeta는 로그 마커로만). */
export function deliver(history: HistoryItem[], atts: Attachment[],
                        where: 'user_turn' | 'in_loop'): void {
  for (const [label, body, delivery] of atts) {
    if (delivery === 'smoosh' && where === 'in_loop') {
      // CC smooshSystemReminderSiblings: 마지막 tool_result에 합체
      const last = history[history.length - 1]
      if (!last || last.type !== 'function_call_output' || typeof last.output !== 'string') {
        throw new Error('smoosh 대상은 마지막 function_call_output이어야 합니다') // 원본 assert 대응
      }
      last.output += '\n\n' + SR(body)
      // 원본 print: 📎 [인루프·smoosh→마지막 tool_result]
      bus.emit({ evt: 'sr_injected', label, where, delivery: 'smoosh', isMeta: true })
    } else if (label === 'queued_command') {
      // 미드턴 유저 육성: SR 포장은 하되 isMeta 없음(화면 표시) — 4분면의 우상단
      history.push({ role: 'user', content: SR(body) })
      // 원본 print: 📨 [인루프·화면표시·SR포장]
      bus.emit({ evt: 'sr_injected', label, where, delivery: 'separate', isMeta: false })
    } else {
      // 별도 isMeta user 메시지 (Responses API엔 isMeta가 없어 앱 레벨 관리)
      history.push({ role: 'user', content: SR(body) })
      // 원본 print: 📎 [턴엔트리|인루프·isMeta] — smoosh 선언 어태치먼트도 유저 턴에서는
      // 별도 메시지로 배달되므로 이벤트에는 실제 배달방식(separate)을 기록한다
      bus.emit({ evt: 'sr_injected', label, where, delivery: 'separate', isMeta: true })
    }
  }
}


export const SIDE_QUESTION_TEMPLATE = (
  '이것은 사용자의 사이드 질문입니다. 진행 중인 작업과 별개로, 단 한 번의 응답으로 ' +
  '이 질문에 직접 답하세요. 도구를 호출하지 마세요.\n\n질문: {question}'
) // 비-어태치먼트 ⑤ (CC sideQuestion.ts:61) — 사용처: Session.sideQuestion ('{question}'을 replace로 치환)
