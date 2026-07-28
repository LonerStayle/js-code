/**
 * MCP 등록·해제 — tools 배열을 안 건드리는 델타 고지 (cc_mcp_connect_disconnect 노트북 이식).
 *
 * 세 장치:
 * 1. MCP 도구는 tools 배열에 절대 안 넣는다 (isMcp → 무조건 defer, MCPTool.ts:28)
 * 2. 등록/해제는 대화 꼬리에 append되는 <system-reminder> 델타 메시지(이름만)로 알린다
 * 3. 로드 상태 DB가 없다 — 대화 이력에 남은 델타 메시지 자체가 상태다
 *    (매번 이력을 스캔해 고지 집합을 재구성, 차집합만 새로 흘린다 — toolSearch.ts:646-706)
 *
 * append-only라서 프리픽스가 바이트 단위로 불변 → 캐시가 안 깨진다.
 *
 * (파이썬 원본: cc_harness/mcp.py — 델타 고지 문구·헤더 원문 보존)
 */
import { bus } from '../bus.js'
// 타 모듈 계약 가정: registry.ts가 MCP_SERVERS: Record<string, DeferredTool[]>를 export한다.
// (원본은 ALL_MCP_TOOLS도 import하지만 이 모듈에선 미사용 — TS unused import라 생략)
import { MCP_SERVERS, type DeferredTool } from './registry.js'

// 델타 헤더 — CC 영문 원문 그대로 보존 (messages.ts:4178-4193). 번역 금지.
export const ADDED_HEADER = 'The following deferred tools are now available via ToolSearch'
export const REMOVED_HEADER = 'The following deferred tools are no longer available (their MCP server disconnected)'
const NAME_RE = /^mcp__[A-Za-z0-9_]+$/
// ↑ 한계: 델타 고지 대상이 mcp__ 이름으로 한정된다. 일반 deferred 도구까지 고지하려면
//   정규식을 레지스트리에서 받은 이름 집합 매칭으로 바꿔야 한다 (현재는 CC 재현 범위 유지).

export function renderDelta(added: string[], removed: string[]): string {
  // 클로드코드 messages.ts:4178-4193 렌더링 문구 보존
  const parts: string[] = []
  if (added.length > 0) {
    parts.push(
      ADDED_HEADER + '. Their schemas are NOT loaded — '
      + 'call tool_search with query "select:<name>" before use:\n' + added.join('\n'),
    )
  }
  if (removed.length > 0) {
    parts.push(
      REMOVED_HEADER + '. Do not search for them — tool_search will return no match:\n'
      + removed.join('\n'),
    )
  }
  return '<system-reminder>\n' + parts.join('\n\n') + '\n</system-reminder>'
}

/** 이력의 델타 메시지들을 순서대로 재생해 '이미 고지한 이름 집합'을 재구성 (toolSearch.ts:655-663). */
export function announcedNames(inputList: readonly unknown[]): Set<string> {
  const announced = new Set<string>()
  for (const item of inputList) {
    // 파이썬은 dict 여부로 모델 출력(reasoning, function_call 등)을 걸렀다 —
    // TS에선 전부 객체라서 role === 'user' 검사가 같은 필터 역할을 한다
    if (typeof item !== 'object' || item === null) continue
    const rec = item as { role?: unknown; content?: unknown }
    if (rec.role !== 'user') continue
    const text = rec.content
    if (typeof text !== 'string' || !text.includes('<system-reminder>')) continue
    let mode: 'add' | 'remove' | null = null
    for (const rawLine of text.split('\n')) {
      const line = rawLine.trim()
      if (line.startsWith(ADDED_HEADER)) {
        mode = 'add'
      } else if (line.startsWith(REMOVED_HEADER)) {
        mode = 'remove'
      } else if (NAME_RE.test(line)) {
        if (mode === 'add') announced.add(line)
        else if (mode === 'remove') announced.delete(line)
      }
    }
  }
  bus.emit({ evt: 'announced_names_reconstructed', names: [...announced].sort() })
  return announced
}

/**
 * 연결 상태는 클라이언트에만 있다 — connect/disconnect는 이 dict만 바꾼다.
 * 모델에게 알리는 일은 다음 수집 지점의 델타 고지(deltaMessage)가 맡는다.
 */
export class MCPRegistry {
  servers: Record<string, DeferredTool[]>
  connected: Record<string, boolean> = {}
  allPool: Record<string, DeferredTool> = {}

  constructor(servers: Record<string, DeferredTool[]> | null = null) {
    this.servers = servers ?? MCP_SERVERS
    for (const tools of Object.values(this.servers)) {
      for (const t of tools) this.allPool[t.name] = t
    }
  }

  connect(server: string): void {
    this.connected[server] = true
    // (원본 print: "🔌 MCP 서버 '{server}' 연결 — 도구 N개" — 도구 수는 이벤트 스키마에 없어 미기록)
    bus.emit({ evt: 'mcp_connect', server })
  }

  disconnect(server: string): void {
    delete this.connected[server]
    // (원본 print: "🔌 MCP 서버 '{server}' 연결 해제")
    bus.emit({ evt: 'mcp_disconnect', server })
  }

  /** 현재 연결된 서버들의 도구만 모은 뷰. tool_search / tool_invoke는 항상 이것만 본다. */
  visible(): Record<string, DeferredTool> {
    const view: Record<string, DeferredTool> = {}
    for (const s of Object.keys(this.connected)) {
      for (const t of this.servers[s] ?? []) view[t.name] = t
    }
    return view
  }

  /** 수집 지점에서 호출 — 차집합 델타 SR 메시지를 반환 (없으면 null). append는 호출측이. */
  deltaMessage(inputList: readonly unknown[]): { role: 'user'; content: string } | null {
    const current = new Set(Object.keys(this.visible()))
    const announced = announcedNames(inputList)
    const added = [...current].filter((n) => !announced.has(n)).sort()
    const removed = [...announced].filter((n) => !current.has(n)).sort()
    if (added.length === 0 && removed.length === 0) {
      // 차집합이 비면 델타 없음 — no_op으로 계측만 남긴다 (원본은 무출력·None 반환)
      bus.emit({ evt: 'deferred_delta_flushed', added: [], removed: [], no_op: true })
      return null
    }
    // (원본 print: "📎 델타 고지(등록): ..." / "📎 델타 고지(해제): ...")
    bus.emit({ evt: 'deferred_delta_flushed', added, removed })
    return { role: 'user', content: renderDelta(added, removed) }
  }
}
