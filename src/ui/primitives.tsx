// ui/primitives.tsx — 표시 전용 프리미티브 (기획서 §4.2 오리지널 시각 문법 + §0 3채널)
//
// 규칙(§4.6): 한 줄 최대 2색, 본문은 무색. 색은 Ink <Text> prop 으로만 —
// 생 ANSI 문자열 금지. NO_COLOR/비-tty 는 chalk(Ink 내부)가 처리한다.

import React from 'react' // 클래식 JSX 변환 폴백 대비 (tsconfig 미발견 환경)
import type { ReactNode } from 'react'
import { Box, Text } from 'ink'
import stringWidth from 'string-width'
import { FIGURES, theme } from './theme.js'

/**
 * ⏺ 머리 불릿 — 실행 상태를 색으로 인코딩.
 * 근거: cc_agent_bible/src/components/ToolUseLoader.tsx:19
 *   color = isUnresolved ? undefined : isError ? 'error' : 'success'
 *   <Text color={color} dimColor={isUnresolved}>  (블링크 애니메이션은 강의용으로 생략)
 * queued: cc_agent_bible/src/components/messages/AssistantToolUseMessage.tsx:186
 *   isQueued ? <Text dimColor={isQueued}>{BLACK_CIRCLE}</Text> : <ToolUseLoader .../>
 */
export function Bullet(props: { state: 'running' | 'ok' | 'error'; queued?: boolean }) {
  if (props.queued) {
    return <Text dimColor>{FIGURES.bullet}</Text>
  }
  const color =
    props.state === 'running' ? undefined : props.state === 'error' ? theme.error : theme.success
  return (
    <Text color={color} dimColor={props.state === 'running'}>
      {FIGURES.bullet}
    </Text>
  )
}

/**
 * "  ⎿  " 자식 줄 — 툴 결과/부속 정보. 정상 dim / 에러 빨강.
 * 근거: cc_agent_bible/src/components/MessageResponse.tsx:22
 *   <Text dimColor>{'  '}⎿ &nbsp;</Text> + 내용 Box(flexShrink=1, flexGrow=1)
 * (NoSelect·Ratchet 은 CC 포크 전용이라 미재현 — §1.3 비목표)
 */
export function ChildLine(props: { error?: boolean; children: ReactNode }) {
  const color = props.error ? theme.error : undefined
  const dim = !props.error
  return (
    <Box flexDirection="row">
      <Box flexShrink={0}>
        <Text color={color} dimColor={dim}>
          {'  ' + FIGURES.child + '  '}
        </Text>
      </Box>
      <Box flexShrink={1} flexGrow={1}>
        <Text color={color} dimColor={dim}>
          {props.children}
        </Text>
      </Box>
    </Box>
  )
}

/**
 * 채널 B(모델 전용) — dim + ⟦sr⟧ 접두 (§0, §4.2).
 * system-reminder 주입·유령 메시지 재생성 등 "모델만 보는 것"을 사람에게 dim 으로 노출.
 * 들여쓰기는 포함하지 않는다 — 배치는 호출측(예: <Box paddingLeft={2}>) 책임.
 */
export function SrLine(props: { children: ReactNode }) {
  return (
    <Text>
      <Text color={theme.sr}>{FIGURES.sr + ' '}</Text>
      <Text dimColor>{props.children}</Text>
    </Text>
  )
}

/**
 * 채널 C(API 경계 계측) — dim + [tag] 접두 (§0, §4.5).
 * warn=true 면 노랑 ⚠ 를 접두 뒤에 붙인다 (캐시 MISS 용, §4.6 "MISS는 눈에 띄게").
 * 본문은 dim 유지 — 한 줄 2색(dim+yellow) 상한 준수.
 */
export function MetaLine(props: {
  tag: 'cache' | 'preprocess' | 'batch'
  warn?: boolean
  children: ReactNode
}) {
  return (
    <Text>
      <Text color={theme.meta}>{'[' + props.tag + '] '}</Text>
      {props.warn ? <Text color={theme.warn}>{'⚠ '}</Text> : null}
      <Text dimColor>{props.children}</Text>
    </Text>
  )
}

/**
 * 사용자 대기 큐 — 마젠타 ⏎ 접두 (§3.1, §4.6).
 * 글리프만 마젠타, 본문은 무색 (§4.6 "본문은 색 X").
 */
export function QueueLine(props: { children: ReactNode }) {
  return (
    <Text>
      <Text color={theme.queue}>{FIGURES.queue + ' '}</Text>
      <Text>{props.children}</Text>
    </Text>
  )
}

/** TurnRule 시작 구분선의 전체 폭 (§4.7 예시 폭 60칸) */
const RULE_WIDTH = 60

/**
 * 턴 구분선 (§4.7).
 *   시작:  ─ turn 4 ───────────────…(총 60칸)
 *   종료:  ─ turn 4 end  {stats} ─
 * stats 예: "4.1s · in 24,102 · out 214 · cache_read 22,800"
 */
export function TurnRule(props: { n: number; end?: boolean; stats?: string }) {
  if (props.end) {
    const line = `─ turn ${props.n} end` + (props.stats ? `  ${props.stats}` : '') + ' ─'
    return <Text dimColor>{line}</Text>
  }
  const head = `─ turn ${props.n} `
  const fill = '─'.repeat(Math.max(1, RULE_WIDTH - stringWidth(head)))
  return <Text dimColor>{head + fill}</Text>
}

/** ArgBranch 의 name 칼럼 폭 — §4.7 예시("old_string" + 2칸)에서 역산한 12칸 */
const ARG_NAME_COL = 12

/**
 * 툴 인자 세로 나열 가지 (§4.7 "인자는 │ 가지로 세로 나열").
 *   │ path        src/auth/session.py
 *   │ old_string  "exp = now + timedelta(hours=1)"   (1줄)
 * name 은 string-width 로 12칸 패딩(CJK 폭 안전, §7.2) — 최소 2칸 간격 보장.
 * 긴 값 절단은 호출측 책임 — meta 로 원래 크기를 표기한다 ("184줄" 등).
 */
export function ArgBranch(props: { name: string; value: string; meta?: string }) {
  const gap = ' '.repeat(Math.max(2, ARG_NAME_COL - stringWidth(props.name)))
  return (
    <Text>
      <Text dimColor>{'  │ ' + props.name}</Text>
      {gap}
      <Text>{props.value}</Text>
      {props.meta ? <Text dimColor>{'  (' + props.meta + ')'}</Text> : null}
    </Text>
  )
}
