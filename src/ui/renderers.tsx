/**
 * src/ui/renderers.tsx — Event → 화면 노드 변환 (기획서 §4.4 카탈로그 · §4.7 목표 룩)
 *
 * 표시 전용 — 상태·키 입력을 소유하지 않는다. 43종 이벤트 전부를 `switch (e.evt)`로
 * 분기하고, default의 `never` 대입으로 완전성을 컴파일 타임에 강제한다 (§4.8).
 * 색은 theme 의미 토큰과 primitives 경유로만 쓴다 — 생 ANSI·색 하드코딩 금지 (§4.2·§4.6).
 * dim/bold는 색이 아니라 스타일 수식이므로 <Text dimColor>·<Text bold>는 직접 쓴다.
 */
import React from 'react' // 클래식 JSX 변환 폴백 대비 (tsconfig 미발견 환경)
import type { ReactNode } from 'react'
import { Box, Text } from 'ink'
import type { Event, LogLevel } from '../log/events.js'
import { visibleAt } from '../log/events.js'
import { theme, FIGURES } from './theme.js'
import {
  Bullet,
  ChildLine,
  SrLine,
  MetaLine,
  QueueLine,
  TurnRule,
  ArgBranch,
} from './primitives.js'

// ── 헬퍼 ────────────────────────────────────────────────────────────

/** 천 단위 콤마 (§4.7: `in 24,102`) */
function fmtNum(n: number): string {
  return n.toLocaleString('en-US')
}

/** 긴 값은 잘라내되 원래 크기를 표시 (§4.7: `(184줄)`) */
function summarize(s: string, max = 100): { text: string; meta?: string } {
  const lines = s.split('\n')
  if (lines.length > 1) {
    const first = lines[0] ?? ''
    const cut = first.length > max
    return { text: cut ? `${first.slice(0, max)}…` : first, meta: `(${fmtNum(lines.length)}줄)` }
  }
  if (s.length > max) return { text: `${s.slice(0, max)}…`, meta: `(${fmtNum(s.length)}자)` }
  return { text: s }
}

/**
 * 도구 인자 한 값의 표시 형태 (§4.7 룩):
 *   path        src/auth/session.py                          ← 공백 없는 토큰은 그대로
 *   old_string  "exp = now + timedelta(hours=1)"   (1줄)     ← 내용물(공백 포함)은 따옴표 + 줄수
 */
function formatArgValue(v: unknown): { value: string; meta?: string } {
  if (typeof v === 'string') {
    const lines = v.split('\n')
    const first = lines[0] ?? ''
    if (lines.length > 1 || /\s/.test(v) || v.length === 0) {
      const cut = first.length > 80
      const shown = JSON.stringify(cut ? `${first.slice(0, 80)}…` : first)
      const meta =
        lines.length > 1 ? `(${fmtNum(lines.length)}줄)` : cut ? `(${fmtNum(v.length)}자)` : '(1줄)'
      return { value: shown, meta }
    }
    if (v.length > 80) return { value: `${v.slice(0, 80)}…`, meta: `(${fmtNum(v.length)}자)` }
    return { value: v }
  }
  const j = JSON.stringify(v) ?? String(v)
  if (j.length > 80) return { value: `${j.slice(0, 80)}…`, meta: `(${fmtNum(j.length)}자)` }
  return { value: j }
}

/** arguments(JSON 문자열) → [키, 값] 목록. 파싱 실패 시 원문을 단일 가지로 */
function parseArgs(raw: string): Array<[string, unknown]> {
  const trimmed = raw.trim()
  if (trimmed === '' || trimmed === '{}') return []
  try {
    const parsed: unknown = JSON.parse(raw)
    if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return Object.entries(parsed as Record<string, unknown>)
    }
    return [['args', parsed]]
  } catch {
    return [['raw', raw]]
  }
}

type ToolCallEvent = Extract<Event, { evt: 'tool_call' }>
type PipelineStageEvent = Extract<Event, { evt: 'pipeline_stage' }>

/**
 * 파이프라인 run 1회의 단계 묶음 — App이 pipeline_stage를 seq로 모아 확정 시점에 만든다.
 * (Static은 커밋 후 못 바꾸므로, 단계가 다 모인 뒤에야 한 줄로 커밋하는 설계)
 */
export interface PipelineGroup {
  evt: '_pipeline_group'
  seq: number
  tool: string
  stages: PipelineStageEvent[]
}

/** 확정 로그 배열의 항목 — 실제 이벤트 또는 뷰 전용 합성 그룹 */
export type RenderItem = Event | PipelineGroup

/** 채널 태그 접두 — [dispatch]/[mcp]/[fs]/[loop]/[parallel] 등 ad-hoc dim 줄의 태그 통일 색 */
function Tag(props: { t: string }) {
  return <Text color={theme.meta}>{`[${props.t}] `}</Text>
}

/** [pipeline] 가로 한 줄 — `edit_file  형식✓ 값✓ 권한✓ 실행✓ 매핑✓  완료 (0.05ms)` */
export function PipelineRow(props: { g: PipelineGroup; level: LogLevel }) {
  if (!visibleAt('pipeline_stage', props.level)) return null
  const fail = props.g.stages.find((s) => s.verdict === 'FAIL')
  const t7 = props.g.stages.find((s) => s.stage_num === 7 && s.verdict === 'PASS')
  return (
    <Text>
      {'  '}
      <Tag t="pipeline" />
      <Text bold color={theme.tool}>{props.g.tool}</Text>
      {props.g.stages.map((s) => (
        <Text key={s.stage_num}>
          <Text dimColor>{`  ${s.stage_name}`}</Text>
          {s.verdict === 'PASS' ? (
            <Text color={theme.success}>✓</Text>
          ) : (
            <Text color={theme.error}>✗</Text>
          )}
        </Text>
      ))}
      {fail?.reason ? <Text color={theme.error}>{`  — ${fail.reason}`}</Text> : null}
      {!fail && t7?.reason ? <Text dimColor>{`  ${t7.reason}`}</Text> : null}
    </Text>
  )
}

/**
 * 툴콜 블록 — Bullet + bold 툴명 + 인자 세로 가지 (§4.7).
 * EventLog가 진행 중(inflight) 렌더에 state="running"으로 재사용한다 (§9 승격 설계).
 */
export function ToolCallView(props: { e: ToolCallEvent; state: 'running' | 'ok' | 'error' }) {
  const args = parseArgs(props.e.arguments)
  return (
    <Box flexDirection="column">
      <Box>
        <Bullet state={props.state} />
        <Text bold color={theme.tool}>{` ${props.e.name}`}</Text>
      </Box>
      {args.map(([k, v]) => {
        const f = formatArgValue(v)
        return <ArgBranch key={k} name={k} value={f.value} meta={f.meta} />
      })}
    </Box>
  )
}

// ── 메인 렌더러 ─────────────────────────────────────────────────────

export function renderEvent(e: Event, level: LogLevel): ReactNode | null {
  if (!visibleAt(e.evt, level)) return null

  switch (e.evt) {
    // ═ 루프 기본 (채널 A) ═
    case 'user_input':
      return (
        <Text>
          <Text color={theme.success}>{`${FIGURES.prompt} `}</Text>
          <Text>{e.text}</Text>
        </Text>
      )

    case 'assistant_text':
      return (
        <Box>
          <Bullet state="ok" />
          <Text>{` ${e.text}`}</Text>
        </Box>
      )

    case 'turn_start':
      return (
        <Box flexDirection="column">
          <TurnRule n={e.n} />
          {e.source === 'queued' ? (
            <Text dimColor>{`${FIGURES.prompt} (대기열에서)`}</Text>
          ) : null}
        </Box>
      )

    case 'turn_end':
      return (
        <TurnRule
          n={e.n}
          end
          stats={`${e.duration_s.toFixed(1)}s · in ${fmtNum(e.input_tokens)} · out ${fmtNum(e.output_tokens)} · cache_read ${fmtNum(e.cache_read)}`}
        />
      )

    // ═ P1 미드턴 큐 (§3 — 접수 피드백은 quiet에서도 표시) ═
    case 'queue_added': {
      const s = summarize(e.text, 60)
      return <QueueLine>{`대기열 ${e.index}: "${s.text}"${s.meta ? `  ${s.meta}` : ''}`}</QueueLine>
    }
    case 'queue_empty_enter':
      return <QueueLine>(빈 입력)</QueueLine>
    case 'queue_dropped':
      return <QueueLine>{`대기열 상한 초과 — 오래된 ${e.dropped_count}건 폐기`}</QueueLine>
    case 'queue_wait_parallel':
      return (
        <QueueLine>{`대기 중 — 병렬 ${e.total}건 중 ${e.done}건 완료, 전부 끝나면 주입`}</QueueLine>
      )
    case 'queue_inject':
      return <SrLine>{`대기 메시지 ${e.count}건 주입 (${e.wrap}로 래핑, 화면에도 표시)`}</SrLine>
    case 'queue_autoturn':
      return <QueueLine>대기열 잔여분으로 자동 턴 시작</QueueLine>

    // ═ ① system-reminder 주입 (채널 B) ═
    case 'sr_injected':
      return (
        <SrLine>{`sr_injected: ${e.label} (${e.where}, ${e.delivery}${e.isMeta ? '' : ', visible'})`}</SrLine>
      )
    case 'ghost_message_rebuilt':
      return <SrLine>{`ghost rebuilt: ${e.parts.join('·')}`}</SrLine>
    case 'spoofing_neutralized':
      return <SrLine>{`spoofing neutralized: 가짜 <system-reminder> ${e.count}건 중화`}</SrLine>
    case 'memory_recalled':
      return <SrLine>{`memory recalled: ${e.name} (${e.age_days}일 경과)`}</SrLine>

    // ═ ② 툴 실행 파이프라인 (채널 A, 게이트는 B) ═
    case 'pipeline_stage':
      // 확정 로그에서는 App이 seq로 묶어 PipelineRow(가로 한 줄)로 렌더 — 이 case는
      // 그룹핑을 안 거친 경로(폴백)용 축약 한 줄
      return e.verdict === 'PASS' ? (
        <Text dimColor>{`  [pipeline] ${e.tool} ${e.stage_name}✓`}</Text>
      ) : (
        <ChildLine error>{`✗ [pipeline] ${e.tool} ${e.stage_name} FAIL${e.reason ? ` — ${e.reason}` : ''}`}</ChildLine>
      )
    case 'gate_blocked': {
      const s = summarize(e.message)
      return (
        <ChildLine error>{`✗ ${e.stage} 차단 → 복구 프롬프트: ${s.text}${s.meta ? `  ${s.meta}` : ''}`}</ChildLine>
      )
    }
    case 'result_truncated':
      return (
        <ChildLine>{`결과 잘림: ${fmtNum(e.original_chars)}자 → 미리보기 ${fmtNum(e.preview_chars)}자 · 전문 ${e.saved_path}`}</ChildLine>
      )

    // ═ ③ 하드/소프트 순서규칙 + 디스패처 (채널 B) ═
    case 'edit_gate_result': {
      if (e.gate === 'pass') return null // 통과는 무소음 — tool_result ok가 대신 말한다
      const msg =
        e.gate === 'gate1_not_read'
          ? `✗ gate1_not_read: ${e.path} 읽은 기록 없음 (file_mtime=${e.file_mtime}) — 먼저 읽으세요`
          : `✗ gate2_stale: st_ts=${e.st_timestamp} < file_mtime=${e.file_mtime} — 다시 읽으세요`
      return <ChildLine error>{msg}</ChildLine>
    }
    case 'state_self_updated':
      return <ChildLine>{`state_self_updated: ts=${e.new_timestamp} (${e.path})`}</ChildLine>
    case 'nudge_emitted': {
      const s = summarize(e.detail)
      return <ChildLine>{`nudge(${e.type}): ${s.text}${s.meta ? `  ${s.meta}` : ''}`}</ChildLine>
    }
    case 'tool_search_called': {
      const found = e.results
        ? ` → ${e.results.length}건${
            e.results.length > 0
              ? `: ${e.results.slice(0, 3).join(', ')}${e.results.length > 3 ? ' …' : ''}`
              : ''
          }`
        : ''
      return (
        <Text>
          {'  '}
          <Tag t="dispatch" />
          <Text dimColor>{`tool_search "${e.query}"${e.mode ? ` mode=${e.mode}` : ''}${found}`}</Text>
        </Text>
      )
    }
    case 'tool_invoke_called':
      return (
        <Text>
          {'  '}
          <Tag t="dispatch" />
          <Text dimColor>tool_invoke </Text>
          <Text bold color={theme.tool}>{e.name}</Text>
          <Text dimColor>{` · 인자검증 ${e.arg_validation}`}</Text>
        </Text>
      )

    // ═ ④ 배치 스케줄링 (채널 A) ═
    case 'partition_computed': {
      const body = e.batches.map((b) => `{safe:${b.safe}, tools:[${b.tools.join(', ')}]}`).join(' ')
      return <MetaLine tag="batch">{`partition: [ ${body} ]`}</MetaLine>
    }
    case 'batch_start':
      return <MetaLine tag="batch">{`batch#${e.index} ${e.mode} (${e.size}개)`}</MetaLine>
    case 'tool_finish':
      // 완료 순서 ≠ emit 순서 관찰용 한 줄 (§4.4 ④)
      return (
        <Text>
          {'  '}
          <Text color={theme.tool}>{e.tool}</Text>
          <Text dimColor>{` ${e.started_s.toFixed(1)}s→${e.ended_s.toFixed(1)}s`}</Text>
        </Text>
      )

    // ═ ⑤ 멀티 함수호출 (채널 A) ═
    case 'cycle_start':
      // ReAct 사이클 마커 — 시안 한 줄 (모델 호출 1회 = 사이클 1회)
      return <Text color={theme.tool}>{`── 사이클 ${e.cycle} · 모델 호출 #${e.cycle} ──`}</Text>
    case 'parallel_calls_emitted':
      return (
        <Text>
          {'  '}
          <Tag t="parallel" />
          <Text dimColor>{`function_call ${e.count}개: `}</Text>
          <Text color={theme.tool}>{e.names.join(', ')}</Text>
        </Text>
      )
    case 'tool_call':
      // 확정(Static 승격)분 — 진행 중 렌더는 EventLog가 state="running"으로 (§9)
      return <ToolCallView e={e} state="ok" />
    case 'tool_result': {
      const s = summarize(e.output)
      return e.ok ? (
        <ChildLine>{`ok  ${s.text}${s.meta ? `  ${s.meta}` : ''}`}</ChildLine>
      ) : (
        <ChildLine error>{`✗ ${s.text}${s.meta ? `  ${s.meta}` : ''}`}</ChildLine>
      )
    }
    case 'loop_terminated':
      return (
        <Text>
          {'  '}
          <Tag t="loop" />
          <Text dimColor>{`terminated — ${e.reason}`}</Text>
        </Text>
      )

    // ═ ⑥ ToolSearch KV캐시 (채널 C) ═
    case 'request_usage': {
      const create = Math.max(0, e.input_tokens - e.cached_tokens)
      // read=N(캐시 누적분)은 별도 색 — 계단식 증가가 스캔만으로 보이게 (사용자 피드백)
      const readPart = (
        <Text>
          {`req#${e.req_no} read=`}
          <Text bold color={theme.cache}>{fmtNum(e.cached_tokens)}</Text>
          {` create=${fmtNum(create)}`}
        </Text>
      )
      return e.cache_status === 'HIT' ? (
        <MetaLine tag="cache">
          {readPart}
          {'  '}
          <Text color={theme.success}>HIT</Text>
        </MetaLine>
      ) : (
        <MetaLine tag="cache" warn>
          {readPart}
          {`  MISS (${e.miss_reason ?? '?'})`}
        </MetaLine>
      )
    }
    case 'tools_array_len':
      return <MetaLine tag="cache">{`tools=${e.len}개 (불변 — 프리픽스 생존 조건)`}</MetaLine>
    case 'tool_mounted':
      return (
        <MetaLine tag="cache" warn>{`tool_mounted: ${e.name} → tools=${e.new_tools_len}개 — 다음 req MISS 예상`}</MetaLine>
      )

    // ═ ⑦ MCP connect/disconnect (채널 B+C) ═
    case 'mcp_connect':
      return (
        <Text>
          {'  '}
          <Tag t="mcp" />
          <Text dimColor>{`connect ${e.server} — CONNECTED (상태만 변경)`}</Text>
        </Text>
      )
    case 'mcp_disconnect':
      return (
        <Text>
          {'  '}
          <Tag t="mcp" />
          <Text dimColor>{`disconnect ${e.server}`}</Text>
        </Text>
      )
    case 'deferred_delta_flushed':
      return e.no_op ? (
        <SrLine>mcp delta: no-op (변경 없음)</SrLine>
      ) : (
        <SrLine>{`mcp delta: added=[${e.added.join(', ')}] removed=[${e.removed.join(', ')}]`}</SrLine>
      )
    case 'announced_names_reconstructed': {
      const head = e.names.slice(0, 6).join(', ')
      return (
        <Text>
          {'  '}
          <Tag t="mcp" />
          <Text dimColor>{`announced(이력 재구성) ${e.names.length}개: ${head}${e.names.length > 6 ? ' …' : ''}`}</Text>
        </Text>
      )
    }
    case 'disconnected_tool_invoke':
      return (
        <ChildLine error>{`✗ 해제된 서버 도구 호출: ${e.name} (server=${e.server}) — 재시도 대신 사용자 보고`}</ChildLine>
      )

    // ═ ⑧ 목 파일시스템 (채널 C) ═
    case 'file_mtime_bumped':
      return (
        <Text>
          {'  '}
          <Tag t="fs" />
          <Text dimColor>{`mtime↑ ${e.path} = ${e.mtime}`}</Text>
        </Text>
      )
    case 'external_modify':
      return (
        <Text color={theme.warn}>{`  [fs] external modify: ${e.path} → mtime=${e.new_mtime}${e.by ? ` (by ${e.by})` : ''}`}</Text>
      )

    // ═ ⑨ 컨텍스트 전처리 (채널 C, §4.5) ═
    case 'preprocess_checked':
      return (
        <MetaLine tag="preprocess">{`budget 검사: 직전 묶음 ${e.count}건 ${fmtNum(e.chars)}자 / 임계 ${fmtNum(e.budget)}자 — ${e.fired ? '초과 → 오프로드' : '미달 (통과)'}`}</MetaLine>
      )
    case 'preprocess_budget':
      return (
        <MetaLine tag="preprocess">{`budget: ${e.moved_to_disk}건 디스크 격리, ${fmtNum(e.freed_chars)}자 확보`}</MetaLine>
      )
    case 'preprocess_microcompact':
      return (
        <MetaLine tag="preprocess">{`microcompact: 오래된 tool_result ${e.cleared_count}건 클리어 (프리픽스 보존)`}</MetaLine>
      )
    case 'preprocess_autocompact':
      return (
        <MetaLine tag="preprocess" warn>{`autocompact: ${fmtNum(e.before_tokens)} → ${fmtNum(e.after_tokens)} tokens · 요약 ${e.summary_sections.length}섹션 (프리픽스 교체 — 다음 req MISS)`}</MetaLine>
      )
    case 'compact_boundary':
      return <MetaLine tag="preprocess">── Conversation compacted ──</MetaLine>

    default: {
      // 이벤트 추가 시 여기서 컴파일 에러 — §4.8 완전성 안전망
      const _x: never = e
      return _x
    }
  }
}
