/**
 * src/log/jsonl.ts — 파일 채널: JSONL 전문 로거 (기획서 §4.8~4.9).
 *
 * 화면(Ink)과 공급원이 같다 — bus의 이벤트 하나가 두 채널로 갈라진다 (§4.1):
 * 화면은 현재 로그 레벨에 맞는 것만 골라 그리지만, 파일은 레벨 무관 '전문 무삭제'로 기록한다.
 * 한 줄 = JSON.stringify(event) 하나 → 옆 터미널에서 jq 필터·집계가 된다.
 *
 * 경로: ~/.js-code/logs/<세션 시작시각>.jsonl — 세션당 1파일, 회전·보관 정책 없음 (§1.3 비목표).
 * `/log path`가 반환된 path를 출력해 `tail -f | jq` 하는 "두 번째 창" 용도 (§4.9).
 */
import { createWriteStream, mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { bus } from '../bus.js'
import type { Event } from './events.js'

export function startJsonl(): { path: string; stop(): void } {
  const dir = join(homedir(), '.js-code', 'logs')
  mkdirSync(dir, { recursive: true })
  // 세션 시작시각 ISO 문자열의 콜론은 파일명에 부적합 — '-'로 치환
  const path = join(dir, new Date().toISOString().replace(/:/g, '-') + '.jsonl')
  const stream = createWriteStream(path, { flags: 'a' })
  const unsubscribe = bus.on((e: Event) => {
    stream.write(JSON.stringify(e) + '\n')
  })
  return {
    path,
    stop() {
      unsubscribe()
      stream.end()
    },
  }
}
