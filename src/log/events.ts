/**
 * src/log/events.ts — 관측 이벤트의 단일 진실 (기획서 §4.4 카탈로그 · §4.8 스키마)
 *
 * zod discriminated union 하나가 (1) JSONL 스키마 (2) 런타임 검증 (3) 렌더러 switch 분기
 * 세 역할을 겸한다. JSONL 키는 기획서 §4.8 예시와 동일하게 snake_case를 유지한다
 * (`st_timestamp`, `req_no`, `miss_reason` …). 렌더러를 `switch (e.evt)`로 짜면
 * TS가 누락 이벤트를 컴파일 타임에 잡는다.
 *
 * 이벤트 추가·필드 변경은 반드시 이 파일에서만 한다 — harness/ui/log 전부 여기서 import.
 */
import { z } from 'zod'

// ── 공통 필드 — bus가 스탬프 ────────────────────────────────────────
const Base = z.object({
  ts: z.string(), // ISO8601
  turn: z.number().int(),
})

// ── 로그 레벨 (§4.3) / 채널 (§0) ────────────────────────────────────
export const LOG_LEVELS = ['quiet', 'normal', 'verbose', 'trace'] as const
export type LogLevel = (typeof LOG_LEVELS)[number]
export type Channel = 'A' | 'B' | 'C'

/** §2.2 상태머신 — App·InputBar·StatusLine 공용 */
export type AppState = 'IDLE' | 'THINKING' | 'TOOL_RUNNING'

// ── 이벤트 유니언 ───────────────────────────────────────────────────
export const Event = z.discriminatedUnion('evt', [
  // ═ 루프 기본 (채널 A) ═
  Base.extend({ evt: z.literal('user_input'), text: z.string() }),
  Base.extend({ evt: z.literal('assistant_text'), text: z.string() }),
  Base.extend({ evt: z.literal('turn_start'), n: z.number(), source: z.enum(['user', 'queued']) }),
  Base.extend({
    evt: z.literal('turn_end'), n: z.number(), duration_s: z.number(),
    input_tokens: z.number(), output_tokens: z.number(), cache_read: z.number(),
  }),

  // ═ P1 미드턴 큐 (§3) — 접수 피드백은 §7.1 최소 요구라 quiet에서도 표시 ═
  Base.extend({ evt: z.literal('queue_added'), index: z.number(), text: z.string() }),
  Base.extend({ evt: z.literal('queue_empty_enter') }),                                   // §3.4 빈 엔터
  Base.extend({ evt: z.literal('queue_dropped'), dropped_count: z.number() }),            // §3.4 상한 초과
  Base.extend({ evt: z.literal('queue_wait_parallel'), done: z.number(), total: z.number() }), // §3.2 병렬 예외
  Base.extend({
    evt: z.literal('queue_inject'), count: z.number(),
    wrap: z.literal('system-reminder'), visible: z.literal(true),                          // §3.3 오리지널 메커니즘
  }),
  Base.extend({ evt: z.literal('queue_autoturn') }),                                      // §3.4 잔여 큐 → 자동 턴

  // ═ ① system-reminder 주입 (채널 B) ═
  Base.extend({
    evt: z.literal('sr_injected'),
    label: z.enum(['at_mentioned_file', 'todo_reminder', 'date_change', 'queued_command', 'relevant_memories', 'nested_memory']),
    where: z.enum(['user_turn', 'in_loop']),
    delivery: z.enum(['smoosh', 'separate']),
    isMeta: z.boolean(),
  }),
  Base.extend({ evt: z.literal('ghost_message_rebuilt'), parts: z.array(z.string()) }),   // claudeMd·date·email
  Base.extend({ evt: z.literal('spoofing_neutralized'), count: z.number() }),
  Base.extend({ evt: z.literal('memory_recalled'), name: z.string(), age_days: z.number() }),

  // ═ ② 툴 실행 파이프라인 (채널 A, 게이트는 B) ═
  Base.extend({
    evt: z.literal('pipeline_stage'), stage_num: z.number(), stage_name: z.string(),
    verdict: z.enum(['PASS', 'FAIL']), reason: z.string().optional(),
    tool: z.string(), seq: z.number(), // seq: run 1회 식별자 — 뷰가 가로 한 줄로 묶는 키
  }),
  Base.extend({ evt: z.literal('gate_blocked'), stage: z.string(), message: z.string() }), // 모델로 돌아가는 복구 프롬프트
  Base.extend({
    evt: z.literal('result_truncated'),
    original_chars: z.number(), preview_chars: z.number(), saved_path: z.string(),
  }),

  // ═ ③ 하드/소프트 순서규칙 + 디스패처 (채널 B) ═
  Base.extend({
    evt: z.literal('edit_gate_result'), path: z.string(),
    gate: z.enum(['gate1_not_read', 'gate2_stale', 'pass']),
    st_timestamp: z.number().nullable(), file_mtime: z.number(),
  }),
  Base.extend({ evt: z.literal('state_self_updated'), path: z.string(), new_timestamp: z.number() }),
  Base.extend({
    evt: z.literal('nudge_emitted'),
    type: z.enum(['truncation', 'typo_suggest', 'reread_stub', 'read_redirect', 'multi_match']),
    detail: z.string(),
  }),
  Base.extend({
    evt: z.literal('tool_search_called'), query: z.string(),
    mode: z.string().optional(), results: z.array(z.string()).optional(),
  }),
  Base.extend({ evt: z.literal('tool_invoke_called'), name: z.string(), arg_validation: z.string() }),

  // ═ ④ 배치 스케줄링 (채널 A) ═
  Base.extend({
    evt: z.literal('partition_computed'),
    batches: z.array(z.object({ safe: z.boolean(), tools: z.array(z.string()) })),
  }),
  Base.extend({
    evt: z.literal('batch_start'), index: z.number(),
    mode: z.enum(['CONCURRENT', 'SERIAL']), size: z.number(),
  }),
  Base.extend({ evt: z.literal('tool_finish'), tool: z.string(), started_s: z.number(), ended_s: z.number() }),

  // ═ ⑤ 멀티 함수호출 (채널 A) ═
  Base.extend({ evt: z.literal('cycle_start'), cycle: z.number() }), // ReAct 사이클 시작 = 모델 호출 #N
  Base.extend({ evt: z.literal('parallel_calls_emitted'), count: z.number(), names: z.array(z.string()) }),
  Base.extend({ evt: z.literal('tool_call'), call_id: z.string(), name: z.string(), arguments: z.string() }),
  Base.extend({ evt: z.literal('tool_result'), call_id: z.string(), ok: z.boolean(), output: z.string() }),
  Base.extend({ evt: z.literal('loop_terminated'), reason: z.string() }),

  // ═ ⑥ ToolSearch KV캐시 (채널 C) ═
  Base.extend({
    evt: z.literal('request_usage'), req_no: z.number(),
    input_tokens: z.number(), cached_tokens: z.number(),
    cache_status: z.enum(['HIT', 'MISS']),
    miss_reason: z.enum(['cold', 'write_lag', 'server_noise', 'prefix_broken']).nullable(),
  }),
  Base.extend({ evt: z.literal('tools_array_len'), len: z.number() }),
  Base.extend({ evt: z.literal('tool_mounted'), name: z.string(), new_tools_len: z.number() }), // 대조 실험용

  // ═ ⑦ MCP connect/disconnect (채널 B+C) ═
  Base.extend({ evt: z.literal('mcp_connect'), server: z.string() }),
  Base.extend({ evt: z.literal('mcp_disconnect'), server: z.string() }),
  Base.extend({
    evt: z.literal('deferred_delta_flushed'),
    added: z.array(z.string()), removed: z.array(z.string()), no_op: z.boolean().optional(),
  }),
  Base.extend({ evt: z.literal('announced_names_reconstructed'), names: z.array(z.string()) }),
  Base.extend({ evt: z.literal('disconnected_tool_invoke'), name: z.string(), server: z.string() }),

  // ═ ⑧ 목 파일시스템 (기반 신호 — 계측이므로 채널 C로 분류) ═
  Base.extend({ evt: z.literal('file_mtime_bumped'), path: z.string(), mtime: z.number() }),
  Base.extend({ evt: z.literal('external_modify'), path: z.string(), new_mtime: z.number(), by: z.string().optional() }),

  // ═ ⑨ 컨텍스트 전처리 (채널 C, §4.5) ═
  Base.extend({
    evt: z.literal('preprocess_checked'), // 매 사이클 검사 자체를 관측 — 발동 안 해도 구간이 보이게
    chars: z.number(), budget: z.number(), count: z.number(), fired: z.boolean(),
  }),
  Base.extend({ evt: z.literal('preprocess_budget'), moved_to_disk: z.number(), freed_chars: z.number() }),
  Base.extend({ evt: z.literal('preprocess_microcompact'), cleared_count: z.number() }),
  Base.extend({
    evt: z.literal('preprocess_autocompact'),
    before_tokens: z.number(), after_tokens: z.number(), summary_sections: z.array(z.string()),
  }),
  Base.extend({ evt: z.literal('compact_boundary') }), // UI 전용 경계 마커 (모델 미전송)
])
export type Event = z.infer<typeof Event>

// ── 이벤트 메타 — 채널·최소 노출 레벨·기법 번호 (§0·§4.3·§4.4) ─────
// tech: ①~⑨ 기법 번호, null = 루프/P1 공통. jq로 기법별 추출 가능:
//   jq -r 'select(.evt=="edit_gate_result")' 처럼 evt로, 또는 EVENT_META를 붙여 tech로.
export const EVENT_META: Record<Event['evt'], { channel: Channel; minLevel: LogLevel; tech: number | null }> = {
  // 루프 기본
  user_input: { channel: 'A', minLevel: 'quiet', tech: null },
  assistant_text: { channel: 'A', minLevel: 'quiet', tech: null },
  turn_start: { channel: 'A', minLevel: 'normal', tech: null },
  turn_end: { channel: 'A', minLevel: 'normal', tech: null },
  // P1 큐 — 접수 피드백은 항상 표시 (§7.1)
  queue_added: { channel: 'A', minLevel: 'quiet', tech: null },
  queue_empty_enter: { channel: 'A', minLevel: 'quiet', tech: null },
  queue_dropped: { channel: 'A', minLevel: 'quiet', tech: null },
  queue_wait_parallel: { channel: 'A', minLevel: 'quiet', tech: null },
  queue_inject: { channel: 'B', minLevel: 'quiet', tech: null },
  queue_autoturn: { channel: 'A', minLevel: 'quiet', tech: null },
  // ①
  sr_injected: { channel: 'B', minLevel: 'verbose', tech: 1 },
  ghost_message_rebuilt: { channel: 'B', minLevel: 'verbose', tech: 1 },
  spoofing_neutralized: { channel: 'B', minLevel: 'verbose', tech: 1 },
  memory_recalled: { channel: 'B', minLevel: 'verbose', tech: 1 },
  // ②
  pipeline_stage: { channel: 'A', minLevel: 'verbose', tech: 2 },
  gate_blocked: { channel: 'B', minLevel: 'normal', tech: 2 },
  result_truncated: { channel: 'A', minLevel: 'verbose', tech: 2 },
  // ③
  edit_gate_result: { channel: 'B', minLevel: 'normal', tech: 3 },
  state_self_updated: { channel: 'B', minLevel: 'verbose', tech: 3 },
  nudge_emitted: { channel: 'B', minLevel: 'verbose', tech: 3 },
  tool_search_called: { channel: 'B', minLevel: 'verbose', tech: 3 },
  tool_invoke_called: { channel: 'B', minLevel: 'verbose', tech: 3 },
  // ④
  partition_computed: { channel: 'A', minLevel: 'verbose', tech: 4 },
  batch_start: { channel: 'A', minLevel: 'verbose', tech: 4 },
  tool_finish: { channel: 'A', minLevel: 'verbose', tech: 4 },
  // ⑤
  cycle_start: { channel: 'A', minLevel: 'normal', tech: 5 },
  parallel_calls_emitted: { channel: 'A', minLevel: 'verbose', tech: 5 },
  tool_call: { channel: 'A', minLevel: 'normal', tech: 5 },
  tool_result: { channel: 'A', minLevel: 'normal', tech: 5 },
  loop_terminated: { channel: 'A', minLevel: 'normal', tech: 5 },
  // ⑥
  request_usage: { channel: 'C', minLevel: 'normal', tech: 6 },
  tools_array_len: { channel: 'C', minLevel: 'verbose', tech: 6 },
  tool_mounted: { channel: 'C', minLevel: 'verbose', tech: 6 },
  // ⑦
  mcp_connect: { channel: 'B', minLevel: 'normal', tech: 7 },
  mcp_disconnect: { channel: 'B', minLevel: 'normal', tech: 7 },
  deferred_delta_flushed: { channel: 'B', minLevel: 'verbose', tech: 7 },
  announced_names_reconstructed: { channel: 'B', minLevel: 'trace', tech: 7 },
  disconnected_tool_invoke: { channel: 'B', minLevel: 'normal', tech: 7 },
  // ⑧
  file_mtime_bumped: { channel: 'C', minLevel: 'verbose', tech: 8 },
  external_modify: { channel: 'C', minLevel: 'verbose', tech: 8 },
  // ⑨
  preprocess_checked: { channel: 'C', minLevel: 'verbose', tech: 9 },
  preprocess_budget: { channel: 'C', minLevel: 'verbose', tech: 9 },
  preprocess_microcompact: { channel: 'C', minLevel: 'verbose', tech: 9 },
  preprocess_autocompact: { channel: 'C', minLevel: 'verbose', tech: 9 },
  compact_boundary: { channel: 'A', minLevel: 'normal', tech: 9 },
}

// ── 레벨 헬퍼 ───────────────────────────────────────────────────────
export function levelRank(l: LogLevel): number {
  return LOG_LEVELS.indexOf(l)
}

/** 현재 레벨에서 이 이벤트를 화면에 보여줄지 (파일 JSONL은 항상 전문 기록) */
export function visibleAt(evt: Event['evt'], level: LogLevel): boolean {
  return levelRank(level) >= levelRank(EVENT_META[evt].minLevel)
}
