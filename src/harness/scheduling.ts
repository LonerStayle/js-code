/**
 * src/harness/scheduling.ts — cc_harness/scheduling.py 1:1 포팅.
 *
 * 스마트 배치 스케줄링 — CC partitionToolCalls + runTools 이식.
 *
 * 핵심은 "분리"가 아니라 "단독(solo)". 규칙 4가지 (전부 소스 검증분):
 * 1. 도구 단위 isConcurrencySafe 선언 — 파일 겹침 분석은 존재하지 않음 (Tool.ts:757-760 기본 false)
 * 2. 연속 safe만 병합, unsafe는 서로 이웃해도 각자 단독 (toolOrchestration.ts:109, :112)
 * 3. 배치 간 직렬, 배치 내 병렬 — 동시성 한도 기본 10 (toolOrchestration.ts:26-81)
 * 4. 모델 emit 순서 그대로 — 재배열 없음, 짝짓기는 call_id (query.ts:820-824)
 *
 * partitionToolCalls 주석 원문 (toolOrchestration.ts:86-90):
 *     Partition tool calls into batches where each batch is either:
 *     1. A single non-read-only tool, or          ← unsafe = "단독 1개"
 *     2. Multiple consecutive read-only tools     ← safe = "연속"일 때만 병합
 *
 * 관측 (기획서 §4.4 ④): 파티션 → partition_computed, 배치 착수 → batch_start,
 * 툴 완료 → tool_finish (완료 순서대로 방출 — "완료 순서 ≠ emit 순서"가 로그에 드러난다).
 * 원본의 trace print는 전부 bus.emit으로 대체 — trace 플래그와 무관하게 상시 방출하고
 * 뷰 레벨(§4.3)이 필터한다 (§4.1 "JSONL은 항상 전문").
 *
 * 동시성: asyncio 대신 Promise — ThreadPoolExecutor(max_workers) ≒ 배치별 세마포어(한도 10).
 * time.monotonic()/perf_counter() → performance.now()/1000 (초 단위 유지).
 */
import { bus } from '../bus.js'
import { MAX_TOOL_USE_CONCURRENCY } from './config.js'

/** OpenAI Responses function_call 아이템의 필요 필드 (SimpleNamespace 대응) — call_id는 API 원 필드명 유지 */
export interface FunctionCallLike {
  name: string
  arguments: string
  call_id: string
}

/** 파티션 결과 1배치 — 키 이름은 CC 원명(isConcurrencySafe) 그대로 */
export interface ToolBatch {
  isConcurrencySafe: boolean
  blocks: FunctionCallLike[]
}

export type SafetyJudge = (args: Record<string, unknown>) => boolean
export type SafetyOf = (name: string) => SafetyJudge | null | undefined

/** run_fn 결과 dict + call/started/ended 부착분 (초 단위, 턴 시작 기준) */
export interface BatchRunResult extends Record<string, unknown> {
  call: FunctionCallLike
  started: number
  ended: number
}

export type RunFn = (call: FunctionCallLike) => Record<string, unknown> | Promise<Record<string, unknown>>
export type LatencyFn = (name: string, args: Record<string, unknown>) => number

/**
 * CC partitionToolCalls (toolOrchestration.ts:95-115) 재현.
 *
 * safetyOf(name) -> (args -> boolean) | null. 판정 실패는 전부 보수적 false:
 * 인자 파싱(Zod safeParse) 실패 → false, 판정 함수가 throw → false.
 */
export function partitionToolCalls(functionCalls: FunctionCallLike[], safetyOf: SafetyOf): ToolBatch[] {
  const batches: ToolBatch[] = []
  for (const call of functionCalls) {
    const judge = safetyOf(call.name)
    let safe: boolean
    try {
      const parsed = JSON.parse(call.arguments) as Record<string, unknown> // Zod safeParse 대응
      safe = judge ? Boolean(judge(parsed)) : false
    } catch {
      safe = false // 검증 실패 / 판정 중 throw → 보수적 false
    }
    if (safe && batches.length && batches[batches.length - 1].isConcurrencySafe) {
      batches[batches.length - 1].blocks.push(call) // safe + 직전 배치도 safe → 합류 (:109)
    } else {
      batches.push({ isConcurrencySafe: safe, blocks: [call] }) // 아니면 무조건 새 배치 (:112)
    }
  }
  return batches
}

export function brief(call: FunctionCallLike): string {
  const args = call.arguments ? (JSON.parse(call.arguments) as Record<string, unknown>) : {}
  const first = Object.values(args)[0] ?? ''
  return `${call.name}(${String(first).slice(0, 24)})`
}

// (원본 print_partition 생략 — partition_computed 이벤트 방출로 대체, executeBatches 안에서 emit)

// ── 오프라인 파티션 테스트용 가짜 function_call 팩토리 ──────────────
let _seq = 0

export function fake(name: string, args: Record<string, unknown> = {}): FunctionCallLike {
  _seq += 1
  return { name, arguments: JSON.stringify(args), call_id: `tu_${_seq}` }
}

// ── 세마포어 (외부 패키지 금지 — 직접 구현) ─────────────────────────
// ThreadPoolExecutor(max_workers=concurrency) 대응: 동시 실행 슬롯을 한도로 제한한다.
function makeSemaphore(limit: number): <T>(fn: () => Promise<T>) => Promise<T> {
  let active = 0
  const waiters: (() => void)[] = []
  const acquire = (): Promise<void> =>
    new Promise((resolve) => {
      if (active < limit) {
        active += 1
        resolve()
      } else {
        waiters.push(() => {
          active += 1
          resolve()
        })
      }
    })
  const release = (): void => {
    active -= 1
    const next = waiters.shift()
    if (next) next()
  }
  return async <T>(fn: () => Promise<T>): Promise<T> => {
    await acquire()
    try {
      return await fn()
    } finally {
      release()
    }
  }
}

/**
 * CC runTools 구조 재현 — 배치 간 직렬 · 배치 내 병렬 · 방출은 emit 순서 고정.
 *
 * runFn(call) -> {"label", "output", ...} — 호출 1건 실행 (파이프라인 등).
 * latencyFn(name, args) -> 초 — 모의 지연 (완료 순서 뒤섞기 시연용, 기본 없음).
 * trace — 시그니처 보존용 (원본의 print 게이트). TS판은 상시 bus.emit, 뷰 레벨이 필터.
 * 반환: emit 순서 그대로의 결과 리스트 (짝짓기는 call_id).
 */
export async function executeBatches(
  functionCalls: FunctionCallLike[],
  runFn: RunFn,
  safetyOf: SafetyOf,
  concurrency: number = MAX_TOOL_USE_CONCURRENCY,
  trace = true, // 미사용 — 시그니처 보존용 (상시 emit + 뷰 레벨 필터가 대체)
  latencyFn?: LatencyFn,
): Promise<BatchRunResult[]> {
  const batches = partitionToolCalls(functionCalls, safetyOf)
  bus.emit({
    evt: 'partition_computed',
    batches: batches.map((b) => ({ safe: b.isConcurrencySafe, tools: b.blocks.map((c) => c.name) })),
  })
  const t0 = performance.now()
  const resultsById = new Map<string, BatchRunResult>()

  const runOne = async (call: FunctionCallLike): Promise<BatchRunResult> => {
    const started = (performance.now() - t0) / 1000
    if (latencyFn) {
      try {
        const sec = latencyFn(call.name, JSON.parse(call.arguments) as Record<string, unknown>)
        await new Promise<void>((resolve) => setTimeout(resolve, sec * 1000))
      } catch {
        // 원본: except Exception: pass
      }
    }
    const r = { ...(await runFn(call)) } as BatchRunResult
    r.call = call
    r.started = started
    r.ended = (performance.now() - t0) / 1000
    // 완료 시점 방출 — 병렬 배치에서 완료 순서가 emit 순서와 다를 수 있음이 그대로 보인다
    bus.emit({ evt: 'tool_finish', tool: call.name, started_s: r.started, ended_s: r.ended })
    return r
  }

  let i = 0
  for (const batch of batches) {
    i += 1
    const blocks = batch.blocks
    if (batch.isConcurrencySafe) {
      bus.emit({ evt: 'batch_start', index: i, mode: 'CONCURRENT', size: blocks.length })
      const withSlot = makeSemaphore(concurrency)
      await Promise.all(
        blocks.map((c) =>
          withSlot(async () => {
            const r = await runOne(c)
            resultsById.set(r.call.call_id, r)
          }),
        ),
      )
      // (원본 print 생략: "⏱ 완료 순서(뒤죽박죽 가능)" — tool_finish 이벤트의 도착 순서가 대체)
    } else {
      bus.emit({ evt: 'batch_start', index: i, mode: 'SERIAL', size: blocks.length })
      for (const c of blocks) {
        const r = await runOne(c)
        resultsById.set(r.call.call_id, r)
      }
    }
  }

  // (원본 print 생략: latency_fn 타임라인 표 — tool_finish{started_s, ended_s}가 동일 정보를 이벤트로 제공)

  // 방출: 완료 순서와 무관하게 모델이 부른 순서(emit 순서) 그대로 — call_id 로 짝지음
  return functionCalls.map((c) => resultsById.get(c.call_id)!)
}
