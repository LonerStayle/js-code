/**
 * src/ui/StatusLine.tsx — 최하단 dim 한 줄 상태 표시 (§2.2 상태머신의 화면 반영)
 *
 * 표시 전용 — state/turn/hint는 App이 소유한다.
 */
import React from 'react' // 클래식 JSX 변환 폴백 대비 (tsconfig 미발견 환경)
import { Text } from 'ink'
import type { AppState } from '../log/events.js'
import { theme } from './theme.js'

/** 토큰 수 축약 표기 — 7,232 → 7.2k */
function kfmt(n: number): string {
  return n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n)
}

export function StatusLine(props: {
  state: AppState
  turn: number
  cycle?: number
  cacheRead?: number // 마지막 요청의 cached_tokens (누적 프리픽스 크기)
  cacheDelta?: number // 직전 요청 대비 증감 (계단 증가량)
  hint?: string
}) {
  const cyclePart = props.cycle ? ` · 사이클 ${props.cycle}` : ''
  const delta =
    props.cacheDelta && props.cacheDelta > 0
      ? `(+${kfmt(props.cacheDelta)})`
      : props.cacheDelta && props.cacheDelta < 0
        ? '(↓)' // MISS로 프리픽스 낙하
        : ''
  return (
    <Text>
      <Text dimColor>{`turn ${props.turn}${cyclePart} · ${props.state}`}</Text>
      {props.cacheRead !== undefined && props.cacheRead > 0 ? (
        <Text color={theme.cache}>{` · cache ${kfmt(props.cacheRead)}${delta}`}</Text>
      ) : null}
      {props.hint ? <Text dimColor>{` · ${props.hint}`}</Text> : null}
    </Text>
  )
}
