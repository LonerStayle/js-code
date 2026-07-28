/**
 * src/bus.ts — 이벤트 버스: 코어(harness)와 뷰(ui)·파일로그(log)의 유일한 경계.
 *
 * 경계 규칙 (기획서 §1.4): harness/ 는 화면을 절대 모른다 — 오직 bus.emit()만 한다.
 * ui/ 와 log/jsonl.ts 가 구독해서 각자 그리거나 기록한다.
 * ts(ISO)·turn 은 여기서 스탬프하므로 emit 쪽은 페이로드만 넘긴다.
 */
import { EventEmitter } from 'node:events'
import { Event } from './log/events.js'

/** ts·turn 을 뺀 이벤트 페이로드 (유니언 분배 Omit) */
export type EventPayload = {
  [K in Event['evt']]: Omit<Extract<Event, { evt: K }>, 'ts' | 'turn'>
}[Event['evt']]

class Bus {
  private ee = new EventEmitter()

  /** 현재 턴 번호 — 메인 루프(session)만 갱신한다 (라이터 하나, §2.2) */
  turn = 0

  emit(payload: EventPayload): Event {
    const e = { ts: new Date().toISOString(), turn: this.turn, ...payload } as Event
    this.ee.emit('event', e)
    return e
  }

  /** 구독 — 해제 함수를 반환 */
  on(fn: (e: Event) => void): () => void {
    this.ee.on('event', fn)
    return () => {
      this.ee.off('event', fn)
    }
  }
}

export const bus = new Bus()
