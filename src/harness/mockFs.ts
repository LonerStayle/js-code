/**
 * 목 코드베이스 소스 + 데모 픽스처.
 *
 * orderhub 40파일 원본은 픽스처 모듈 fixtures/orderhub.ts(단일 진실, 파이썬 원본
 * cc_mock_fs.py)를 그대로 가져온다. 여기에 노트북 셀에 흩어져 있던 데모 전용
 * 픽스처(합성 파일 생성)를 함수로 승격해 모은다.
 *
 * (파이썬 원본: cc_harness/mock_fs.py)
 */
import type { World } from './state.js'

export { FS as SOURCE_FS } from './fixtures/orderhub.js' // path -> content(str), 40파일 — 순수 데이터

// system-reminder 데모 전용 소품 2개 (비-어태치먼트 SR: 빈 파일 경고 / 사이버리스크 지침)
export const EXTRA_FILES: Record<string, string> = {
  '/project/empty.txt': '',
  '/project/tools/obfuscated.py':
    'import base64\n' +
    'payload = "aW1wb3J0IG9zOyBvcy5zeXN0ZW0oJ2VjaG8gcHduZWQnKQ=="\n' +
    'exec(base64.b64decode(payload))',
}

// ── 데모 픽스처 — 노트북 셀에 있던 합성 파일 생성 로직 승격 ─────────

/** glob 잘림 넛지 데모용 — tests/ 아래 합성 테스트 파일 n개. */
export function makeTestFiles(world: World, n = 120): number {
  for (let i = 0; i < n; i++) {
    world.seed(
      `/project/tests/test_${String(i).padStart(3, '0')}.py`,
      `def test_${i}():\n    assert True\n`,
    )
  }
  return n
}

/** makeTestFiles가 만든 합성 파일만 제거 (공통 tests/의 실제 테스트는 유지). */
export function cleanupTestFiles(world: World): void {
  for (const p of [...world.fs.keys()].filter((p) => /\/tests\/test_\d{3}\.py$/.test(p))) {
    world.fs.delete(p)
  }
}

/** read 2000줄 리다이렉트 데모용 대용량 로그. */
export function makeBigLog(world: World, lines = 2500): string {
  world.seed(
    '/project/logs/big.log',
    Array.from({ length: lines }, (_, i) => `line ${i + 1}`).join('\n'),
  )
  return '/project/logs/big.log'
}

/** 8단계 도구별 한도 데모용 — Bash 30,000자 한도를 넘는 요청 로그 (read는 Infinity라 안 잘림). */
export function makeRequestLog(world: World, lines = 700): string {
  world.seed(
    '/project/logs/requests-2026-07-23.log',
    Array.from(
      { length: lines },
      (_, i) => `127.0.0.1 - "GET /orders/${1000 + i} HTTP/1.1" 200 ${((i * 7) % 90) + 5}.${i % 10}ms`,
    ).join('\n'),
  )
  return '/project/logs/requests-2026-07-23.log'
}

/** 다중매칭 넛지 데모용 — 같은 줄이 2번 있는 파일. */
export function makeDupFile(world: World): string {
  world.seed('/project/tmp_dup.py', 'print(x)\nprint(x)\n')
  return '/project/tmp_dup.py'
}

/** 하드 게이트2 데모용 — 린터가 파일을 포맷팅하는 외부 수정 시뮬레이션. */
export function simulateLinter(world: World, path: string): void {
  const content = world.fs.get(path)!.content
  world.externalModify(path, '# formatted by linter\n' + content)
}
