/**
 * src/ui/EventLog.tsx — 확정 로그(<Static>) + 진행 중 툴(동적 영역)
 *
 * §9 결정: 진행 중 툴은 동적 영역, 완료 시 App이 events로 승격(Static은 되돌릴 수 없으므로).
 * §4.2의 불릿 색 전이(무채 dim=실행중 → 초록/빨강)는 스크롤백에 확정 커밋된 줄에서는
 * 불가능하다 — 그래서 실행 중 tool_call은 inflight로 아래 동적 Box에서 매 프레임
 * 리렌더하고, 결과가 확정된 시점에 App이 같은 이벤트를 events 배열로 옮겨 커밋한다.
 *
 * 표시 전용 — events/inflight 배열의 소유·승격 판단은 App(Phase 2) 소관.
 */
import React from 'react' // 클래식 JSX 변환 폴백 대비 (tsconfig 미발견 환경)
import { Box, Static } from 'ink'
import type { Event, LogLevel } from '../log/events.js'
import { renderEvent, ToolCallView, PipelineRow } from './renderers.js'
import type { RenderItem } from './renderers.js'

export function EventLog(props: { events: RenderItem[]; inflight: Event[]; level: LogLevel }) {
  const { events, inflight, level } = props
  return (
    <Box flexDirection="column">
      {/* 확정분 — 스크롤백에 영구 커밋 (§1.1 inline 렌더 원칙) */}
      <Static items={events}>
        {(e, i) => {
          const node =
            e.evt === '_pipeline_group' ? (
              <PipelineRow g={e} level={level} />
            ) : (
              renderEvent(e, level)
            )
          if (node == null) return null
          return (
            <Box key={i} flexDirection="column">
              {node}
            </Box>
          )
        }}
      </Static>
      {/* 진행 중 — 동적 영역, 완료 시 App이 events로 승격 (§9) */}
      <Box flexDirection="column">
        {inflight.map((e, i) =>
          e.evt === 'tool_call' ? (
            <ToolCallView key={e.call_id} e={e} state="running" />
          ) : (
            <Box key={`inflight-${i}`} flexDirection="column">
              {renderEvent(e, level)}
            </Box>
          ),
        )}
      </Box>
    </Box>
  )
}
