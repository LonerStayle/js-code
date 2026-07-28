#!/usr/bin/env node
/**
 * js-code 런처 — 어느 폴더에서 실행해도 프로젝트의 tsx·tsconfig로 기동한다.
 *
 * `npx tsx src/main.tsx`를 다른 폴더에서 직접 부르면 tsx가 프로젝트 tsconfig.json
 * (jsx: react-jsx)을 못 찾아 JSX 변환이 어긋난다. 이 래퍼는 항상
 * 프로젝트 로컬 tsx + --tsconfig 명시로 실행해 그 문제를 차단한다.
 * cwd는 사용자 폴더 그대로 유지 — `js-code --real`의 "현재 폴더 = 루트"가 성립.
 */
import { spawn } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const projectRoot = join(dirname(fileURLToPath(import.meta.url)), '..')
const tsxBin = join(projectRoot, 'node_modules', '.bin', 'tsx')

const child = spawn(
  tsxBin,
  ['--tsconfig', join(projectRoot, 'tsconfig.json'), join(projectRoot, 'src', 'main.tsx'), ...process.argv.slice(2)],
  { stdio: 'inherit' },
)
child.on('exit', (code) => process.exit(code ?? 0))
