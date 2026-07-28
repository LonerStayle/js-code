#!/usr/bin/env -S npx tsx
/**
 * js-code — 강의용 미니 클로드코드 엔트리.
 *
 * inline 렌더 (alternate screen 금지, §1.1) — 확정 로그는 스크롤백에 커밋되고
 * 입력창·진행 영역만 하단에서 리렌더된다. `npm start` 또는 `js-code`로 실행.
 */
import React from 'react' // 클래식 JSX 변환 폴백 대비 (tsconfig 미발견 환경)
import { render } from 'ink'
import { App } from './ui/App.js'
import { setNoEmoji } from './ui/theme.js'

const argv = process.argv.slice(2)
if (argv.includes('--no-emoji')) setNoEmoji(true) // §4.6: ⏺→*, ⎿→>

// 실FS가 기본값 — 플래그 없이 실행해도 현재 폴더가 작업 루트 (사용자 요청으로 기본 반전).
// --real <경로>: 루트를 직접 지정 / --demo: 목 orderhub 데모 모드 (강의용 탈출구)
const demo = argv.includes('--demo')
const realIdx = argv.indexOf('--real')
const realArg = realIdx >= 0 ? argv[realIdx + 1] : undefined
const realFs: boolean | string = demo
  ? false
  : realIdx >= 0 && realArg && !realArg.startsWith('--')
    ? realArg
    : true
// --no-shell: run_command 제거 (acceptAll 모드에서 실제 셸 실행이 부담스러울 때)
const shellTool = !argv.includes('--no-shell')
// --model <이름>: 기본 모델(config.MODEL) 오버라이드 — 예: --model gpt-5.4-mini
const modelIdx = argv.indexOf('--model')
const model = modelIdx >= 0 && argv[modelIdx + 1] && !argv[modelIdx + 1].startsWith('--')
  ? argv[modelIdx + 1]
  : undefined

render(<App realFs={realFs} shellTool={shellTool} model={model} />)
