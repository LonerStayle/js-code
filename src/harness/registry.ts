/**
 * 디퍼드 도구 레지스트리 — 데이터는 픽스처 모듈 fixtures/deferredTools.ts(단일 진실,
 * 파이썬 원본 cc_deferred_tools.py)를 재사용.
 *
 * 레지스트리 항목 표준 포맷 (fixtures/deferredTools.makeTool):
 *     { name, description, searchHint, parameters, handler }
 * handler는 args 객체 하나를 받는 함수. OpenAI 스키마+구현 쌍은
 * fromOpenaiSchema() 어댑터로 이 포맷으로 변환한다.
 *
 * 이름 주의: 여기 REGISTRY의 agent_search(슬랙·메일·노션을 훑는 업무 비서용 목)와
 * cc_harness 기본 디퍼드 레지스트리의 agent_search(코드베이스를 훑는 목 서브에이전트)는
 * 서로 다른 도구다 — 한 레지스트리에 함께 실리지 않는다(기본 세션은 후자만 사용).
 *
 * (파이썬 원본: cc_harness/registry.py)
 */
import type { RegistryTool, ToolHandler } from './fixtures/deferredTools.js'
import type { ToolParameters } from './schemas.js'

export {
  ALL_MCP_TOOLS,
  AGENT_SEARCH,
  GENERIC_REGISTRY,
  GENERIC_TOOLS,
  MCP_SERVERS,
  REGISTRY,
  makeTool,
} from './fixtures/deferredTools.js' // (re-export)
export type { RegistryTool, ToolHandler } from './fixtures/deferredTools.js'
export type { ToolParameters } from './schemas.js'

/** toolsearch·mcp가 쓰는 별칭 — 레지스트리 항목 = 디퍼드 도구 (같은 형) */
export type DeferredTool = RegistryTool

/** OpenAI 도구 정의 + 구현 → 레지스트리 항목 포맷 어댑터. */
export function fromOpenaiSchema(
  toolDef: { name: string; description: string; parameters: ToolParameters },
  impl: ToolHandler,
  hint = '',
): RegistryTool {
  return {
    name: toolDef.name,
    description: toolDef.description,
    searchHint: hint,
    parameters: toolDef.parameters,
    // 파이썬 원본의 `lambda args, _impl=impl: _impl(**args)` — JS 클로저는 늦은 바인딩
    // 문제가 없고 kwargs 언패킹 대신 args 객체를 그대로 넘긴다
    handler: (args) => impl(args),
  }
}
