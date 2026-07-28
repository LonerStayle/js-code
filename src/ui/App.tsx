/**
 * src/ui/App.tsx — js-code 최상위 조립 (Phase 2, 메인 직접 작성)
 *
 * 소유하는 것: 상태머신(§2.2) · useInput 라우터(§2.1·§2.3) · 미드턴 큐 배선(§3) ·
 * 슬래시 명령 3종(§6) · tool_call → Static 승격(§9 결정).
 *
 * §2.1: useInput 훅 하나가 구조적으로 유일한 stdin 소비자 — 스레드·락 없음.
 * 미드턴 입력은 World.messageQueue에 적재(queue_added 피드백 자동 발화)하고,
 * 주입 자체는 reminders의 queued_command 수집기가 툴 라운드 꼬리에서 수행한다(§3.2 B안).
 *
 * 상태는 파생값이다: 턴 비활성=IDLE, 활성+실행중 툴 있음=TOOL_RUNNING, 그 외=THINKING.
 * (§2.2 라우팅에 필요한 구분은 IDLE/비-IDLE뿐 — THINKING/TOOL_RUNNING은 표시용)
 */
import React, { useEffect, useRef, useState } from 'react' // React: 클래식 JSX 변환 폴백 대비 (tsconfig 미발견 환경)
import { Box, useApp, useInput } from 'ink'
import { bus } from '../bus.js'
import type { Event, LogLevel, AppState } from '../log/events.js'
import { LOG_LEVELS } from '../log/events.js'
import { startJsonl } from '../log/jsonl.js'
import { Session } from '../harness/session.js'
import { EventLog } from './EventLog.js'
import type { RenderItem } from './renderers.js'
import { InputBar } from './InputBar.js'
import { StatusLine } from './StatusLine.js'

type PipelineStageEvent = Extract<Event, { evt: 'pipeline_stage' }>

export function App({
  realFs = false,
  shellTool = true,
  model,
}: {
  realFs?: boolean | string // false=목 orderhub | true=cwd | 문자열=지정 루트 (main --real)
  shellTool?: boolean
  model?: string // CLI --model 오버라이드 (없으면 config.MODEL)
} = {}): React.ReactNode {
  const { exit } = useApp()
  const [events, setEvents] = useState<RenderItem[]>([])
  const [inflight, setInflight] = useState<Event[]>([])
  const [level, setLevel] = useState<LogLevel>('verbose') // §4.3 — 강의 기본
  const [value, setValue] = useState('')
  const [turnActive, setTurnActive] = useState(false)
  const [turn, setTurn] = useState(0)
  const [cycle, setCycle] = useState(0) // 현재 ReAct 사이클 (턴 시작 시 0으로)
  const [cacheRead, setCacheRead] = useState(0) // 마지막 요청의 cached_tokens (누적)
  const [cacheDelta, setCacheDelta] = useState(0) // 직전 대비 증감
  const [queuedCount, setQueuedCount] = useState(0)
  const [hint, setHint] = useState<string | undefined>()
  const prevCacheRef = useRef(0)

  const sessionRef = useRef<Session | null>(null)
  const jsonlRef = useRef<{ path: string; stop(): void } | null>(null)
  // 파이프라인 단계 버퍼 — seq별로 모아 run 종료(FAIL 또는 8단계) 시 가로 한 줄로 커밋.
  // Static은 커밋 후 수정 불가라, 단계가 다 모인 뒤에야 events로 승격한다 (§9와 같은 원리)
  const pipeBufRef = useRef<Map<number, PipelineStageEvent[]>>(new Map())

  // ── 부팅: JSONL 로거 + 세션 (§4.9 세션당 1파일) ──────────────────
  useEffect(() => {
    jsonlRef.current = startJsonl()
    // 강의 기본 구성: 캐시 계측(⑥) + MCP 시뮬(⑦) 켬 — 채널 C가 로그의 존재 이유
    sessionRef.current = new Session({
      mcp: true,
      trackCache: true,
      promptCacheKey: `js-code-${new Date().toISOString()}`,
      realFs,
      shellTool,
      ...(model ? { model } : {}),
    })
    if (realFs) {
      setHint(`실제 FS 모드 — 루트: ${sessionRef.current.world.realRoot}${shellTool ? '' : ' (셸 꺼짐)'}`)
    }
    const off = bus.on((e) => {
      if (e.evt === 'tool_call') {
        // §9 결정: 진행 중 툴은 동적 영역(inflight), 완료 시 Static 승격
        setInflight((cur) => [...cur, e])
      } else if (e.evt === 'tool_result') {
        setInflight((cur) => {
          const found = cur.find((c) => c.evt === 'tool_call' && c.call_id === e.call_id)
          // 승격: tool_call + tool_result를 확정 로그로 (인접 배치 — 렌더 순서 보장)
          setEvents((ev) => (found ? [...ev, found, e] : [...ev, e]))
          return cur.filter((c) => !(c.evt === 'tool_call' && c.call_id === e.call_id))
        })
      } else if (e.evt === 'pipeline_stage') {
        // 세로 5줄 → 가로 1줄: seq로 모았다가 run 종료(FAIL·8단계)에 한 번만 커밋
        const buf = pipeBufRef.current
        const arr = buf.get(e.seq) ?? []
        arr.push(e)
        buf.set(e.seq, arr)
        if (e.verdict === 'FAIL' || e.stage_num === 8) {
          buf.delete(e.seq)
          setEvents((cur) => [...cur, { evt: '_pipeline_group', seq: e.seq, tool: e.tool, stages: arr }])
        }
      } else {
        if (e.evt === 'turn_start') {
          setTurn(e.n)
          setCycle(0)
        }
        if (e.evt === 'cycle_start') setCycle(e.cycle)
        if (e.evt === 'request_usage') {
          // 캐시 누적·증감 추적 — 상태줄 표시용 (계단식 증가 / MISS 낙하 관측)
          setCacheDelta(e.cached_tokens - prevCacheRef.current)
          prevCacheRef.current = e.cached_tokens
          setCacheRead(e.cached_tokens)
        }
        setEvents((cur) => [...cur, e])
      }
      // 대기 큐 표시는 World가 단일 진실 (§3.4)
      setQueuedCount(sessionRef.current?.world.messageQueue.length ?? 0)
    })
    return () => {
      off()
      jsonlRef.current?.stop()
    }
  }, [])

  // ── 턴 실행 + §3.4 잔여 큐 자동 다음 턴 ─────────────────────────
  const runTurn = async (question: string, source: 'user' | 'queued'): Promise<void> => {
    setTurnActive(true)
    try {
      let q = question
      let src = source
      // 재귀 대신 루프 — 잔여 큐가 있는 한 이어서 턴을 돈다
      for (;;) {
        await sessionRef.current!.ask(q, undefined, src)
        const w = sessionRef.current!.world
        if (!w.messageQueue.length) break
        bus.emit({ evt: 'queue_autoturn' }) // `❯ (대기열에서)` — §3.4
        q = w.messageQueue.splice(0).join('\n')
        src = 'queued'
      }
    } catch (err) {
      setHint(`오류: ${String(err)}`)
    } finally {
      setTurnActive(false)
    }
  }

  // ── 슬래시 명령 3종 — 상태 무관 즉시 실행, 읽기/표시 전용 (§6) ──
  const runSlash = (text: string): void => {
    const [cmd, ...rest] = text.split(/\s+/)
    const session = sessionRef.current!
    if (cmd === '/log') {
      const arg = rest[0]
      if (arg === 'path') setHint(`log: ${jsonlRef.current?.path}`)
      else if ((LOG_LEVELS as readonly string[]).includes(arg)) {
        setLevel(arg as LogLevel)
        setHint(`log level → ${arg}`)
      } else setHint(`/log <${LOG_LEVELS.join('|')}> | /log path`)
    } else if (cmd === '/mcp') {
      const [sub, server] = rest
      try {
        if (sub === 'connect' && server) {
          session.mcpConnect(server)
          setHint(`mcp connect ${server} — 다음 수집 지점에서 델타 고지`)
        } else if (sub === 'disconnect' && server) {
          session.mcpDisconnect(server)
          setHint(`mcp disconnect ${server}`)
        } else if (sub === 'list') {
          const c = session.mcp
            ? Object.entries(session.mcp.connected).filter(([, v]) => v).map(([k]) => k)
            : []
          setHint(`mcp servers: ${Object.keys(session.mcp?.servers ?? {}).join(', ')} · connected: [${c.join(', ')}]`)
        } else setHint('/mcp connect|disconnect <server> | /mcp list')
      } catch (err) {
        setHint(String(err))
      }
    } else if (cmd === '/status') {
      const u = session.usage
      // HIT 판정은 metrics 원본 규칙과 동일: cached>0 (UsageRow엔 상태 필드가 없어 여기서 계산)
      const hit = u && u.rows.length ? u.rows.filter((r) => r.cached > 0).length / u.rows.length : null
      setHint(
        `turn ${turn} · req ${u?.rows.length ?? 0}건${hit !== null ? ` · cache hit ${(hit * 100).toFixed(0)}%` : ''} · 큐 ${queuedCount}건 · level ${level}`,
      )
    } else if (cmd === '/quit' || cmd === '/exit') {
      exit()
    } else {
      setHint(`알 수 없는 명령: ${cmd} (지원: /log /mcp /status)`)
    }
  }

  // ── §2.1 단일 stdin 소비자 — 라우터 (§2.3) ──────────────────────
  useInput((input, key) => {
    if (key.return) {
      const text = value
      setValue('')
      const trimmed = text.trim()
      if (!trimmed) {
        // §3.4 빈 엔터: 무시하되 접수 여부 불안 방지 라인
        if (turnActive) bus.emit({ evt: 'queue_empty_enter' })
        return
      }
      if (trimmed.startsWith('/')) {
        runSlash(trimmed) // 유틸 명령: 상태 무관 즉시 실행
      } else if (turnActive) {
        // THINKING/TOOL_RUNNING: 대화 큐 적재 → 다음 주입 지점에서 SR-래핑 주입 (§3)
        sessionRef.current!.world.queueUserMessage(trimmed)
      } else {
        void runTurn(trimmed, 'user') // IDLE: 즉시 새 턴
      }
      return
    }
    if (key.backspace || key.delete) {
      setValue((v) => v.slice(0, -1))
      return
    }
    if (key.ctrl && input === 'c') {
      exit()
      return
    }
    if (input && !key.ctrl && !key.meta) setValue((v) => v + input)
  })

  const state: AppState = !turnActive ? 'IDLE' : inflight.length ? 'TOOL_RUNNING' : 'THINKING'

  return (
    <Box flexDirection="column">
      <EventLog events={events} inflight={inflight} level={level} />
      <StatusLine
        state={state}
        turn={turn}
        cycle={turnActive ? cycle : 0}
        cacheRead={cacheRead}
        cacheDelta={cacheDelta}
        hint={hint}
      />
      <InputBar value={value} state={state} queuedCount={queuedCount} />
    </Box>
  )
}
