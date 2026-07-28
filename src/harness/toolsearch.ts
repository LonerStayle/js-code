/**
 * ToolSearch — CC 스코어링·검색·실행 게이트웨이 이식 (레지스트리 주입형 한 벌).
 *
 * cc_toolsearch_kv_cache / cc_mcp_connect_disconnect 두 노트북의 중복 구현을 통합했다.
 * MCP 특례(이름 가중 12/6, mcp__서버 프리픽스 매칭, 해제 서버 거부)를 포함한 MCP판이 정본 —
 * isMcp 분기는 mcp__ 접두사에만 적용되므로 일반 도구 결과는 불변이다.
 *
 * 설계 계약: 스키마는 tool_search 결과(대화)로만 전달되고, 실행은 tool_invoke 게이트웨이로만.
 * tools 배열은 동결 → 검색·실행이 아무리 일어나도 KV 캐시 프리픽스가 깨지지 않는다.
 *
 * (파이썬 원본: cc_harness/toolsearch.py — 검색 알고리즘·상수·모델 안내 문구 그대로 보존)
 */
import { bus } from '../bus.js'
import { DOMINANT_RATIO, TOP_N } from './config.js'
// 타 모듈 계약 가정: registry.ts가 레지스트리 항목 표준 포맷을 export한다 —
//   DeferredTool { name, description, searchHint, parameters, handler }
//   ToolParameters { type: 'object', properties: Record<string, {type, description}>, required }
import type { DeferredTool, ToolParameters } from './registry.js'

/** 세션 소유 검색 상태 — 파이썬 session.search_state dict({"discovered", "search_events"})의 TS 형 */
export interface SearchState {
  /** 스키마가 대화로 전달된 도구 이름 집합 — tool_invoke의 로드 게이트가 본다 */
  discovered: Set<string>
  /** 검색이 무엇을 찾았는지 요청별 로그 — metrics의 search_result 열이 라운드마다 드레인 */
  searchEvents: string[]
}

/** re.escape 대응 — 키워드를 정규식 리터럴로 이스케이프 */
function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** 파이썬 f-string의 리스트 repr(['a', 'b']) 재현 — 에러 문구 원문 보존용 */
function pyListRepr(items: string[]): string {
  return '[' + items.map((s) => `'${s}'`).join(', ') + ']'
}

export function nameParts(name: string): string[] {
  // 클로드코드 parseToolName 이식: snake_case와 CamelCase를 단어로 분해
  const spaced = name.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/_/g, ' ')
  return spaced.toLowerCase().split(/\s+/).filter((p) => p.length > 0)
}

export function termMatchesText(term: string, text: string): boolean {
  // 클로드코드는 단어 경계 정규식(\b)을 쓰지만 한글 조사("메시지를")에는 안 맞아서
  // 한글이 든 키워드는 substring으로 매칭한다
  if (/[가-힣]/.test(term)) return text.includes(term)
  return new RegExp('\\b' + escapeRegExp(term) + '\\b').test(text)
}

export function scoreTool(terms: string[], tool: DeferredTool): number {
  // 클로드코드 searchToolsWithKeywords 스코어링 이식 — MCP 도구는 이름 가중치가 12/6으로 더 높다
  const isMcp = tool.name.startsWith('mcp__')
  const [wExact, wPart] = isMcp ? [12, 6] : [10, 5]
  const parts = nameParts(tool.name)
  const full = parts.join(' ')
  const desc = tool.description.toLowerCase()
  const hint = (tool.searchHint ?? '').toLowerCase()
  let score = 0
  for (const term of terms) {
    if (parts.includes(term)) {
      score += wExact // 이름 단어 정확 일치
    } else if (parts.some((p) => p.includes(term))) {
      score += wPart // 이름 단어 부분 포함
    }
    if (score === 0 && full.includes(term)) {
      score += 3 // 이름 전체 문자열 (보조)
    }
    if (hint && termMatchesText(term, hint)) {
      score += 4 // 큐레이션 검색 힌트
    }
    if (termMatchesText(term, desc)) {
      score += 2 // 설명
    }
  }
  return score
}

export function fullSchemaText(names: string[], registry: Record<string, DeferredTool>): string {
  const blocks = names.map((n) =>
    JSON.stringify(
      {
        name: registry[n].name,
        description: registry[n].description,
        parameters: registry[n].parameters,
      },
      null,
      2,
    ),
  )
  return (
    '도구 스키마:\n' + blocks.join('\n')
    + '\n\n이제 tool_invoke(name=도구이름, arguments=스키마에 맞는 인자 객체)로 실행하세요.'
  )
}

function logEvent(state: SearchState | null | undefined, summary: string): void {
  // 검색이 무엇을 찾았는지 요청별 로그(search_result 열)에 기록
  if (state != null) state.searchEvents.push(summary)
}

/**
 * 스키마를 대화로 흘리면서 발견 집합(discovered)에 기록 — tool_invoke의 로드 게이트가 본다.
 * 클로드코드의 extractDiscoveredToolNames가 tool_result의 tool_reference를 스캔해 만드는 집합.
 */
export function deliverSchemas(
  names: string[],
  registry: Record<string, DeferredTool>,
  state: SearchState | null = null,
  prefixNote = '',
): string {
  if (state != null) {
    for (const n of names) state.discovered.add(n)
  }
  logEvent(state, '스키마:' + names.join(','))
  return prefixNote + fullSchemaText(names, registry)
}

function noMatchMessage(connected: string[] | null | undefined): string {
  if (connected != null) {
    // MCP 세션용 문구 (연결 상태 안내 포함)
    return (
      'No matching deferred tools found.\n'
      + `현재 연결된 MCP 서버: ${connected.join(', ') || '없음'}. `
      + '조사를 뺀 다른 키워드로 다시 검색하거나, '
      + '해당 서버가 연결 해제됐다면 검색을 반복하지 말고 사용자에게 알리세요.'
    )
  }
  return "검색 결과 없음. 조사를 뺀 다른 키워드로 다시 검색하세요. 예: '메일 전송', '일정 등록'"
}

/**
 * CC ToolSearch 이식 — select:(프리픽스 매칭 포함) / fast path / 키워드(+필수) 검색.
 *
 * registry: 현재 '보이는' 레지스트리 dict (MCP면 연결된 서버의 도구만)
 * connected: MCP 연결 서버 이름 목록 (no-match 문구용; MCP 미사용이면 null)
 */
export function handleToolSearch(
  query: string,
  registry: Record<string, DeferredTool>,
  state: SearchState | null = null,
  connected: string[] | null = null,
): string {
  query = (query || '').trim()

  // 모드 A — select: 정확한 이름 조회 (부분 성공 허용, mcp__서버 프리픽스면 그 서버 몽땅)
  if (query.toLowerCase().startsWith('select:')) {
    const names = query.slice('select:'.length).split(',').map((n) => n.trim()).filter((n) => n.length > 0)
    const found: string[] = []
    const missing: string[] = []
    for (const n of names) {
      if (Object.hasOwn(registry, n)) {
        found.push(n)
      } else {
        const prefixHits = Object.keys(registry).filter((k) => k.startsWith(n + '__'))
        if (prefixHits.length > 0) found.push(...prefixHits)
        else missing.push(n)
      }
    }
    if (found.length === 0) {
      logEvent(state, '결과없음')
      bus.emit({ evt: 'tool_search_called', query, mode: 'select', results: [] })
      if (connected != null) {
        return (
          'No matching deferred tools found.\n'
          + `없는 이름: ${missing.join(', ')}. `
          + `현재 연결된 MCP 서버: ${connected.join(', ') || '없음'}. `
          + '해당 서버가 연결 해제됐다면 검색을 반복하지 말고 사용자에게 알리세요.'
        )
      }
      return `ERROR: 없는 도구 이름 ${pyListRepr(missing)}. 키워드로 다시 검색하세요.`
    }
    const note = missing.length > 0 ? `\n\n(없는 이름이라 제외됨: ${missing.join(', ')})` : ''
    bus.emit({ evt: 'tool_search_called', query, mode: 'select', results: found })
    return deliverSchemas(found, registry, state) + note
  }

  const q = query.toLowerCase()

  // fast path — 쿼리 전체가 도구 이름이면 즉시 스키마, mcp__ 프리픽스면 그 서버 몽땅
  if (Object.hasOwn(registry, q)) {
    bus.emit({ evt: 'tool_search_called', query, mode: 'fast_path', results: [q] })
    return deliverSchemas([q], registry, state)
  }
  if (q.startsWith('mcp__')) {
    const prefixHits = Object.keys(registry).filter((k) => k.startsWith(q))
    if (prefixHits.length > 0) {
      bus.emit({ evt: 'tool_search_called', query, mode: 'fast_path', results: prefixHits })
      return deliverSchemas(prefixHits, registry, state)
    }
  }

  // 모드 B — 키워드 검색. "+키워드"는 필수 조건
  const rawTerms = q.split(/\s+/).filter((t) => t.length > 0)
  const required = rawTerms.filter((t) => t.startsWith('+') && t.length > 1).map((t) => t.slice(1))
  const optional = rawTerms.filter((t) => !t.startsWith('+'))
  const terms = required.length > 0 ? [...required, ...optional] : rawTerms

  let candidates = Object.values(registry)
  if (required.length > 0) {
    candidates = candidates.filter((t) => required.every((r) => scoreTool([r], t) > 0))
  }

  const scored = candidates
    .map((t) => [scoreTool(terms, t), t] as [number, DeferredTool])
    .sort((a, b) => b[0] - a[0]) // 파이썬 sorted와 동일하게 안정 정렬 (ES2019+)
    .filter(([s]) => s > 0)
  if (scored.length === 0) {
    logEvent(state, '결과없음')
    bus.emit({ evt: 'tool_search_called', query, mode: 'keyword', results: [] })
    return noMatchMessage(connected)
  }

  const top = scored.slice(0, TOP_N)
  // 숏컷 — 압도적 1위면 고르기 생략 (CC엔 없음: 서버측 스키마 확장이 없는 OpenAI 이식판 전용)
  if (top.length === 1 || top[0][0] >= DOMINANT_RATIO * top[1][0]) {
    const name = top[0][1].name
    bus.emit({ evt: 'tool_search_called', query, mode: 'keyword', results: [name] })
    return deliverSchemas([name], registry, state, '1위 점수가 압도적이라 바로 스키마를 리턴합니다.\n\n')
  }

  logEvent(state, '후보:' + top.map(([, t]) => t.name).join(','))
  bus.emit({ evt: 'tool_search_called', query, mode: 'keyword', results: top.map(([, t]) => t.name) })
  const cards = top
    .map(([s, t], i) => `${i + 1}. ${t.name} — ${t.description} (점수 ${s})`)
    .join('\n')
  return (
    '후보 도구 목록 (점수순):\n' + cards
    + '\n\n필요한 도구를 모두 골라 tool_search(query="select:이름1,이름2")로 다시 호출하세요.'
    + '\n맞는 것이 없으면 다른 키워드로 재검색하세요.'
  )
}

// ── tool_invoke — 검증하고 실행 (규칙 대신 반응형 에러 힌트) ────────
// 파이썬 원본은 {"string": str, ...} isinstance 표 — TS에선 predicate 표로 이식.
// (파이썬의 isinstance(True, int)==True 특성은 제거 — boolean은 integer로 안 통과)
export const TYPE_CHECK: Record<string, (v: unknown) => boolean> = {
  string: (v) => typeof v === 'string',
  integer: (v) => typeof v === 'number' && Number.isInteger(v),
  number: (v) => typeof v === 'number',
  boolean: (v) => typeof v === 'boolean',
  array: (v) => Array.isArray(v),
  object: (v) => typeof v === 'object' && v !== null && !Array.isArray(v),
}

export function validateArgs(parameters: ToolParameters, args: Record<string, unknown>): string[] {
  const errors: string[] = []
  const props = parameters.properties ?? {}
  for (const required of parameters.required ?? []) {
    if (!Object.hasOwn(args, required)) errors.push(`필수 인자 '${required}' 누락`)
  }
  for (const [key, value] of Object.entries(args)) {
    if (!Object.hasOwn(props, key)) {
      errors.push(`스키마에 없는 인자 '${key}'`)
    } else {
      const t = props[key].type
      const check = typeof t === 'string' ? TYPE_CHECK[t] : undefined // 미지 타입은 파이썬(object 폴백)처럼 통과
      if (check && !check(value)) errors.push(`'${key}'는 ${t} 타입이어야 함`)
    }
  }
  return errors
}

/**
 * 실행 게이트웨이 — 서버 strict 검증을 못 쓰는 대가로 클라이언트가 직접 검증한다.
 *
 * rawArguments: 파이썬 원본의 `arguments` 인자 — strict mode 예약어라 이름만 바꿈
 * allPool: 전체 도구 풀 (registry에 없지만 여기 있으면 '해제된 서버' 판정 — MCP 전용)
 */
export function handleToolInvoke(
  name: string,
  rawArguments: Record<string, unknown> | string,
  registry: Record<string, DeferredTool>,
  state: SearchState | null = null,
  allPool: Record<string, DeferredTool> | null = null,
): string {
  const tool = Object.hasOwn(registry, name) ? registry[name] : undefined
  if (tool === undefined) {
    if (allPool != null && Object.hasOwn(allPool, name)) {
      const server = name.split('__')[1]
      bus.emit({ evt: 'tool_invoke_called', name, arg_validation: 'disconnected_server' })
      bus.emit({ evt: 'disconnected_tool_invoke', name, server })
      return (
        `ERROR: '${name}'의 MCP 서버 '${server}'가 연결 해제되어 실행할 수 없습니다. `
        + '재시도하지 말고 사용자에게 알리세요.'
      )
    }
    bus.emit({ evt: 'tool_invoke_called', name, arg_validation: 'unknown_tool' })
    return `ERROR: '${name}' 도구는 없습니다. tool_search로 먼저 조회하세요.`
  }
  if (state != null && !state.discovered.has(name)) {
    // 클로드코드 buildSchemaNotSentHint(toolExecution.ts:578-598) 이식 — 프롬프트 규칙 대신 반응형 힌트
    bus.emit({ evt: 'tool_invoke_called', name, arg_validation: 'schema_not_loaded' })
    return (
      `ERROR: '${name}'의 스키마가 아직 로드되지 않았습니다. `
      + `먼저 tool_search(query="select:${name}")로 스키마를 로드한 뒤 이 호출을 다시 시도하세요.`
    )
  }
  let args: Record<string, unknown>
  if (typeof rawArguments === 'string') {
    // 모델이 객체 대신 JSON 문자열로 보낸 경우
    try {
      args = JSON.parse(rawArguments) as Record<string, unknown>
    } catch {
      bus.emit({ evt: 'tool_invoke_called', name, arg_validation: 'invalid_json' })
      return 'ERROR: arguments가 올바른 JSON 객체가 아닙니다. 스키마에 맞춰 다시 호출하세요.'
    }
  } else {
    args = rawArguments
  }
  const errors = validateArgs(tool.parameters, args)
  if (errors.length > 0) {
    bus.emit({ evt: 'tool_invoke_called', name, arg_validation: 'invalid_args: ' + errors.join('; ') })
    return 'ERROR: 인자 검증 실패 — ' + errors.join('; ') + '. 스키마에 맞춰 다시 호출하세요.'
  }
  bus.emit({ evt: 'tool_invoke_called', name, arg_validation: 'pass' })
  return tool.handler(args)
}

/**
 * 시스템 프롬프트용 고지 — 레지스트리 도구는 '이름만' 공개된다 (MCP는 델타 고지가 담당).
 *
 * `# 도구 사용 정책`의 하위 섹션으로 들어가는 마크다운 조각 (prompts.buildSystemPrompt).
 */
export function registryNotice(names: string[]): string {
  return (
    '## 도구 레지스트리\n'
    + `- 다음 도구들은 레지스트리에만 있어 직접 호출할 수 없습니다: ${names.join(', ')}.\n`
    + '- 필요하면 tool_search로 스키마를 조회한 뒤, tool_invoke(name=도구이름, '
    + 'arguments=스키마에 맞는 인자 객체)로 실행하세요.'
  )
}
