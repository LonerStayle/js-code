/**
 * src/ui/InputBar.tsx — 하단 고정 입력창 (§2.1·§7.1)
 *
 * 표시 전용 — 키 입력은 App의 useInput(유일한 stdin 소비자) 소관이고,
 * 여기는 App이 소유한 value/state/queuedCount를 그리기만 한다.
 * Ink 동적 영역에 항상 맨 아래 고정되므로 로그가 입력 중인 글자를 침범하지 않는다 (§7.1).
 */
import React from 'react' // 클래식 JSX 변환 폴백 대비 (tsconfig 미발견 환경)
import { Box, Text } from 'ink'
import type { AppState } from '../log/events.js'
import { theme, FIGURES } from './theme.js'

/** IDLE이 아닐 때의 dim 상태 힌트 — 일반 텍스트가 대기열로 가는 이유를 함께 알린다 (§2.2) */
const STATE_HINT: Record<AppState, string | null> = {
  IDLE: null,
  THINKING: '생각 중 — 입력은 대기열로',
  TOOL_RUNNING: '툴 실행 중 — 입력은 대기열로',
}

export function InputBar(props: { value: string; state: AppState; queuedCount: number }) {
  const hint = STATE_HINT[props.state]
  return (
    <Box>
      <Text>{`${FIGURES.prompt} `}</Text>
      <Text>{props.value}</Text>
      {/* 커서 — inverse 공백 한 칸 */}
      <Text inverse> </Text>
      {hint != null ? <Text dimColor>{`  ${hint}`}</Text> : null}
      {props.queuedCount > 0 ? (
        <Text color={theme.queue}>{`  ${FIGURES.queue} 대기열 ${props.queuedCount}`}</Text>
      ) : null}
    </Box>
  )
}
