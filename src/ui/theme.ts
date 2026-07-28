// ui/theme.ts — 의미 토큰 → 실제 색 매핑의 단일 정의처 (기획서 §4.6)
//
// 오리지널 CC는 색을 "error"/"success" 같은 의미 토큰으로 넘기고 테마 레이어가
// 실제 색으로 푼다 (cc_agent_bible/src/ink.ts → design-system/ThemedText.tsx).
// 미니 CC도 같은 방식 — 컴포넌트는 theme.success 만 알고, ANSI 값은 여기서만 결정된다.
// 생 ANSI 이스케이프 문자열 금지 — Ink <Text color=...> prop 으로만 전달한다.

export type SemanticColor = 'success' | 'error' | 'warn' | 'tool' | 'queue' | 'sr' | 'meta' | 'cache'

/**
 * 의미 토큰 → Ink <Text color=...> 값 (§4.6 팔레트).
 * ANSI 대응: green=32 / red=31 / yellow=33 / cyan=36 / magenta=35 / blue=34.
 * NO_COLOR·비-tty 비활성은 chalk(Ink 내부)가 처리하므로 여기서 분기하지 않는다.
 */
export const theme: Record<SemanticColor, string> = {
  success: 'green', // 어시스턴트 발화 ⏺ / 툴 성공
  error: 'red', // 툴 실패 / 에러 자식줄
  warn: 'yellow', // 캐시 MISS ⚠ 등 경고
  tool: 'cyan', // 툴콜 ⏺ + bold 툴명
  queue: 'magenta', // 사용자 대기 큐 ⏎
  sr: 'blue', // 채널 B 접두 ⟦sr⟧ — dim 본문보다 반 단계 눈에 띄게 (사용자 피드백 반영)
  meta: 'blueBright', // 채널 C 접두 [cache]/[preprocess]/[batch] — 〃
  cache: 'cyanBright', // 캐시 누적 수치 (read=N·상태줄) — 계단식 증가가 눈에 띄게
}

// 도형 상수 (기획서 §4.2)
// 근거: cc_agent_bible/src/constants/figures.ts:4
//   BLACK_CIRCLE = env.platform === 'darwin' ? '⏺' : '●'
// 단 플랫폼 분기 자체는 비목표(§1.3) — 미니 CC는 '⏺' 고정 + --no-emoji 수동 스위치만.
const EMOJI_FIGURES = {
  bullet: '⏺', // 발화·툴콜 머리 (figures.ts:4 BLACK_CIRCLE)
  child: '⎿', // 툴 결과/자식 줄 (MessageResponse.tsx:22)
  sr: '⟦sr⟧', // 채널 B — 모델 전용 system-reminder 접두 (§4.2)
  queue: '⏎', // 사용자 대기 큐 접두 (§4.6)
  prompt: '❯', // 입력 프롬프트 (§3.1)
} as const

// --no-emoji 대체 문자 (§4.6: ⏺→*, ⎿→>)
const ASCII_FIGURES = {
  bullet: '*',
  child: '>',
  sr: '[sr]',
  queue: '^',
  prompt: '>',
} as const

/**
 * 현재 활성 도형 세트. import 한 쪽에서 항상 최신 값을 보도록
 * 객체 정체성은 유지하고 setNoEmoji 가 필드만 교체한다.
 */
export const FIGURES: {
  bullet: string
  child: string
  sr: string
  queue: string
  prompt: string
} = { ...EMOJI_FIGURES }

/** --no-emoji 스위치 (§4.6). on=true 면 ASCII 대체, false 면 원 도형 복원. */
export function setNoEmoji(on: boolean): void {
  Object.assign(FIGURES, on ? ASCII_FIGURES : EMOJI_FIGURES)
}
