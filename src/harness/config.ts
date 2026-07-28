/**
 * cc_harness 전역 설정 — 상한·임계값(CC 원값), 기본 모델, OpenAI 클라이언트, HarnessConfig.
 *
 * 수치 상수는 CC 원본 값을 그대로 보존한다. 데모 규모로 축소한 값은 주석에 원값을 남긴다.
 *
 * (파이썬 원본: cc_harness/config.py)
 */
import dotenv from 'dotenv'
import OpenAI from 'openai'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

// ── 출력 상한 (CC 원값) ─────────────────────────────────────────────
export const GLOB_LIMIT = 100 // CC GlobTool: 100개에서 잘림
export const GREP_HEAD_LIMIT = 250 // CC GrepTool: content 모드 기본 head_limit
export const READ_MAX_LINES = 2000 // CC FileReadTool: 기본 2000줄
export const BASH_MAX_RESULT_CHARS = 30_000 // BashTool.tsx:424 — Bash '자신의' 한도 (전역 아님)
export const BASH_PREVIEW_CHARS = 2_000 // 원문 예시의 "Preview (first 2KB)"

// ── 스케줄링 (CC 원값) ──────────────────────────────────────────────
export const MAX_TOOL_USE_CONCURRENCY = 10 // CLAUDE_CODE_MAX_TOOL_USE_CONCURRENCY 기본값

// ── ToolSearch ──────────────────────────────────────────────────────
export const TOP_N = 5
export const DOMINANT_RATIO = 2.0 // CC엔 없음 — 서버측 스키마 확장이 없는 OpenAI 이식판의 숏컷

// ── 컨텍스트 전처리 ① ──────────────────────────────────────────────
export const BUDGET_CHARS = 200_000 // CC applyToolResultBudget 임계
export const PREVIEW_BYTES = 400 // 데모용 축소 — 실제 CC PREVIEW_SIZE_BYTES = 2000

// ── system-reminder (todo 방치) — CC 원값 10을 데모 규모로 축소 ─────
export const TODO_TURNS_SINCE_WRITE = 2 // CC TODO_REMINDER_CONFIG.TURNS_SINCE_WRITE = 10
export const TODO_TURNS_BETWEEN = 2 // CC TURNS_BETWEEN_REMINDERS = 10

// 기본 모델 — Session(model=...) 또는 CLI --model로 오버라이드.
// 파이썬 원본 기본값은 gpt-5-nano(실험 비용 절약용)였으나, 실사용 요구로 최신 플래그십 승격 (2026-07-28).
export const MODEL = 'gpt-5.5'

let _client: OpenAI | null = null

/**
 * OpenAI 클라이언트 — lazy 초기화 유지 (파이썬 get_client와 동일).
 * 프로젝트 루트 .env는 사용자가 나중에 직접 제공하므로, import 시점이 아니라
 * 첫 호출 시점에 dotenv.config()를 실행하고 클라이언트를 생성한다.
 */
export function getClient(): OpenAI {
  if (_client === null) {
    dotenv.config() // 실행 폴더의 .env
    // --real 모드로 다른 폴더에서 실행돼도 js-code 프로젝트 루트의 .env를 폴백으로 읽는다
    // (dotenv는 이미 설정된 키를 덮어쓰지 않으므로 실행 폴더 쪽이 항상 우선)
    dotenv.config({ path: join(dirname(fileURLToPath(import.meta.url)), '../../.env') })
    _client = new OpenAI()
  }
  return _client
}

/**
 * 최종 미니 하네스의 기능 스위치 — 기본값 = 전부 켠 '풀 CC 사이클'.
 *
 * 각 플래그를 끄면 개별 cc_* 노트북의 실험 조건이 재현된다:
 *   hardGates=false                → 소프트 규칙 노트북 조건 (읽기 강제 게이트 없음)
 *   nudges=false, dispatcher=false → 하드 규칙 노트북 조건 (게이트만)
 *   pipeline=false, scheduling=false → 순차 직접 실행 (멀티 함수콜 베이스라인)
 *   reminders=false, ghost=false   → system-reminder 없는 맨몸 루프
 */
export interface HarnessConfig {
  model: string | null // null이면 config.MODEL
  // ── 도구·순서 규칙 ──
  nudges: boolean // 소프트 넛지 (오타·재읽기 스텁·잘림 리다이렉트)
  hardGates: boolean // readFileState 게이트 (읽기 강제·낡은읽기·자가갱신)
  dispatcher: boolean // 디퍼드 레지스트리 + tool_search/tool_invoke
  todoMode: boolean // 태스크 관리 권장 프롬프트 (방치 리마인더는 reminders가 담당)
  shellTool: boolean // run_command (8단계 도구별 매퍼·조건부 동시성 데모)
  inlineSr: boolean // 빈 파일 경고·사이버리스크 인라인 SR
  // ── 루프 장치 ──
  reminders: boolean // 어태치먼트 수집기 6종 (유저턴/인루프 주입)
  ghost: boolean // 0번 유령 메시지 (매 호출 재생성, 이력 미저장)
  spoofGuard: boolean // 유저 입력의 <system-reminder> 리터럴 중화
  preprocess: 'budget' | 'edit_forced' | null // 전처리 ①: "budget"(CC 충실) | "edit_forced"(데모 변형) | null
  scheduling: boolean // 스마트 배치 (partition + 배치 간 직렬·내 병렬)
  pipeline: boolean // 도구 파이프라인 (1형식·2값·6권한·7실행·8매핑)
  permissionMode: 'default' | 'acceptAll' | 'dontAsk' // "default"(ask_fn 질문) | "acceptAll" | "dontAsk"
  mcp: boolean // MCP 레지스트리 + 델타 고지
  // ── 계측·로그 ──
  trackCache: boolean // usage 기록 + 전송 스냅샷 (프리픽스 검증)
  promptCacheKey: string | null
  tracePipeline: boolean // 파이프라인 단계별 박스 로그
  traceScheduling: boolean // 파티션·배치·타임라인 로그
  maxRounds: number
  // ── 실제 파일시스템 (TS 신규 — 파이썬 원본 없음) ──
  realFs: boolean | string // false=목 orderhub | true=process.cwd() | 문자열=지정 루트 경로
}

/** HarnessConfig 기본값 — `{ ...DEFAULT_HARNESS_CONFIG, ...overrides }` 로 병합해 사용 (파이썬 @dataclass 기본값 대응) */
export const DEFAULT_HARNESS_CONFIG: HarnessConfig = {
  model: null,
  // ── 도구·순서 규칙 ──
  nudges: true,
  hardGates: true,
  dispatcher: true,
  todoMode: false,
  shellTool: true,
  inlineSr: true,
  // ── 루프 장치 ──
  reminders: true,
  ghost: true,
  spoofGuard: true,
  preprocess: 'budget',
  scheduling: true,
  pipeline: true,
  permissionMode: 'acceptAll',
  mcp: false,
  // ── 계측·로그 ──
  trackCache: false,
  promptCacheKey: null,
  tracePipeline: false,
  traceScheduling: true,
  maxRounds: 16,
  realFs: false,
}
