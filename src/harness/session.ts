/**
 * 통합 Session — CC 에이전트 루프 1턴 사이클의 척추.
 *
 *     사용자 질문
 *        ↓ [유저턴 리마인더 수집·주입]                    (reminders)
 *     ┌─ 사이클 반복 ──────────────────────────────────┐
 *     │ [전처리 ① applyToolResultBudget]                (context)
 *     │ [MCP 델타 고지 flush]                           (mcp)
 *     │ thinking — input = [developer] + [유령] + history
 *     │ [스마트 배치: partition → 배치 간 직렬·내 병렬]  (scheduling)
 *     │   각 호출 → [파이프라인 1·2·6·7·8]              (pipeline)
 *     │ [인루프 리마인더 수집 → smoosh/별도 메시지]      (reminders)
 *     └─ function_call 0개 → 최종 답변 ────────────────┘
 *
 * 각 화살표가 곧 모듈 경계다. 어느 장치든 HarnessConfig 플래그로 끄면
 * 해당 cc_* 노트북 이전의 조건이 재현된다.
 *
 * 캐시 계약: tools 배열은 freezeTools로 동결(이름순·세션 내 불변),
 * 전처리·smoosh는 '직전 사이클 fresh 묶음'만 건드림 → 안정 프리픽스 불변.
 *
 * (파이썬 원본: cc_harness/session.py. print → bus.emit — §4.4 ⑤ 이벤트로 치환.
 *  P1 미드턴 주입은 reminders의 queued_command 수집기가 담당 — §3.2 B안의 주입
 *  지점이 곧 '툴 라운드 꼬리' 인루프 수집 지점이다.)
 */
import { bus } from '../bus.js'
import * as prompts from './prompts.js'
import * as schemas from './schemas.js'
import { MODEL, getClient, DEFAULT_HARNESS_CONFIG } from './config.js'
import type { HarnessConfig } from './config.js'
import { ContextBudget } from './context.js'
import { FsTools } from './fsTools.js'
import { MCPRegistry } from './mcp.js'
import { UsageLog } from './metrics.js'
import { Pipeline, ToolRecord, mapBashResult } from './pipeline.js'
import { fromOpenaiSchema } from './registry.js'
import type { RegistryTool } from './registry.js'
import {
  SIDE_QUESTION_TEMPLATE, SR, ReminderPipeline, deliver, ghostMessage, neutralize,
} from './reminders.js'
import type { HistoryItem } from './reminders.js'
import { executeBatches } from './scheduling.js'
import type { FunctionCallLike } from './scheduling.js'
import { World } from './state.js'
import { handleToolInvoke, handleToolSearch, registryNotice } from './toolsearch.js'
import type { SearchState } from './toolsearch.js'

function isError(output: string): boolean {
  return output.startsWith('ERROR') || output.startsWith('<tool_use_error>')
}

/** runCall 결과 — 스케줄러(BatchRunResult)와 구조 호환 */
interface CallResult extends Record<string, unknown> {
  label: string
  output: string
  args: Record<string, unknown> | null
  call?: FunctionCallLike
}

/** 최종 미니 하네스 세션 — World(목 환경)·도구·루프 장치를 전부 소유한다. */
export class Session {
  cfg: HarnessConfig
  model: string
  world: World
  fs: FsTools
  mcp: MCPRegistry | null
  searchState: SearchState
  records: Record<string, ToolRecord>
  tools: schemas.OpenAiToolDef[]
  pipeline: Pipeline | null
  reminders: ReminderPipeline | null
  context: ContextBudget | null
  usage: UsageLog | null
  systemPrompt: string
  history: HistoryItem[] = [] // 유령 메시지는 여기 저장되지 않는다 (매 호출 재생성)
  turn = 0
  roundNo = 0
  prevRoundOutputs: { type: string; call_id: string; output: string }[] = [] // 직전 사이클 묶음 = 다음 전처리 대상

  constructor(overrides: Partial<HarnessConfig> = {}) {
    const cfg = (this.cfg = { ...DEFAULT_HARNESS_CONFIG, ...overrides })
    this.model = cfg.model ?? MODEL

    // 실FS 모드 (TS 신규): true=현재 폴더, 문자열=지정 루트 — 목 orderhub 대신 실제 폴더를 편집
    const realRoot = cfg.realFs === true ? process.cwd() : typeof cfg.realFs === 'string' ? cfg.realFs : null
    this.world = realRoot
      ? new World(new Date().toISOString().slice(0, 10), false, realRoot) // 오늘 날짜 실값, 시드 없음
      : new World()
    this.fs = new FsTools(this.world, {
      nudges: cfg.nudges, gates: cfg.hardGates, inlineSr: cfg.inlineSr, trackRules: cfg.reminders,
    })
    this.mcp = cfg.mcp ? new MCPRegistry() : null
    this.searchState = { discovered: new Set(), searchEvents: [] }

    this.records = this.buildRecords()
    // tools 동결 — 세션 내내 불변 (OpenAI 캐시는 exact prefix match)
    this.tools = schemas.freezeTools(Object.values(this.records).map((r) => r.definition as schemas.OpenAiToolDef))
    this.pipeline = cfg.pipeline
      ? new Pipeline(this.records, { permissionMode: cfg.permissionMode, trace: cfg.tracePipeline })
      : null
    this.reminders = cfg.reminders ? new ReminderPipeline(this.world) : null
    this.context = cfg.preprocess ? new ContextBudget(this.world, cfg.preprocess) : null
    this.usage = cfg.trackCache ? new UsageLog() : null

    this.systemPrompt = this.buildSystemPrompt()
  }

  // ── 구성 ───────────────────────────────────────────────────────
  private buildRecords(): Record<string, ToolRecord> {
    const cfg = this.cfg
    const fs = this.fs
    const records: Record<string, ToolRecord> = {}

    const add = (
      definition: schemas.OpenAiToolDef,
      impl: (args: Record<string, unknown>) => unknown,
      opts: {
        validator?: ((args: Record<string, unknown>) => string | null) | null
        readOnly?: boolean
        mapper?: ((raw: never) => string) | null
        concurrencySafe?: boolean | ((args: Record<string, unknown>) => boolean)
      } = {},
    ): void => {
      records[definition.name] = new ToolRecord({ definition, impl, ...opts } as never)
    }

    // 파일시스템 도구 5종 — 게이트·넛지·인라인 SR은 FsTools 스위치가 담당.
    // 2단계 값 체크(validator)는 하드 게이트를 파이프라인 자리에서도 보여주는 선행 검사 —
    // 구현 내부 게이트가 백스톱이라 어느 쪽이 먼저 걸려도 같은 CC 원문 에러가 나간다.
    // (파이썬 `rec.impl(**args)` 언패킹 → args 객체를 위치 인자로 푸는 래핑은 여기 조립측 책임)
    add(schemas.globTool(cfg.dispatcher), (a) => fs.globFiles(a.pattern as string), {
      readOnly: true, concurrencySafe: true,
    })
    add(
      schemas.grepTool(cfg.dispatcher),
      (a) =>
        fs.grepFiles(
          a.pattern as string,
          a.path as string | undefined,
          a.glob as string | undefined,
          (a.output_mode as string | undefined) ?? 'files_with_matches',
          a.head_limit as number | undefined,
        ),
      { readOnly: true, concurrencySafe: true },
    )
    add(
      schemas.readTool(cfg.hardGates),
      (a) => fs.readFile(a.file_path as string, a.offset as number | undefined, a.limit as number | undefined),
      { readOnly: true, concurrencySafe: true },
    )
    add(
      schemas.editTool(cfg.hardGates),
      (a) =>
        fs.editFile(
          a.file_path as string, a.old_string as string, a.new_string as string,
          (a.replace_all as boolean | undefined) ?? false,
        ),
      {
        validator: cfg.hardGates ? (a) => this.editValidator(a) : null,
        concurrencySafe: false, // 기본값 false — "assume not safe" (Tool.ts:757-760)
      },
    )
    add(schemas.writeTool(cfg.hardGates), (a) => fs.writeFile(a.file_path as string, a.content as string), {
      validator: cfg.hardGates ? (a) => this.writeValidator(a) : null,
      concurrencySafe: false,
    })

    if (cfg.shellTool) {
      // CC Bash 대응 — 구조체 반환 + 8단계 자체 한도 매퍼 + 조건부 동시성 판정
      add(schemas.runCommandTool(), (a) => fs.runCommand(a.command as string), {
        mapper: mapBashResult as never, concurrencySafe: (a) => fs.commandIsReadOnly(a),
      })
    }

    if (cfg.dispatcher) {
      add(schemas.toolSearchDef(cfg.mcp), (a) => this.toolSearchImpl((a.query as string) ?? ''), {
        readOnly: true, concurrencySafe: true,
      })
      add(
        schemas.toolInvokeDef(),
        (a) => this.toolInvokeImpl((a.name as string) ?? '', (a.arguments as Record<string, unknown>) ?? {}),
        { concurrencySafe: false }, // 무엇이든 실행 가능 → 보수적 단독
      )
    }

    return records
  }

  private baseDeferred(): Record<string, RegistryTool> {
    // 하네스 내장 디퍼드 도구 — tools 배열에 안 실리고 레지스트리에만 (이름만 고지)
    return {
      agent_search: fromOpenaiSchema(
        schemas.AGENT_SEARCH_TOOL,
        (a) => this.fs.agentSearch((a.query as string) ?? ''),
        '검색 조사 자율 에이전트 탐색 리서치',
      ),
      todo_write: fromOpenaiSchema(
        schemas.TODO_WRITE_TOOL,
        (a) => this.fs.todoWrite(a.todos as World['todos']),
        '할일 태스크 진행 상황 추적 todo',
      ),
    }
  }

  private deferredRegistry(): Record<string, RegistryTool> {
    const reg = this.baseDeferred()
    if (this.mcp) Object.assign(reg, this.mcp.visible()) // 연결된 MCP 서버의 도구만 검색에 노출
    return reg
  }

  private buildSystemPrompt(): string {
    // `# 도구 사용 정책` 하위 섹션 순서: 레지스트리 고지 → 위임 → 할일
    // (도구를 소개하는 섹션이 그 도구를 쓰는 정책보다 앞에 오도록)
    const policy: string[] = []
    if (this.world.realRoot) {
      // 실FS 모드: 모델이 루트 절대경로를 알아야 read/glob이 첫 시도에 명중한다.
      // 세션 시작 시 1회 조립 — 시스템 프롬프트 동결(캐시 계약)은 그대로 유지된다.
      policy.push(
        '# 작업 환경\n' +
          `실제 파일시스템에서 작업한다. 작업 루트(절대경로): ${this.world.realRoot}\n` +
          '모든 파일 경로는 이 루트 안의 절대경로를 사용한다. glob 패턴도 루트 절대경로로 시작한다.\n',
      )
    }
    if (this.cfg.dispatcher) {
      policy.push(registryNotice(Object.keys(this.baseDeferred())))
      policy.push(prompts.DELEGATION_POLICY)
    }
    if (this.cfg.todoMode) policy.push(prompts.TODO_SYSTEM_EXTRA)
    return prompts.buildSystemPrompt(...policy)
  }

  // ── 2단계 값 체크 (validateInput) — 하드 게이트가 파이프라인 자리에 앉는다 ──
  private editValidator(args: Record<string, unknown>): string | null {
    // 하드 원본의 검사 순서 보존: old==new 검사 → 게이트1/2 (동시 해당 시 old==new가 우선)
    if (args.old_string === args.new_string) {
      return '바꿀 내용이 없습니다: old_string과 new_string이 완전히 동일합니다.'
    }
    const fp = args.file_path as string
    if (this.world.fs.has(fp)) return this.fs.writeGates(fp)
    return null
  }

  private writeValidator(args: Record<string, unknown>): string | null {
    const fp = args.file_path as string | undefined
    if (fp && this.world.fs.has(fp)) {
      const gate = this.fs.writeGates(fp)
      if (gate) return gate
      if (this.world.fs.get(fp)!.content === args.content) {
        // 원본 파이프라인 validate_write_note의 동일내용 검사 이식
        return '기존 내용과 동일함 — 변경사항 없음.'
      }
    }
    return null
  }

  // ── 디스패처 구현 (tool_search / tool_invoke 레코드의 impl) ────
  private toolSearchImpl(query: string): string {
    const connected = this.mcp
      ? Object.entries(this.mcp.connected).filter(([, v]) => v).map(([k]) => k)
      : null
    return handleToolSearch(query, this.deferredRegistry(), this.searchState, connected)
  }

  private toolInvokeImpl(name: string, args: Record<string, unknown>): string {
    const allPool = this.mcp ? this.mcp.allPool : null
    return handleToolInvoke(name, args, this.deferredRegistry(), this.searchState, allPool)
  }

  // ── MCP 연결/해제 (모델 고지는 다음 수집 지점의 델타가 담당) ───
  mcpConnect(server: string): void {
    if (!this.mcp) throw new Error('HarnessConfig(mcp=true)로 세션을 만들어야 합니다')
    this.mcp.connect(server)
  }

  mcpDisconnect(server: string): void {
    if (!this.mcp) throw new Error('HarnessConfig(mcp=true)로 세션을 만들어야 합니다')
    this.mcp.disconnect(server)
  }

  // ── 호출 1건 실행 (스케줄러의 run_fn) ──────────────────────────
  private safetyOf(name: string): ((args: Record<string, unknown>) => boolean) | null {
    const rec = this.records[name]
    return rec ? (args) => rec.isSafe(args) : null
  }

  private async runCall(call: FunctionCallLike): Promise<CallResult> {
    let label = call.name
    let args: Record<string, unknown> | null
    try {
      args = JSON.parse(call.arguments) as Record<string, unknown>
    } catch {
      args = null
    }
    if (call.name === 'tool_invoke' && args && typeof args === 'object') {
      label = `tool_invoke→${(args.name as string) || '?'}`
    }
    // 원본 print(🔧/⛔ 2줄) → tool_call/tool_result 이벤트 (§4.4 ⑤) — 실행 전/후에 각각
    bus.emit({ evt: 'tool_call', call_id: call.call_id, name: call.name, arguments: call.arguments })

    let output: string
    if (!(call.name in this.records) && Object.hasOwn(this.deferredRegistry(), call.name)) {
      // 레지스트리 도구 직접 호출 거부 — 원본 dispatch의 반응형 힌트 보존
      output = `ERROR: '${call.name}'은 직접 호출할 수 없습니다. tool_invoke를 사용하세요.`
    } else if (this.pipeline) {
      output = await this.pipeline.run(call.name, call.arguments)
    } else {
      // 파이프라인 off — 직접 실행 (멀티 함수콜 베이스라인 경로)
      const rec = this.records[call.name]
      if (!rec) {
        output = `ERROR: 알 수 없는 도구 '${call.name}'`
      } else if (args === null) {
        output = 'ERROR: 잘못된 인자입니다. 도구 스키마에 맞춰 다시 호출하세요.'
      } else {
        try {
          output = rec.mapResult(await rec.impl(args))
        } catch (e) {
          // 인자 검증 게이트 — 검증 실패도 에러 tool_result로 돌려 자기교정
          // (파이썬은 TypeError/Exception 분기 — JS엔 kwargs TypeError 대응물이 없어 단일 처리)
          output = `ERROR: 실행 실패: ${String(e)}`
        }
      }
    }
    bus.emit({ evt: 'tool_result', call_id: call.call_id, ok: !isError(output), output })
    return { label, output, args }
  }

  // ── 메인 루프 ──────────────────────────────────────────────────
  async ask(question: string, maxRounds?: number, source: 'user' | 'queued' = 'user'): Promise<string | null> {
    const cfg = this.cfg
    const rounds = maxRounds ?? cfg.maxRounds
    this.turn += 1
    bus.turn = this.turn // 이벤트 공통 turn 스탬프 갱신 (라이터는 세션 하나)
    bus.emit({ evt: 'user_input', text: question }) // 원본 print(💬)
    bus.emit({ evt: 'turn_start', n: this.turn, source })
    const turnT0 = performance.now()
    let tokIn = 0
    let tokOut = 0
    let tokCached = 0

    if (cfg.spoofGuard) question = neutralize(question) // 스푸핑 방어
    if (this.mcp) {
      // MCP 델타 — 턴 시작 수집 지점: 델타가 유저 메시지보다 '먼저' 실린다 (CC·원본 순서 보존)
      const delta = this.mcp.deltaMessage(this.history)
      if (delta) this.history.push(delta)
    }
    this.history.push({ role: 'user', content: question })
    if (this.reminders) {
      // 주입 지점 1 — 유저 턴 엔트리
      deliver(this.history, this.reminders.collectUserTurn(question), 'user_turn')
    }

    let cycle = 0
    for (let i = 0; i < rounds; i++) {
      cycle += 1
      this.roundNo += 1
      // 원본 print(═══ 사이클 N (모델 호출 #N) ═══) → 사이클 마커 이벤트
      bus.emit({ evt: 'cycle_start', cycle })

      // [사이클 맨 위] 전처리 ① — 직전 사이클 fresh 묶음만 in-place 정리
      const offloaded = this.context ? this.context.apply(this.prevRoundOutputs) : 0
      // MCP 델타 고지 — 인루프 수집 지점(케이스 B): 미드턴 connect/disconnect 커버 (query.ts:1569)
      if (this.mcp) {
        const delta = this.mcp.deltaMessage(this.history)
        if (delta) this.history.push(delta)
      }

      // 유령 메시지는 매 호출 재생성 — 이력이 아니라 '매번 다시 인쇄되는 표지'
      const inputList: HistoryItem[] = [{ role: 'developer', content: this.systemPrompt }]
      if (cfg.ghost) inputList.push(ghostMessage(this.world) as HistoryItem)
      inputList.push(...this.history)

      if (this.usage) this.usage.snapshot(inputList, offloaded)
      const start = performance.now()
      const response = await getClient().responses.create({
        model: this.model,
        input: inputList as never,
        tools: this.tools as never,
        ...(cfg.promptCacheKey ? { prompt_cache_key: cfg.promptCacheKey } : {}),
      })
      const elapsed = (performance.now() - start) / 1000
      if (this.usage) {
        this.usage.record(response as unknown as Parameters<UsageLog['record']>[0], elapsed, this.turn, this.tools.length)
      }
      const usage = (response as { usage?: { input_tokens?: number; output_tokens?: number; input_tokens_details?: { cached_tokens?: number } } }).usage
      tokIn += usage?.input_tokens ?? 0
      tokOut += usage?.output_tokens ?? 0
      tokCached += usage?.input_tokens_details?.cached_tokens ?? 0

      this.history.push(...(response.output as unknown as HistoryItem[]))
      const calls = (response.output as unknown as HistoryItem[])
        .filter((item) => item.type === 'function_call') as unknown as FunctionCallLike[]
      if (!calls.length) {
        // 원본 print(═══ 사이클 ═══ / 🤖 최종 답변)
        bus.emit({ evt: 'loop_terminated', reason: `사이클 ${cycle}: function_call 0개 → 최종 답변` })
        bus.emit({ evt: 'assistant_text', text: response.output_text })
        bus.emit({
          evt: 'turn_end', n: this.turn, duration_s: (performance.now() - turnT0) / 1000,
          input_tokens: tokIn, output_tokens: tokOut, cache_read: tokCached,
        })
        return response.output_text
      }
      if (calls.length > 1) {
        bus.emit({ evt: 'parallel_calls_emitted', count: calls.length, names: calls.map((c) => c.name) })
      }

      // 스마트 배치: 파티션 → 배치 간 직렬·배치 내 병렬. 결과는 emit 순서로 방출.
      let results: CallResult[]
      if (cfg.scheduling && calls.length > 1) {
        // BatchRunResult가 call을 이미 포함하고, 방출 순서 = emit 순서 (원본 zip 대응)
        const batchResults = await executeBatches(
          calls, (c) => this.runCall(c), (name) => this.safetyOf(name),
          undefined, cfg.traceScheduling,
        )
        results = batchResults as unknown as CallResult[]
      } else {
        results = []
        for (const c of calls) {
          // 받은 순서대로 순차 실행
          const r = await this.runCall(c)
          r.call = c
          results.push(r)
        }
      }

      let usedTodo = false
      const invoked: string[] = []
      const fresh: { type: string; call_id: string; output: string }[] = []
      for (const r of results) {
        // emit 순서 그대로 function_call_output 추가
        const call = r.call!
        const output = r.output
        const args = r.args
        const item = { type: 'function_call_output', call_id: call.call_id, output }
        this.history.push(item)
        fresh.push(item)
        if (this.context) this.context.noteCall(call.call_id, call.name, args, this.roundNo)
        const target =
          call.name === 'tool_invoke' && args && typeof args === 'object'
            ? (args.name as string | undefined)
            : call.name
        if (call.name === 'tool_invoke') invoked.push('실행:' + String(target ?? '?'))
        if (target === 'todo_write' && !isError(output)) usedTodo = true
      }
      this.prevRoundOutputs = fresh

      // search_events는 계측 여부와 무관하게 매 라운드 드레인 (무한 적립 방지)
      const events = [...this.searchState.searchEvents, ...invoked]
      this.searchState.searchEvents = []
      if (this.usage) this.usage.noteEvents(events)

      if (this.reminders) {
        // 주입 지점 2 — 툴 라운드 꼬리 (P1 미드턴 큐 주입도 여기서: queued_command 수집기)
        this.reminders.noteRound(usedTodo)
        deliver(this.history, this.reminders.collectInLoop(), 'in_loop')
      }
    }

    bus.emit({ evt: 'loop_terminated', reason: '최대 라운드 초과 — 데모를 여기서 멈춥니다.' })
    bus.emit({
      evt: 'turn_end', n: this.turn, duration_s: (performance.now() - turnT0) / 1000,
      input_tokens: tokIn, output_tokens: tokOut, cache_read: tokCached,
    })
    return null
  }

  // ── 사이드 질문 — 비-어태치먼트 ⑤ (CC sideQuestion.ts:61) ──────
  async sideQuestion(question: string): Promise<string> {
    bus.emit({ evt: 'user_input', text: `(사이드 질문) ${question}` })
    const body = SIDE_QUESTION_TEMPLATE.replace('{question}', neutralize(question))
    const inputList: HistoryItem[] = [{ role: 'developer', content: this.systemPrompt }]
    if (this.cfg.ghost) inputList.push(ghostMessage(this.world) as HistoryItem)
    inputList.push(...this.history, { role: 'user', content: SR(body) })
    // tool_choice="none" — 사이드 질문은 도구 없이 한 번의 응답으로
    const response = await getClient().responses.create({
      model: this.model, input: inputList as never, tools: this.tools as never, tool_choice: 'none',
    })
    bus.emit({ evt: 'assistant_text', text: response.output_text })
    return response.output_text
  }

  // ── 상태 요약 (원본 describe의 print → 문자열 반환, 표시는 뷰 소관) ──
  describe(): string {
    const lines = [
      `js-code Session — model=${this.model}`,
      `  config: ${JSON.stringify(this.cfg)}`,
      `  동결 tools(${this.tools.length}): ${JSON.stringify(this.tools.map((t) => t.name))}`,
    ]
    if (this.cfg.dispatcher) {
      const reg = Object.keys(this.deferredRegistry())
      lines.push(`  디퍼드 레지스트리(${reg.length}): ${JSON.stringify(reg)}`)
    }
    lines.push(`  시스템 프롬프트 ${this.systemPrompt.length}자 · 목 FS ${this.world.fs.size}파일`)
    return lines.join('\n')
  }
}
