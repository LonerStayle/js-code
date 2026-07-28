/**
 * ToolSearch 계열 노트북 공용 — tool_search로 검색되는 도구(deferred) 스키마 레지스트리.
 *
 * tools 배열에는 tool_search / tool_invoke 2개만 싣고(동결 → KV 캐시 미스 0), 실제 업무
 * 도구들은 여기 레지스트리에만 둔다. 모델은 tool_search로 스키마를 조회한 뒤 tool_invoke로만
 * 실행한다. 레지스트리는 리스트라 새 도구를 계속 append로 붙일 수 있다("어팬드하는 느낌").
 *
 * FS 도구(read/edit/write)는 성격이 달라 schemas.ts에 따로 있다 — 이 파일은 업무 도구 전용.
 *
 * 내보내는 것:
 *     GENERIC_TOOLS   — 일반 업무 도구 24개 (슬랙·캘린더·메일·지라·깃허브·노션·날씨·번역·환율·DB·파일·리마인더)
 *     AGENT_SEARCH    — 열린 탐색 위임용 자율 검색 도구 1개
 *     MCP_SERVERS     — 서버별로 묶은 MCP 도구 (연결 상태에 따라 검색 노출이 바뀌는 노트북용)
 *     ALL_MCP_TOOLS   — MCP 도구 평면 딕셔너리
 *     GENERIC_REGISTRY— GENERIC_TOOLS + AGENT_SEARCH 평면 딕셔너리 (25개)
 *     REGISTRY        — 위 전부를 합친 평면 딕셔너리 (36개). 중복 이름은 먼저 온 것 하나만.
 *
 * (파이썬 원본: cc_mock_fs.py 이웃의 cc_deferred_tools.py — 순수 데이터, 단일 진실 소스)
 */
import type { ToolParameters } from '../schemas.js'

/** 레지스트리 도구 핸들러 — args 객체 하나를 받아 결과 문자열을 반환 */
export type ToolHandler = (args: Record<string, any>) => string

/** 레지스트리 항목 표준 포맷 (makeTool 산출물) */
export interface RegistryTool {
  name: string
  description: string
  searchHint: string
  parameters: ToolParameters
  handler: ToolHandler
}

/**
 * 레지스트리 항목 생성. params = {인자이름: [타입, 설명]}, 전부 필수 인자로 취급.
 * hint는 클로드코드의 searchHint에 해당하는 큐레이션 검색 힌트 (선택).
 */
export function makeTool(
  name: string,
  description: string,
  params: Record<string, [type: string, desc: string]>,
  handler?: ToolHandler,
  hint = '',
): RegistryTool {
  const properties: Record<string, Record<string, unknown>> = {}
  for (const [k, [t, d]] of Object.entries(params)) {
    properties[k] = { type: t, description: d }
  }

  const defaultHandler: ToolHandler = (args) =>
    `[가짜 실행 결과] ${name} 실행 완료 — 입력: ${JSON.stringify(args)}`

  return {
    name,
    description,
    searchHint: hint,
    parameters: { type: 'object', properties, required: Object.keys(params) },
    handler: handler ?? defaultHandler,
  }
}

// ═════════════════════════════════════════════════════════════════════
// 1. 일반 업무 도구 24개 (cc_toolsearch_kv_cache 원본)
// ═════════════════════════════════════════════════════════════════════
export const GENERIC_TOOLS: RegistryTool[] = [
  makeTool('slack_send', '슬랙 채널에 새 메시지를 보낼 때 사용. 알림, 공지, 결과 보고 전송.',
    { channel: ['string', '채널 이름. 예: #general'], text: ['string', '보낼 메시지 내용'] },
    (args) => `[가짜 실행 결과] ${args.channel} 채널에 메시지 전송 완료: "${args.text}"`),
  makeTool('slack_read', '슬랙 채널의 최근 메시지를 읽을 때 사용.',
    { channel: ['string', '채널 이름'], limit: ['integer', '가져올 메시지 개수'] }),
  makeTool('slack_search', '슬랙 전체에서 키워드로 과거 메시지를 찾을 때 사용.',
    { keyword: ['string', '검색 키워드'] }),
  makeTool('calendar_create_event', '캘린더에 새 일정을 등록할 때 사용. 회의, 약속 생성.',
    { title: ['string', '일정 제목'], date: ['string', '날짜 YYYY-MM-DD'], time: ['string', '시작 시각 HH:MM'] },
    (args) => `[가짜 실행 결과] 일정 등록 완료: ${args.date} ${args.time} "${args.title}" (event_id=evt_1042)`),
  makeTool('calendar_list_events', '특정 날짜에 어떤 일정이 있는지 확인할 때 사용.',
    { date: ['string', '날짜 YYYY-MM-DD'] }),
  makeTool('calendar_delete_event', '등록된 일정을 취소할 때 사용.',
    { event_id: ['string', '일정 ID'] }),
  makeTool('gmail_send', '이메일을 보낼 때 사용.',
    { to: ['string', '받는 사람 주소'], subject: ['string', '제목'], body: ['string', '본문'] },
    undefined, '메일 이메일 전송 발송'),
  makeTool('gmail_search', '받은 메일함에서 메일을 찾을 때 사용.',
    { query: ['string', '검색어'] }),
  makeTool('gmail_read', '메일 한 통의 본문을 읽을 때 사용.',
    { message_id: ['string', '메일 ID'] }),
  makeTool('jira_create_issue', '지라에 새 이슈(티켓)를 만들 때 사용.',
    { project: ['string', '프로젝트 키'], title: ['string', '이슈 제목'], description: ['string', '이슈 내용'] },
    undefined, '지라 이슈 티켓 생성'),
  makeTool('jira_search_issues', '지라에서 이슈를 검색할 때 사용.',
    { keyword: ['string', '검색 키워드'] }),
  makeTool('jira_add_comment', '지라 이슈에 댓글을 달 때 사용.',
    { issue_id: ['string', '이슈 ID'], comment: ['string', '댓글 내용'] }),
  makeTool('github_create_pr', '깃허브에 풀리퀘스트를 만들 때 사용.',
    { repo: ['string', '저장소 이름'], title: ['string', 'PR 제목'], branch: ['string', '브랜치 이름'] }),
  makeTool('github_list_issues', '깃허브 저장소의 이슈 목록을 볼 때 사용.',
    { repo: ['string', '저장소 이름'] }),
  makeTool('github_merge_pr', '깃허브 풀리퀘스트를 머지할 때 사용.',
    { repo: ['string', '저장소 이름'], pr_number: ['integer', 'PR 번호'] }),
  makeTool('notion_create_page', '노션에 새 문서 페이지를 만들 때 사용.',
    { title: ['string', '페이지 제목'], content: ['string', '페이지 내용'] }),
  makeTool('notion_search', '노션에서 문서를 검색할 때 사용.',
    { keyword: ['string', '검색 키워드'] },
    undefined, '노션 문서 페이지 검색'),
  makeTool('weather_get', '특정 도시의 현재 날씨를 확인할 때 사용.',
    { city: ['string', '도시 이름. 예: 서울'] },
    (args) => `[가짜 실행 결과] ${args.city} 현재 날씨: 맑음, 기온 31도, 습도 62%`,
    '날씨 기온 조회'),
  makeTool('translate_text', '문장을 다른 언어로 번역할 때 사용.',
    { text: ['string', '번역할 문장'], target_lang: ['string', '목표 언어. 예: en, ja'] },
    undefined, '번역 언어 변환'),
  makeTool('currency_convert', '환율 기준으로 금액을 다른 통화로 바꿀 때 사용.',
    { amount: ['number', '금액'], from_currency: ['string', '원래 통화. 예: KRW'], to_currency: ['string', '바꿀 통화. 예: USD'] }),
  makeTool('db_query', '사내 데이터베이스에 SQL 조회를 실행할 때 사용.',
    { sql: ['string', '실행할 SQL'] },
    undefined, '데이터베이스 DB SQL 조회'),
  makeTool('file_read', '파일 내용을 읽을 때 사용.',
    { path: ['string', '파일 경로'] }),
  makeTool('file_write', '파일에 내용을 저장할 때 사용.',
    { path: ['string', '파일 경로'], content: ['string', '저장할 내용'] }),
  makeTool('reminder_create', '지정한 시각에 알림을 만들 때 사용.',
    { text: ['string', '알림 내용'], when: ['string', '알림 시각 YYYY-MM-DD HH:MM'] }),
]

// ═════════════════════════════════════════════════════════════════════
// 2. agent_search — 열린 탐색 위임용 자율 검색 도구 (검색 패턴 하나로 안 끝나는 질문용)
// ═════════════════════════════════════════════════════════════════════
function agentSearchHandler(args: Record<string, any>): string {
  const q = args.query ?? ''
  return (
    `[가짜 실행 결과] agent_search: 내부에서 slack_search·gmail_search·notion_search·` +
    `jira_search_issues를 여러 라운드 돌려 '${q}' 관련 자료를 훑었습니다. ` +
    '요약만 메인 컨텍스트에 반환합니다:\n' +
    '- 슬랙 #general 관련 논의 2건 (지난주)\n' +
    '- 노션 기획 문서 1건\n' +
    '- 지라 진행 중 이슈 1건'
  )
}

export const AGENT_SEARCH: RegistryTool = makeTool(
  'agent_search',
  '열린 탐색을 위한 자율 검색 에이전트입니다. 알고 싶은 것을 설명하면 내부에서 여러 소스' +
    '(슬랙·메일·노션·지라)를 여러 라운드 검색하고 요약만 반환합니다. 검색어 하나로는 답이 ' +
    '나오지 않는, 여러 소스를 훑어 종합해야 하는 조사에 가장 적합합니다.',
  { query: ['string', '조사할 내용을 문장으로 설명'] },
  agentSearchHandler,
  '검색 조사 자율 에이전트 탐색 리서치',
)

// ═════════════════════════════════════════════════════════════════════
// 3. MCP 서버별 도구 (cc_mcp_connect_disconnect_kv_cache 원본) — 서버 그룹 보존
// ═════════════════════════════════════════════════════════════════════
export const MCP_SERVERS: Record<string, RegistryTool[]> = {
  slack: [
    makeTool('mcp__slack__send_message', '슬랙 채널에 새 메시지를 보낼 때 사용. 알림, 공지, 결과 보고 전송.',
      { channel: ['string', '채널 이름. 예: #dev'], text: ['string', '보낼 메시지 내용'] },
      (args) => `[가짜 실행 결과] ${args.channel} 채널에 메시지 전송 완료: "${args.text}"`,
      '슬랙 메시지 전송 공지'),
    makeTool('mcp__slack__read_channel', '슬랙 채널의 최근 메시지를 읽을 때 사용.',
      { channel: ['string', '채널 이름'], limit: ['integer', '가져올 메시지 개수'] }),
    makeTool('mcp__slack__search_messages', '슬랙 전체에서 키워드로 과거 메시지를 찾을 때 사용.',
      { keyword: ['string', '검색 키워드'] }),
  ],
  github: [
    makeTool('mcp__github__create_pr', '깃허브에 풀리퀘스트를 만들 때 사용.',
      { repo: ['string', '저장소 이름'], title: ['string', 'PR 제목'], branch: ['string', '브랜치 이름'] }),
    makeTool('mcp__github__list_issues', '깃허브 저장소의 열린 이슈 목록을 볼 때 사용.',
      { repo: ['string', '저장소 이름'] },
      (args) => `[가짜 실행 결과] ${args.repo} 열린 이슈 3건: #12 로그인 버그, #15 다크모드 요청, #18 배포 스크립트 개선`),
    makeTool('mcp__github__merge_pr', '깃허브 풀리퀘스트를 머지할 때 사용.',
      { repo: ['string', '저장소 이름'], pr_number: ['integer', 'PR 번호'] }),
  ],
  figma: [
    makeTool('mcp__figma__search_files', '피그마에서 디자인 파일을 검색할 때 사용.',
      { keyword: ['string', '검색 키워드'] },
      (args) => `[가짜 실행 결과] '${args.keyword}' 검색 결과 2건: fig_101 "로그인 화면 v2", fig_087 "로그인 화면 (구버전)"`,
      '피그마 디자인 파일 검색'),
    makeTool('mcp__figma__get_design', '피그마 디자인 파일의 상세 내용을 가져올 때 사용.',
      { file_key: ['string', '파일 키. 예: fig_101'] }),
    makeTool('mcp__figma__export_asset', '피그마 디자인을 이미지 파일로 내보낼 때 사용.',
      { file_key: ['string', '파일 키'], format: ['string', '내보낼 형식. 예: png, svg'] }),
  ],
  supabase: [
    makeTool('mcp__supabase__run_sql', '수파베이스 데이터베이스에 SQL을 실행할 때 사용.',
      { sql: ['string', '실행할 SQL'] },
      undefined, '데이터베이스 DB SQL 조회'),
    makeTool('mcp__supabase__list_tables', '수파베이스 데이터베이스의 테이블 목록을 볼 때 사용.',
      { schema_name: ['string', '스키마 이름. 예: public'] }),
  ],
}

export const ALL_MCP_TOOLS: Record<string, RegistryTool> = Object.fromEntries(
  Object.values(MCP_SERVERS).flatMap((tools) => tools.map((t) => [t.name, t] as const)),
)

// ═════════════════════════════════════════════════════════════════════
// 4. 병합 레지스트리 — 중복 이름은 먼저 온 것 하나만 (first-wins)
// ═════════════════════════════════════════════════════════════════════
function merge(...toolLists: RegistryTool[][]): Record<string, RegistryTool> {
  const reg: Record<string, RegistryTool> = {}
  for (const tools of toolLists) {
    for (const t of tools) {
      if (!(t.name in reg)) reg[t.name] = t // 중복 키는 하나만
    }
  }
  return reg
}

// 일반 도구 + agent_search (툴서치 노트북의 기본 검색 범위)
export const GENERIC_REGISTRY: Record<string, RegistryTool> = merge(GENERIC_TOOLS, [AGENT_SEARCH])

// 전부 합친 공용 풀 (일반 + agent_search + MCP 전부) — 36개
export const REGISTRY: Record<string, RegistryTool> = merge(
  GENERIC_TOOLS,
  [AGENT_SEARCH],
  Object.values(ALL_MCP_TOOLS),
)

// (원본 __main__ 셀프테스트 print 생략)
