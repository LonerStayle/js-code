/**
 * src/harness/pipeline.ts — cc_harness/pipeline.py 1:1 포팅.
 *
 * 도구 실행 파이프라인 — CC checkPermissionsAndCallTool() 10단계 중 1·2·6·7·8 이식 (축소판).
 *
 * | 단계 | 이름 | 여기 |
 * |---|---|---|
 * | 1 | 형식 체크 (Zod safeParse) | stage1SchemaCheck |
 * | 2 | 값 체크 (validateInput) | ToolRecord.validator |
 * | 3 | 투기 분류기 (Bash 전용 LLM) | 생략 |
 * | 4 | 입력 정규화 (backfill) | 생략 |
 * | 5 | Pre훅 | 생략 |
 * | 6 | 권한 (canUseTool) | stage6CheckPermission |
 * | 7 | 실행 (tool.call) | ToolRecord.impl |
 * | 8 | 결과 변환 (mapToolResultToToolResultBlockParam) | ToolRecord.mapper |
 * | 9 | 텔레메트리 | 생략 (trace print가 대행 → 여기선 bus.emit이 대행) |
 * | 10 | Post훅 | 생략 |
 *
 * 핵심 설계: 7단계(되돌릴 수 없는 실행)에 도달하기 전에, 되돌릴 수 있는 검사(1·2·6)로
 * 최대한 걸러낸다. 게이트에서 죽으면 <tool_use_error> 문자열을 function_call_output으로
 * 돌려줘서 모델이 스스로 수정·재시도하게 한다.
 *
 * CC 개발자 주석: "surprisingly, the model is not great at generating valid input."
 *
 * 관측 (기획서 §4.4 ②): 단계 통과/차단 → pipeline_stage, 차단 → gate_blocked,
 * 8단계 상한 초과 → result_truncated. 원본의 trace print는 전부 bus.emit으로 대체 —
 * trace 플래그와 무관하게 상시 방출하고 뷰 레벨(§4.3)이 필터한다 (§4.1 "JSONL은 항상 전문").
 */
import { randomBytes } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { bus } from '../bus.js'
import { BASH_MAX_RESULT_CHARS, BASH_PREVIEW_CHARS } from './config.js'

/** JSON 스키마 type → 값 검사 (파이썬 PY_TYPES: JSON type명 → 파이썬 타입 매핑 대응) */
export const PY_TYPES: Record<string, (v: unknown) => boolean> = {
  string: (v) => typeof v === 'string',
  integer: (v) => typeof v === 'number' && Number.isInteger(v),
  number: (v) => typeof v === 'number',
  boolean: (v) => typeof v === 'boolean',
  object: (v) => typeof v === 'object' && v !== null && !Array.isArray(v),
  array: (v) => Array.isArray(v),
}

// ── 파이썬 stdlib 대응 헬퍼 (repr / fnmatch) ────────────────────────

function pyRepr(v: unknown): string {
  // 파이썬 f-string {x!r}/{dict} 표기 대응 — <tool_use_error> 문구의 동적 부분 형식 보존
  if (typeof v === 'string') return `'${v.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`
  if (v === true) return 'True'
  if (v === false) return 'False'
  if (v === null || v === undefined) return 'None'
  if (Array.isArray(v)) return '[' + v.map(pyRepr).join(', ') + ']'
  if (typeof v === 'object') {
    return (
      '{' +
      Object.entries(v as Record<string, unknown>)
        .map(([k, val]) => `${pyRepr(k)}: ${pyRepr(val)}`)
        .join(', ') +
      '}'
    )
  }
  return String(v)
}

function fnmatch(name: string, pattern: string): boolean {
  // 파이썬 fnmatch.fnmatch 축약 이식 (deny 규칙 매칭용) — '*' 임의 문자열, '?' 한 글자, '[seq]' 클래스
  let out = ''
  let i = 0
  while (i < pattern.length) {
    const c = pattern[i]
    if (c === '*') {
      out += '.*'
      i += 1
    } else if (c === '?') {
      out += '.'
      i += 1
    } else if (c === '[') {
      let j = i + 1
      if (j < pattern.length && (pattern[j] === '!' || pattern[j] === ']')) j += 1
      while (j < pattern.length && pattern[j] !== ']') j += 1
      if (j >= pattern.length) {
        out += '\\['
        i += 1
      } else {
        let stuff = pattern.slice(i + 1, j).replace(/\\/g, '\\\\')
        if (stuff.startsWith('!')) stuff = '^' + stuff.slice(1)
        out += `[${stuff}]`
        i = j + 1
      }
    } else {
      out += c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      i += 1
    }
  }
  return new RegExp(`^(?:${out})$`, 's').test(name)
}

// ── 타입 (파이썬 dict 구조의 구조적 타입화) ─────────────────────────

/** OpenAI 도구 정의의 parameters (JSON 스키마 dict 대응) */
export interface ToolParametersSchema {
  type: string
  properties: Record<string, { type?: string; description?: string; [k: string]: unknown }>
  required?: string[]
  additionalProperties?: boolean
}

/** OpenAI 도구 정의 (1단계 스키마 + tools 배열 소스) */
export interface ToolDefinition {
  type?: string
  name: string
  description?: string
  strict?: boolean
  parameters: ToolParametersSchema
}

/** kwargs 구현 대응 — TS엔 kwargs가 없어 args 객체 하나를 받는다 (호출측이 언패킹 래핑) */
export type ToolImpl = (args: Record<string, unknown>) => unknown | Promise<unknown>
export type ToolValidator = (args: Record<string, unknown>) => string | null | undefined
export type ToolMapper = (raw: unknown) => string
export type ConcurrencySafe = boolean | ((args: Record<string, unknown>) => boolean)
export type PermissionMode = 'default' | 'acceptAll' | 'dontAsk'
export type AskFn = (prompt: string) => string | Promise<string>

export class ToolRecord {
  /**
   * 도구 1레코드에 파이프라인·스케줄링 메타를 전부 부착 (통합 지점).
   *
   * definition       — OpenAI 도구 정의 (1단계 스키마 + tools 배열 소스)
   * impl             — kwargs 구현 (7단계)
   * validator        — 2단계 값 체크: args -> 에러문자열 | null (파일 열어봐야 아는 검증)
   * readOnly         — 6단계: 읽기 전용이면 자동 allow
   * mapper           — 8단계: 원시 결과 -> tool_result 문자열 (도구별 자체 크기 한도 포함)
   * concurrencySafe  — 파티션: boolean 또는 args->boolean (CC isConcurrencySafe — 기본값 "assume not safe")
   */

  definition: ToolDefinition
  impl: ToolImpl
  validator: ToolValidator | null
  readOnly: boolean
  mapper: ToolMapper | null
  concurrencySafe: ConcurrencySafe

  constructor(opts: {
    definition: ToolDefinition
    impl: ToolImpl
    validator?: ToolValidator | null
    readOnly?: boolean
    mapper?: ToolMapper | null
    concurrencySafe?: ConcurrencySafe
  }) {
    this.definition = opts.definition
    this.impl = opts.impl
    this.validator = opts.validator ?? null
    this.readOnly = opts.readOnly ?? false
    this.mapper = opts.mapper ?? null
    this.concurrencySafe = opts.concurrencySafe ?? false
  }

  get name(): string {
    return this.definition.name
  }

  isSafe(args: Record<string, unknown>): boolean {
    const s = this.concurrencySafe
    return typeof s === 'function' ? Boolean(s(args)) : Boolean(s)
  }

  mapResult(raw: unknown): string {
    if (this.mapper) {
      return this.mapper(raw)
    }
    return typeof raw === 'string' ? raw : JSON.stringify(raw) // json.dumps(ensure_ascii=False) 대응
  }
}

/**
 * CC BashTool 매핑 이식: stdout·stderr·exit code를 filter(Boolean).join. 빈 stderr는 생략,
 * 성공(exit 0)이면 exit code도 생략 — 에러일 때만 "Exit code N"이 stdout 뒤에 붙는다.
 * 대용량 축소도 이 매핑 함수 '안'에 있다 — Bash 자신의 한도 30,000자 (FileRead=Infinity, Grep=20,000).
 */
export function mapBashResult(raw: { stdout?: string; stderr?: string; exit_code?: number }): string {
  const parts = [raw.stdout ?? '', raw.stderr ?? '']
  if ((raw.exit_code ?? 0) !== 0) {
    parts.push(`Exit code ${raw.exit_code}`)
  }
  const text = parts.filter(Boolean).join('\n')
  if (text.length <= BASH_MAX_RESULT_CHARS) {
    return text
  }
  const path = join(tmpdir(), `tool_result_${randomBytes(4).toString('hex')}.txt`)
  writeFileSync(path, text, 'utf-8')
  bus.emit({
    evt: 'result_truncated',
    original_chars: text.length,
    preview_chars: BASH_PREVIEW_CHARS,
    saved_path: path,
  })
  return (
    `Output too large (${text.length.toLocaleString('en-US')} chars). Full output saved to: ${path}\n` +
    `Preview (first ${BASH_PREVIEW_CHARS} chars):\n${text.slice(0, BASH_PREVIEW_CHARS)}`
  )
}

export class Pipeline {
  /** checkPermissionsAndCallTool 축소판 오케스트레이터 (0 레지스트리 → 1 → 2 → 6 → 7 → 8). */

  records: Record<string, ToolRecord> // name -> ToolRecord
  denyRules: [string, string][]
  permissionMode: PermissionMode // "default" | "acceptAll" | "dontAsk"
  askFn: AskFn
  /** 시그니처 보존용 — 원본의 print 게이트. TS판은 상시 bus.emit, 뷰 레벨(§4.3)이 필터 */
  trace: boolean

  constructor(
    records: Record<string, ToolRecord>,
    opts: {
      denyRules?: [string, string][]
      permissionMode?: PermissionMode
      askFn?: AskFn
      trace?: boolean
    } = {},
  ) {
    this.records = records
    // deny 규칙이 항상 최우선 — 환경변수 파일 쓰기 금지 (원본: [("write_note", "*.env*")])
    this.denyRules = opts.denyRules ?? [
      ['Write', '*.env*'],
      ['Edit', '*.env*'],
    ]
    this.permissionMode = opts.permissionMode ?? 'acceptAll'
    // default 모드의 Y/N 질문 — 콜백 주입형. 원본 기본값은 블로킹 input()이지만 Node엔 대응물이
    // 없어(HITL 승인은 비목표, 기획서 §1.3) 기본은 항상 'n'(거부) — default 모드 사용 시 askFn 주입 필요
    this.askFn = opts.askFn ?? (() => 'n')
    this.trace = opts.trace ?? false
  }

  // ── [1] 형식 체크 (Zod safeParse 흉내) — JSON '종이'만 심사, I/O 없음 ──
  stage1SchemaCheck(name: string, rawArguments: string): [Record<string, unknown> | null, string | null] {
    const schema = this.records[name].definition.parameters
    let parsed: unknown
    try {
      parsed = JSON.parse(rawArguments)
    } catch (e) {
      return [null, `JSON 파싱 실패: ${e instanceof Error ? e.message : String(e)}`]
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return [null, `객체가 아님: ${pyRepr(parsed)}`]
    }
    const args = parsed as Record<string, unknown>
    const unknownKeys = Object.keys(args).filter((k) => !(k in schema.properties)).sort()
    if (unknownKeys.length) {
      // strictObject — 미지 키 거부 (내부 전용 필드 몰래 끼우기 차단)
      return [null, `허용되지 않은 키: ${pyRepr(unknownKeys)}`]
    }
    const missing = (schema.required ?? []).filter((k) => !(k in args)).sort()
    if (missing.length) {
      return [null, `필수 키 누락: ${pyRepr(missing)}`]
    }
    for (const [key, value] of Object.entries(args)) {
      const expected = schema.properties[key].type
      if (expected && expected in PY_TYPES && !PY_TYPES[expected](value)) {
        return [null, `'${key}'는 ${expected} 타입이어야 함 (받은 값: ${pyRepr(value)})`]
      }
    }
    return [args, null]
  }

  // ── [6] 권한 (canUseTool) — deny 규칙 최우선 → 읽기 전용 allow → 모드별 분기 ──
  async stage6CheckPermission(
    name: string,
    args: Record<string, unknown>,
  ): Promise<['allow' | 'deny', string]> {
    const target = String(args.file_path || args.filename || args.path || '')
    for (const [ruleTool, pattern] of this.denyRules) {
      if (name === ruleTool && fnmatch(target, pattern)) {
        return ['deny', `deny 규칙 매칭: ${ruleTool}(${pattern})`]
      }
    }
    if (this.records[name].readOnly) {
      return ['allow', '읽기 전용 도구']
    }
    if (this.permissionMode === 'acceptAll') {
      return ['allow', 'acceptAll 모드']
    }
    if (this.permissionMode === 'dontAsk') {
      return ['deny', 'dontAsk 모드 — 쓰기 도구 자동 거부']
    }
    // default 모드: 사용자에게 직접 묻는다 (CC 터미널의 [Y] Allow / [N] Deny)
    const answer = await this.askFn(`쓰기 도구 실행을 허용할까요? ${name}(${pyRepr(args)}) [y/n] `)
    if (answer === 'y') {
      return ['allow', '사용자 승인']
    }
    return ['deny', '사용자 거부']
  }

  /**
   * function_call 하나를 1→2→6→7→8 게이트에 통과시키고,
   * 모델에게 돌려줄 output 문자열을 반환한다.
   */
  /** run 1회 식별자 — 병렬 실행 시 pipeline_stage 이벤트를 뷰에서 run별로 묶는 키 */
  private runSeq = 0

  async run(name: string, rawArguments: string): Promise<string> {
    // (원본 print 생략: "┌─ {name} {raw_arguments[:120]}" 헤더 — 매칭 이벤트 없음)
    const seq = ++this.runSeq

    const blocked = (stageNum: number, stageName: string, message: string): string => {
      bus.emit({
        evt: 'pipeline_stage', stage_num: stageNum, stage_name: stageName,
        verdict: 'FAIL', reason: message, tool: name, seq,
      })
      // (원본 print "└─ 게이트 차단 (7단계 실행 안 됨)" → gate_blocked 이벤트가 대체)
      bus.emit({ evt: 'gate_blocked', stage: `${stageNum} ${stageName}`, message })
      return `<tool_use_error>${message}</tool_use_error>` // CC 실제 표기
    }

    if (!(name in this.records)) {
      return blocked(0, '레지스트리', `등록되지 않은 도구: ${name}`)
    }
    const record = this.records[name]

    // [1] 형식 체크
    const [args, error] = this.stage1SchemaCheck(name, rawArguments)
    if (error !== null || args === null) {
      return blocked(1, '형식체크', `InputValidationError: ${error}`)
    }
    bus.emit({ evt: 'pipeline_stage', stage_num: 1, stage_name: '형식체크', verdict: 'PASS', tool: name, seq })

    // [2] 값 체크 — 파일시스템 현장실사 (읽기만, 수정 안 함)
    if (record.validator) {
      const valError = record.validator(args)
      if (valError) {
        // 에러 채널 규약: 파이프라인 게이트 = <tool_use_error> 태그만, 도구 내부 = "ERROR:" 접두.
        // 게이트 문구를 validator로 재사용할 때 접두를 떼서 이중 마킹을 막는다.
        return blocked(2, '값체크', valError.replace(/^ERROR:\s*/, ''))
      }
    }
    bus.emit({ evt: 'pipeline_stage', stage_num: 2, stage_name: '값체크', verdict: 'PASS', tool: name, seq })

    // [6] 권한
    const [decision, reason] = await this.stage6CheckPermission(name, args)
    if (decision === 'deny') {
      return blocked(6, '권한', `권한 거부 (${reason})`)
    }
    bus.emit({
      evt: 'pipeline_stage', stage_num: 6, stage_name: '권한',
      verdict: 'PASS', reason: `allow — ${reason}`, tool: name, seq,
    })

    // [7] 실행 — 여기서부터는 되돌릴 수 없다
    let raw: unknown
    let durationMs = 0
    try {
      const start = performance.now()
      raw = await record.impl(args)
      durationMs = performance.now() - start
    } catch (e) {
      return blocked(7, '실행', `실행 실패: ${e instanceof Error ? e.message : String(e)}`)
    }
    bus.emit({
      evt: 'pipeline_stage', stage_num: 7, stage_name: '실행',
      verdict: 'PASS', reason: `완료 (${durationMs.toFixed(2)}ms)`, tool: name, seq,
    })

    // [8] 도구별 매핑 — 각 도구가 자기 결과를 tool_result 문자열로 접고, 자기 한도로 스스로 축소
    const output = record.mapResult(raw)
    const note = output.startsWith('Output too large') ? '도구 자체 한도 초과 → 디스크 오프로드' : '그대로 통과'
    bus.emit({
      evt: 'pipeline_stage', stage_num: 8, stage_name: '매핑', verdict: 'PASS',
      reason: `${name} 결과(${typeof raw}) → ${output.length.toLocaleString('en-US')}자 (${note})`,
      tool: name, seq,
    })
    // (원본 print 생략: "└─ OK" — 매칭 이벤트 없음)
    return output
  }
}
