/**
 * src/harness/metrics.ts — KV 캐시 계측 (cc_harness/metrics.py 1:1 포팅).
 * usage 기록·표 출력·프리픽스 안정성 검증 (전 메커니즘 공용 자산).
 *
 * OpenAI 프롬프트 캐싱 규칙: 요청 앞부분이 이전 요청과 완전히 같아야 재사용.
 * 1024토큰 이상부터, 128토큰 단위. 적중은 best-effort — 미스의 '개수'가 아니라
 * '위치와 성격'(장착 직후 결정적 미스 vs 무작위 서버 노이즈)을 본다.
 *
 * 관측(포팅 추가): 원본 print는 bus.emit으로 대체 — usage 기록 시
 * request_usage{req_no, input_tokens, cached_tokens, cache_status, miss_reason} +
 * tools_array_len{len} (기획서 §4.4 ⑥ · §4.5). HIT/MISS 판정은 파이썬 원본 그대로
 * (cached > 0). 표/검증 출력은 print 금지 규약에 따라 문자열 반환으로 대체.
 */

import { bus } from '../bus.js'

/** miss_reason 귀속값 — events.ts request_usage.miss_reason enum과 동일 */
export type MissReason = 'cold' | 'write_lag' | 'server_noise' | 'prefix_broken'

/** usage 행 — 파이썬 원본 rows 딕트의 키 그대로 */
export interface UsageRow {
  req: number
  turn: number
  cycle: number
  input: number
  cached: number
  output: number
  search: string
  sec: number
}

/** Responses API 응답의 usage 부분 구조적 타입 (openai npm 응답이 그대로 만족) */
export interface UsageResponseLike {
  usage: {
    input_tokens: number
    output_tokens: number
    input_tokens_details?: { cached_tokens?: number | null } | null
  }
}


/** 깊은 키 정렬 — 파이썬 json.dumps(sort_keys=True) 대응 */
function sortKeysDeep(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sortKeysDeep)
  }
  if (value !== null && typeof value === 'object') {
    const obj = value as Record<string, unknown>
    return Object.fromEntries(Object.keys(obj).sort().map(k => [k, sortKeysDeep(obj[k])]))
  }
  return value
}


/**
 * input_list 항목을 결정론적 JSON 문자열로 — 프리픽스 비교용.
 * (파이썬 원본은 SDK 객체를 model_dump()로 풀었다 — openai npm 응답 항목은 이미 plain object)
 */
export function normItem(item: unknown): string {
  return JSON.stringify(sortKeysDeep(item))
}


export class UsageLog {
  rows: UsageRow[] = []
  snapshots: string[][] = []                 // 각 요청이 실제 보낸 input_list 직렬화 (프리픽스 검증용)
  offloadByReq = new Map<number, number>()   // 요청 번호 -> 그 직전 전처리 오프로드 건수

  snapshot(inputList: unknown[], offloaded = 0): void {
    this.snapshots.push(inputList.map(it => normItem(it)))
    if (offloaded) {
      this.offloadByReq.set(this.snapshots.length, offloaded)
    }
  }

  /**
   * usage 기록 — 원본 print 자리에서 request_usage(+ tools_array_len)를 emit한다.
   * @param toolsLen 이 요청에 실린 tools 배열 길이 (포팅 추가 인자 — tools_array_len 이벤트용, 세션이 전달)
   */
  record(response: UsageResponseLike, elapsed = 0.0, turn = 0, toolsLen?: number): UsageRow {
    const usage = response.usage
    const cached = usage.input_tokens_details?.cached_tokens || 0   // 파이썬 `or 0` 대응
    const cycle = this.rows.filter(r => r.turn === turn).length + 1 // 턴 내 몇 번째 사이클인지
    const row: UsageRow = {
      req: this.rows.length + 1, turn, cycle,
      input: usage.input_tokens, cached,
      output: usage.output_tokens, search: '-', sec: Math.round(elapsed * 10) / 10,
    }
    this.rows.push(row)
    // 원본 print: "[요청 N · 사이클 C] input=… cached=… ✅ HIT/❌ MISS (…초)"
    // HIT/MISS 판정은 파이썬 원본 그대로: cached > 0 → HIT, 아니면 MISS
    const cacheStatus: 'HIT' | 'MISS' = cached > 0 ? 'HIT' : 'MISS'
    bus.emit({
      evt: 'request_usage', req_no: row.req,
      input_tokens: row.input, cached_tokens: cached,
      cache_status: cacheStatus,
      miss_reason: cacheStatus === 'HIT' ? null : this.attributeMiss(row.req),
    })
    if (toolsLen !== undefined) {
      bus.emit({ evt: 'tools_array_len', len: toolsLen })
    }
    return row
  }

  /**
   * MISS 사유 귀속 — 파이썬 원본에는 이 로직이 없다(판정은 HIT/MISS까지, metrics.py:36).
   * 이벤트 계약(기획서 §4.4 ⑥)이 요구하는 miss_reason은 결정 가능한 것만 귀속한다:
   *   요청 1                                  → 'cold'
   *   스냅샷 프리픽스 깨짐(printPrefixCheck와 같은 비교) → 'prefix_broken'
   *   그 외                                   → 'server_noise' (추정 — §9 미결.
   *   'write_lag'는 클라이언트에서 결정론적 판정이 불가해 자동 귀속하지 않는다)
   */
  private attributeMiss(reqNo: number): MissReason {
    if (reqNo === 1) {
      return 'cold'
    }
    if (this.snapshots.length === reqNo && this.snapshots.length >= 2) {
      const prev = this.snapshots[this.snapshots.length - 2]
      const cur = this.snapshots[this.snapshots.length - 1]
      const ok = prev.every((s, i) => cur[i] === s)
      if (!ok) {
        return 'prefix_broken'
      }
    }
    return 'server_noise'
  }

  noteEvents(events: string[]): void {
    // 이번 요청에서 검색·실행된 도구를 해당 행의 search_result로 기록
    if (this.rows.length && events.length) {
      this.rows[this.rows.length - 1].search = events.join(' · ')
    }
  }

  /** usage 표 — 원본 print_log의 출력 텍스트를 그대로 조립해 반환한다 (표시는 호출측 몫). */
  printLog(title: string): string {
    const lines: string[] = []
    lines.push(`═══ ${title} ═══`)
    lines.push(`${'요청'.padStart(3)} ${'턴'.padStart(3)} ${'사이클'.padStart(3)} ` +
      `${'input'.padStart(7)} ${'cached'.padStart(7)} ${'적중률'.padStart(5)} ${'초'.padStart(6)}  search_result`)
    for (const r of this.rows) {
      const rate = r.input ? `${(r.cached / r.input * 100).toFixed(0)}%` : '-'
      let sr = r.search ?? '-'
      if (sr.length > 52) {
        sr = sr.slice(0, 52) + '…'
      }
      lines.push(`${String(r.req).padStart(4)} ${String(r.turn).padStart(3)} ${String(r.cycle).padStart(5)} ` +
        `${String(r.input).padStart(7)} ${String(r.cached).padStart(7)} ${rate.padStart(6)} ${String(r.sec).padStart(6)}  ${sr}`)
    }
    const totalInput = this.rows.reduce((s, r) => s + r.input, 0)
    const totalCached = this.rows.reduce((s, r) => s + r.cached, 0)
    const misses = this.rows.filter(r => r.cached === 0).length
    if (totalInput) {
      lines.push(`합계: 요청 ${this.rows.length}회 | 입력 ${totalInput.toLocaleString('en-US')} 토큰 | ` +
        `캐시에서 재사용 ${totalCached.toLocaleString('en-US')} 토큰 (${(totalCached / totalInput * 100).toFixed(0)}%) | ` +
        `미스 ${misses}회`)
    }
    return lines.join('\n')
  }

  /**
   * 프리픽스 안정성 (결정론적) — req N 전체가 req N+1의 접두어로 불변인지.
   * 원본은 print + all_ok 반환 — print 금지 규약에 따라 {allOk, report}로 반환한다.
   */
  printPrefixCheck(): { allOk: boolean; report: string } {
    const snaps = this.snapshots
    const lines: string[] = []
    lines.push('프리픽스 안정성 검증 (req N 전체가 req N+1의 접두어로 불변인가):')
    let allOk = true
    for (let i = 0; i < snaps.length - 1; i++) {
      const prev = snaps[i]
      const cur = snaps[i + 1]
      const ok = prev.every((s, j) => cur[j] === s)  // 직전 요청 전체가 현재 요청 접두어와 정확 일치
      allOk = allOk && ok
      let tag = ''
      const off = this.offloadByReq.get(i + 2)
      if (off) {
        tag = `   ← 이 사이클 맨 위에서 ${off}건 in-place 오프로드 ` +
          '(그런데도 불변인 게 핵심)'
      }
      lines.push(`  요청 ${i + 1}→${i + 2}: 직전 ${String(prev.length).padStart(2)}개 항목 ` +
        `${ok ? '불변 ✓' : '깨짐 ✗'}${tag}`)
    }
    lines.push('\n결론: ' + (allOk
      ? '클라이언트 전송 항목 기준 안정 프리픽스 불변 — 우리가 깰 수 있는 캐시는 안 깨짐 ✓\n' +
        "(주의: 이 검증은 클라이언트가 보낸 항목까지다. 턴 경계에서 input 토큰이 직전보다 '줄어드는'\n" +
        ' 행이 있다면 서버가 이전 턴 reasoning 항목을 드랍한 것 — 그 지점 MISS에는 구조적 성분이\n' +
        ' 섞일 수 있어 무작위 노이즈로 단정할 수 없다. 턴 내부 MISS만 노이즈로 귀속 가능.)'
      : '프리픽스가 깨진 지점 존재 ✗'))
    return { allOk, report: lines.join('\n') }
  }
}
