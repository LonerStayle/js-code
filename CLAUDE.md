# mini-claude-code — 프로젝트 안내

강의용 **"미니 클로드코드"** 를 만드는 프로젝트입니다. 앱/명령어 이름은 **`js-code`** 입니다.
목표는 "동작하는 에이전트"가 아니라 **"내부에서 어떤 기법이 언제 발동하는지 눈에 보이는 에이전트"** — 로그가 곧 교보재입니다.

- 기획서: `cc_frontend_plan.md` (뷰/관측 레이어 — 이 프로젝트의 설계 기준 문서)
- 구현 언어: **TypeScript + React(Ink) 터미널 앱** — 오리지널 클로드코드와 동일한 스택

## 두 개의 레퍼런스 (반드시 이 둘을 보고 작업한다)

작업 중 근거가 필요하면 아래 두 경로를 직접 읽어서 대조합니다. 추측으로 채우지 않습니다.

### 1. `~/jinsup_space/research/notebooks/claude_code/` — 파이썬 미니 하네스 (기법 원본)
클로드코드의 에이전트 아키텍처를 **OpenAI 모델 + 목 파일시스템**으로 얇게 재현해 검증해 둔 실험판입니다.
**이 프로젝트가 TypeScript로 옮길 "코어 로직의 정본"** 입니다.

- `cc_harness/` — 16모듈 2,402줄. 검증 끝난 통합 하네스. **포팅 대상**
  `session.py`(346) `fs_tools.py`(275) `schemas.py`(251) `toolsearch.py`(219) `pipeline.py`(201)
  `reminders.py`(199) `context.py`(146) `prompts.py`(133) `scheduling.py`(121) `mcp.py`(93)
  `metrics.py`(86) `state.py`(80) `config.py`(78) `mock_fs.py`(65) `registry.py`(39)
- `cc_*.ipynb` — 기법별 개별 실험 노트북 (하네스 통합 전 원형 + 실험 근거)
- `cc_mock_fs.py` / `cc_deferred_tools.py` — 순수 데이터, 단일 진실 소스
- `CLAUDE.md` — **도구 `description` ↔ 시스템 프롬프트 역할 분배 규약**. 도구를 새로 붙이거나 스키마를 만질 때 반드시 따를 것

> 이 폴더의 규약 요지: GPT 대상이므로 "언제 쓰는가(정책)"는 **시스템 프롬프트**에, "무엇을 하는가(사양)"는 **도구 `description`** 에. 단 **띵킹 툴과 `tool_search`는 예외** — description에 사용법을 길게 싣는다(시스템 프롬프트를 안 건드려야 KV 캐시가 살기 때문).

### 2. `~/jinsup_space/cc_agent_bible/` — 오리지널 클로드코드 분석 정본
- **`src/`** — 리버싱된 **오리지널 CC TypeScript 소스**. UI·렌더링을 따라 만들 때의 1차 근거
  - `src/ink/` — CC가 **자기 레포에 포크해 벤더링한 Ink**. `log-update.ts`(스크롤백 인지 차분 렌더러), `components/`, `hooks/use-input.ts`
  - `src/ink.ts` — 파사드. `Box`/`Text`(design-system 테마 래핑) · `useInput` · `render` 재export
  - `src/components/` — `ToolUseLoader.tsx`(불릿 상태색), `MessageResponse.tsx`, `App.tsx` 등
  - `src/constants/figures.ts` — `BLACK_CIRCLE = darwin ? '⏺' : '●'` (기획서 §4.2 시각 문법의 출처)
  - `src/query/`, `src/query.ts`, `src/cost-tracker.ts` — 컨텍스트 전처리·캐시 계측
- **`md_group/`** — 분석 산출물 마크다운 **(LLM이 읽을 땐 여기를 우선)**. `html_group_v2/`는 같은 내용의 사람용 시각화본
  - 기획서와 직결: `도구-실행-10단계-파이프라인.md` `도구-배치-스케줄링.md` `시스템리마인더-타이밍별-전수.md`
    `cc-kv-cache-preservation.md` `toolsearch-시스템.md` `클로드코드-mcp-캐싱.md`
    `cc-context-preprocessing-timing.md` `8단계-도구결과-가공-도구별.md` `어태치먼트-수집-패턴.md`

## 확정된 기술 결정

| 항목 | 결정 | 이유 |
|---|---|---|
| 언어 | **TypeScript** | 오리지널 CC와 동일 |
| UI | **Ink (React for CLI)** | 오리지널이 벤더링해 쓰는 것과 같은 계열. 단 **업스트림 Ink 사용** (CC 포크는 재현 부담이 큼) |
| 런타임 | **Node 22 + `tsx`** | 오리지널과 동일 스택. 빌드 없이 바로 실행 |
| 배포 형태 | `package.json`의 `bin` → `js-code` 명령어 | `claude` 명령어가 생기는 원리와 동일 |
| 모델 프로바이더 | **OpenAI Responses API 유지** | 파이썬 하네스가 `function_call`/`function_call_output` + `prompt_cache_key` 기반으로 이미 검증됨. 기법 ⑥⑦(KV캐시 관측) 실험 설계를 그대로 이식 가능 |
| 코어 이식 범위 | **`cc_harness` 16모듈 전부 TS 포팅 (단일 레포)** | 코어~뷰를 한 언어로 따라갈 수 있게. 뷰만 TS로 하고 파이썬을 자식 프로세스로 띄우는 안은 기각 |
| 화면 렌더 | **inline 렌더 (alternate screen 금지)** | 스크롤백 보존이 코딩 에이전트 UX의 핵심 (기획서 §1.1) |
| 실FS 모드 | **기본값** (TS 신규, 기획서 밖 확장) — 플래그 없이 현재 폴더가 루트, `--real <경로>`로 지정, `--demo`가 목 orderhub 탈출구 | 실제 폴더 편집. `src/harness/realFs.ts`의 Map 파사드가 `World.fs`에 꽂힘 — 소비자 코드 무변경. 루트 밖 경로 차단·`.env` 보호·`clear()` 금지. `--no-shell`로 실셸 제거 가능 |

## 작업 원칙

- **주장은 소스 기반으로 검증** — 오리지널 동작을 근거로 댈 땐 `cc_agent_bible/src/...:line` 또는 `md_group/<문서>.md` 경로를 명시
- **파이썬 하네스의 수치 상수는 그대로 보존** — CC 원값(`GLOB_LIMIT=100`, `BASH_MAX_RESULT_CHARS=30_000`, `MAX_TOOL_USE_CONCURRENCY=10`, `BUDGET_CHARS=200_000` 등). 데모용으로 줄인 값은 주석에 원값을 남긴다
- **추측·과장 금지** — 확인 안 된 부분은 "소스에서 확인 못함"으로 표기
- `cc_agent_bible`은 분석 산출물 전용 레포 — **실행 코드를 그쪽에 추가하지 않는다**. 구현물은 전부 이 레포에

## 현재 상태

**구현 완료 (2026-07-28)** — 기획서 §8 마일스톤 M0~M4 전부 + 실FS 모드 확장. `tsc --noEmit` 0 오류, 실제 API 스모크(목 모드 + 실FS 모드) 통과.

- 실행: `npm start` (목 orderhub 데모) / `npm start -- --real <경로>` (실제 폴더 편집)
- 계약 계층: `src/log/events.ts`(이벤트 43종 단일 진실) + `src/bus.ts` — 이벤트 추가·필드 변경은 반드시 events.ts에서
- 경계 규칙: `src/harness/`는 화면을 모른다(`bus.emit`만). `console.log` 금지
- JSONL 전문 로그: `~/.js-code/logs/<시각>.jsonl`
