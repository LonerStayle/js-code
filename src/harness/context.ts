/**
 * src/harness/context.ts — 컨텍스트 전처리 ① applyToolResultBudget (cc_harness/context.py 1:1 포팅).
 * 직전 사이클 도구결과 묶음 오프로드.
 *
 * CC 흐름 3계층: 대화 턴 ⊃ ReAct 사이클 ⊃ 10단계 파이프라인.
 * 전처리는 사이클마다 맨 위(모델 호출 직전) 딱 1번, '직전 사이클이 뱉은 도구결과 묶음'을 정리한다.
 *
 * 전처리 5단계 중 ①만 이식 (②snipCompact ③microcompact ④contextCollapse ⑤autocompact 자리는 비움):
 *   mode="budget"      — CC 충실: 묶음 총합 > 200,000자일 때만 큰 결과부터 오프로드
 *   mode="edit_forced" — 데모 변형: edit_file 결과를 무조건 오프로드 (200KB를 못 넘기는 데모용)
 *
 * 캐시 안전의 핵심: 대상은 오직 '직전 사이클 묶음'(아직 모델에 한 번도 안 보낸 fresh 출력)뿐 —
 * 안정 프리픽스(시스템 프롬프트 + tools + 그 이전 사이클들)는 절대 건드리지 않는다.
 *
 * smoosh 상호작용 규칙(통합에서만 드러나는 문제): 인루프 리마인더가 tool_result 꼬리에 합체한
 * <system-reminder>는 오프로드 시 분리 보존 후 교체 메시지 뒤에 재부착한다 — 안 그러면 사라진다.
 *
 * 관측(포팅 추가): 원본 trace print는 bus.emit으로 대체 — 예산 발동 시
 * preprocess_budget{moved_to_disk, freed_chars} (기획서 §4.5 ⑨).
 */

import { bus } from '../bus.js'
import { BUDGET_CHARS, PREVIEW_BYTES } from './config.js'
import type { World } from './state.js'

export const SR_TAIL_MARK = '\n\n<system-reminder>'

/** 전처리 모드 — "budget"(CC 충실) | "edit_forced"(데모 변형) */
export type PreprocessMode = 'budget' | 'edit_forced'

/** 직전 사이클 묶음 항목 — function_call_output 딕트의 구조적 타입 (in-place 치환 대상) */
export interface FreshOutputItem {
  call_id: string
  output: string
  [key: string]: unknown
}

/** edit_file 문서화 메타 (키는 도구 스키마의 snake_case 그대로) */
interface EditMeta {
  file_path?: string
  old_string?: string
  new_string?: string
  round: number
}


/** smoosh로 합체된 <system-reminder> 꼬리를 분리 (본문, 꼬리) — 꼬리 없으면 ("", ...). */
function splitSrTail(output: string): [string, string] {
  const idx = output.indexOf(SR_TAIL_MARK)
  if (idx === -1) {
    return [output, '']
  }
  return [output.slice(0, idx), output.slice(idx)]
}


function preview(doc: string): string {
  const head = doc.slice(0, PREVIEW_BYTES)
  return head + (doc.length > PREVIEW_BYTES ? '\n...(잘림 — 전문은 포인터로)' : '')
}


/**
 * 컨텍스트에 잔류할 교체 메시지 — 원본 CC buildLargeToolResultMessage 축소판.
 * (CC 원문 형식: "Full output saved to: …" / "Preview (first 2KB):")
 */
export function persistedMessage(pointer: string, doc: string, kind = 'Edit'): string {
  return (
    '<persisted-output>\n' +
    `${kind} 결과를 문서로 이관했습니다(컨텍스트 예산 보호). 전문 저장: ${pointer}\n\n` +
    `Preview (first ${PREVIEW_BYTES}B):\n${preview(doc)}\n` +
    '</persisted-output>'
  )
}


/**
 * 전처리 ① — 문서화 저장소(docStore)는 디스크 오프로드 흉내 (mem:// 포인터).
 * 실제 CC는 ~/.claude/projects/<proj>/<session>/tool-results/<id>.txt 에 전문을 쓴다.
 */
export class ContextBudget {
  world: World
  mode: PreprocessMode                            // "budget" | "edit_forced"
  docStore = new Map<string, string>()            // 포인터 -> 전문
  callToolName = new Map<string, string>()        // call_id -> 도구 이름
  editMeta = new Map<string, EditMeta>()          // call_id -> {file_path, old_string, new_string, round}
  processed = new Set<string>()                   // 이미 오프로드한 call_id (멱등 — 원본 flag:'wx' 대응)
  lastOffloaded = 0

  constructor(world: World, mode: PreprocessMode = 'budget') {
    this.world = world
    this.mode = mode
  }

  /** 도구 실행 직후 세션이 호출 — edit 판별·문서화 메타 기록. */
  noteCall(callId: string, name: string, args: unknown, roundNo: number): void {
    this.callToolName.set(callId, name)
    if (name === 'Edit' && typeof args === 'object' && args !== null && !Array.isArray(args)) {
      const a = args as Record<string, unknown>
      this.editMeta.set(callId, {
        file_path: a['file_path'] as string | undefined,
        old_string: a['old_string'] as string | undefined,
        new_string: a['new_string'] as string | undefined,
        round: roundNo,
      })
    }
  }

  /** 결과를 '문서화' — 실제 CC라면 tool-results/<id>.txt 로 갈 전문. */
  buildDocument(callId: string, rawOutput: string): string {
    const meta = this.editMeta.get(callId)
    if (meta) {
      const fp = meta.file_path
      const snapshot = fp !== undefined && this.world.fs.has(fp)
        ? this.world.fs.get(fp)!.content : '(파일 없음)'
      return (
        `[EDIT 문서화 · call_id=${callId} · 사이클 ${meta.round}]\n` +
        `파일: ${fp}\n` +
        '교체(before→after):\n' +
        `- old: ${JSON.stringify(meta.old_string)}\n` +  // 파이썬 {…!r} 대응 — 인용부호만 "…"로 다름
        `+ new: ${JSON.stringify(meta.new_string)}\n` +
        `도구 결과 원문: ${rawOutput}\n` +
        `── 편집 후 파일 전문 스냅샷 ──\n${snapshot}`
      )
    }
    const name = this.callToolName.get(callId) ?? '?'
    return `[TOOL 결과 문서화 · call_id=${callId} · 도구 ${name}]\n${rawOutput}`
  }

  private selectTargets(fresh: FreshOutputItem[], total: number): FreshOutputItem[] {
    const pending = fresh.filter(it => !this.processed.has(it.call_id))
    if (this.mode === 'edit_forced') {
      return pending.filter(it => this.callToolName.get(it.call_id) === 'Edit')
    }
    // budget 모드 (CC 충실): 총합이 임계 이하면 아무것도 안 한다.
    if (total <= BUDGET_CHARS) {
      return []
    }
    // 큰 결과부터 오프로드해 묶음을 임계 아래로 내린다
    const targets: FreshOutputItem[] = []
    for (const it of [...pending].sort((a, b) => b.output.length - a.output.length)) {
      if (total <= BUDGET_CHARS) {
        break
      }
      targets.push(it)
      total -= it.output.length
    }
    return targets
  }

  /**
   * 사이클 맨 위, 모델 호출 직전 — 직전 사이클 묶음(fresh)만 in-place 치환한다.
   * (trace 인자는 원본 시그니처 보존용 — 박스 트레이스 print는 bus 이벤트로 대체됨)
   */
  apply(fresh: FreshOutputItem[], trace = true): number {
    void trace
    this.lastOffloaded = 0
    const total = fresh.reduce((sum, it) => sum + it.output.length, 0)
    const targets = this.selectTargets(fresh, total)
    if (fresh.length > 0) {
      // 검사 자체를 관측 — 임계 미달로 발동 안 해도 "전처리 구간이 매 사이클 도는 것"이 보이게
      bus.emit({
        evt: 'preprocess_checked',
        chars: total, budget: BUDGET_CHARS, count: fresh.length, fired: targets.length > 0,
      })
    }
    // (원본 print 생략 — "┌─ 전처리 ① applyToolResultBudget · 직전 묶음 N건 총 …자 ≥/＜ 임계" 박스,
    //  "직전 사이클 없음 → no-op" / "오프로드 대상 없음 → no-op" / edit_forced 임계 미달 안내)
    if (targets.length === 0) {
      return 0
    }
    let freedChars = 0
    for (const it of targets) {
      const cid = it.call_id
      const [base, srTail] = splitSrTail(it.output)  // smoosh SR 꼬리 분리 보존
      const isEdit = this.editMeta.has(cid)
      const doc = this.buildDocument(cid, base)
      const pointer = isEdit ? `mem://edit-docs/${cid}.txt`
                             : `mem://tool-results/${cid}.txt`
      this.docStore.set(pointer, doc)                // 문서화 = 변수 저장
      let replaced = persistedMessage(pointer, doc, isEdit ? 'Edit' : '도구')
      if (srTail) {
        replaced += srTail                           // 리마인더 SR 재부착 (보존 규칙)
      }
      // (원본 print 생략 — "🗂 {라벨} 전문 …자 → 미리보기 …자 · {포인터} (SR 꼬리 보존)")
      freedChars += it.output.length - replaced.length
      it.output = replaced                           // input_list 안의 객체를 제자리 치환
      this.processed.add(cid)
    }
    this.lastOffloaded = targets.length
    // 원본 print: "└─ 결과 N건 오프로드 완료" — 예산 발동 이벤트로 대체 (기획서 §4.5)
    bus.emit({ evt: 'preprocess_budget', moved_to_disk: targets.length, freed_chars: freedChars })
    return targets.length
  }

  /** 포인터로 전문 복구 — READ WINDOW가 열려 있는 동안만 가능 (닫히면 경로째 소실). */
  recall(pointer: string): string {
    return this.docStore.get(pointer) ?? `ERROR: ${pointer} 문서를 찾을 수 없습니다.`
  }
}
