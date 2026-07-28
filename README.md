# js-code — 미니 클로드코드

클로드코드의 내부 기법 9종이 **눈에 보이는** 강의용 미니 에이전트입니다.
"동작하는 에이전트"가 목적이 아니라, **어떤 기법이 언제 발동하는지 로그로 관측하는 것**이 목적입니다 — 로그가 곧 교보재입니다.

- 스택: TypeScript + React(Ink) 터미널 앱 — 오리지널 클로드코드와 같은 계열
- 모델: OpenAI Responses API (기본 **`gpt-5.5`**, `--model`로 변경 — 저렴한 반복 시연은 `--model gpt-5.4-mini` 권장)
- 설계 문서: [`cc_frontend_plan.md`](./cc_frontend_plan.md)

---

## 1. 설치 (최초 1회)

```bash
cd ~/jinsup_space/mini-claude-code

# ① 의존성 설치
npm install

# ② OpenAI API 키 — 프로젝트 루트에 .env 파일
echo 'OPENAI_API_KEY=sk-...' > .env

# ③ (선택·권장) 전역 명령 등록 — 어느 폴더에서든 `js-code`로 실행 가능
npm link
```

> `.env`는 `.gitignore`에 이미 포함돼 있고, 에이전트의 파일 도구에서도 읽기/쓰기가 차단됩니다.

**요구사항**: Node 22 이상 (`node --version`으로 확인).

---

## 2. 실행 방법

### A. 데모 모드 (기본) — 목(mock) 파일시스템

```bash
cd ~/jinsup_space/mini-claude-code
npm start
```

또는 `npm link`를 해뒀다면 아무 데서나:

```bash
js-code
```

이 모드에서 에이전트가 편집하는 것은 **메모리 안의 가짜 프로젝트**(orderhub — FastAPI풍 파이썬 40파일, `/project/src/app/...`)입니다.
디스크의 진짜 파일은 절대 건드리지 않으므로 마음껏 실험해도 안전합니다.
낡은 읽기·린터 개입·중복 매치 같은 강의 시나리오가 이 안에 미리 세팅돼 있습니다.

### B. 실제 폴더 모드 — `--real`

진짜 프로젝트 폴더를 편집하게 하려면:

```bash
# 방법 1: 대상 폴더로 이동해서 실행 (현재 폴더 = 작업 루트)
cd ~/my-project
js-code --real

# 방법 2: 경로를 직접 지정 (어디서 실행하든 무관)
js-code --real ~/my-project
```

시작하면 하단 상태줄에 `실제 FS 모드 — 루트: <경로>`가 표시됩니다.
이제 read/edit/write/glob/grep이 그 폴더의 **실제 파일**을 대상으로 동작하고,
`run_command`는 **진짜 셸**을 실행합니다(cwd=루트, 60초 타임아웃).

> ⚠️ **주의**: 권한 모드가 `acceptAll`(승인 게이트 없음 — 강의 범위상 HITL 비목표)이라
> 모델이 **묻지 않고 바로** 편집·실행합니다. git으로 관리되는 폴더에서 쓰는 것을 권장합니다.
> 모델의 셸 실행이 부담스러우면 `--no-shell`을 붙이세요.

**실FS 모드에 내장된 안전장치**

| 장치 | 내용 |
|---|---|
| 루트 격리 | 지정 폴더 밖 경로는 읽기 miss·쓰기 예외 — 루트를 벗어날 수 없음 |
| `.env` 보호 | 파일 목록·읽기에서 제외 + deny 규칙으로 쓰기 차단 (키 유출 방지) |
| 제외 디렉토리 | `.git` `node_modules` `__pycache__` `.venv` `dist` `build` 등은 탐색 안 함 |
| 대용량·바이너리 | 1MB 초과·바이너리 파일은 내용 대신 표지 문자열 |
| `clear()` 금지 | FS 초기화류 동작이 실 폴더를 비우는 사고를 구조적으로 차단 |

### 실행 플래그 정리

| 플래그 | 효과 |
|---|---|
| (없음) | 데모 모드 — 목 orderhub 편집 |
| `--real` | 실제 폴더 모드, **현재 폴더**가 루트 |
| `--real <경로>` | 실제 폴더 모드, 지정 경로가 루트 |
| `--no-shell` | `run_command` 도구 제거 (실셸 실행 차단) |
| `--no-emoji` | `⏺→*`, `⎿→>` 등 도형 문자 대체 (구형 터미널용) |
| `--model <이름>` | 모델 오버라이드 (기본 `gpt-5.5`) — 예: `--model gpt-5.4-mini`(저렴), `--model gpt-5.3-codex`(코딩 특화) |

---

## 3. 화면 읽는 법

오리지널 클로드코드의 시각 문법을 그대로 따릅니다:

```
─ turn 4 ───────────────────────────────
  ⟦sr⟧ sr_injected: todo_reminder …        ← 채널 B: 모델 전용 컨텍스트 (dim)
  [cache] req#7 read=22,800 create=0 HIT   ← 채널 C: API 경계 계측 (dim)

⏺ session.py 만료를 3시간으로 바꿀게요.     ← 어시스턴트 발화 (초록 ⏺)
⏺ edit_file                                ← 툴 호출 (시안 ⏺, 실행 중엔 무채 dim)
  │ path        src/auth/session.py        ← 인자 세로 나열
  ⎿ ✗ gate2_stale: … — 다시 읽으세요        ← 툴 결과 (실패=빨강, 정상=회색)
  ⏎ 대기열 1: "JWT 만료는 3시간이야"          ← 작업 중 입력한 내 메시지 (마젠타)
─ turn 4 end  4.1s · in 24,102 · out 214 ─
```

- **불릿 색**: 무채(dim)=실행 중 / 초록=성공 / 빨강=실패
- **`⟦sr⟧` dim 줄**: 사람 대화가 아니라 모델에게만 가는 system-reminder — 이게 보이는 게 이 도구의 존재 이유
- **`[cache]` 줄**: 매 API 호출의 프롬프트 캐시 HIT/MISS. HIT이면 read 토큰이 계단식으로 늘고, MISS면 노란 ⚠

---

## 4. 사용법

### 일반 대화
`❯` 프롬프트에 그냥 타이핑 후 엔터. 예 (데모 모드):

```
authenticate 함수 찾아서 verify_password로 바꿔줘
```

### 작업 중 끼어들기 (미드턴 큐) ★
에이전트가 툴을 돌리는 **도중에도 그냥 타이핑 + 엔터**하면 됩니다.

- 즉시 마젠타로 `⏎ 대기열 1: "..."` 접수 확인이 뜨고
- 진행 중인 툴 라운드가 끝나는 즉시, 오리지널 CC와 같은 방식(`<system-reminder>` 래핑)으로 모델에게 주입됩니다
- 작업은 중단되지 않고, 모델은 다음 API 호출부터 그 내용을 반영합니다

### 슬래시 명령 (상태 무관 즉시 실행)

| 명령 | 설명 |
|---|---|
| `/log quiet\|normal\|verbose\|trace` | 로그 레벨 전환 (재시작 불필요) |
| `/log path` | JSONL 로그 파일 경로 표시 |
| `/mcp connect <서버>` | MCP 시뮬 연결 (예: `slack`) — 다음 수집 지점에서 델타 고지 |
| `/mcp disconnect <서버>` | MCP 시뮬 해제 |
| `/mcp list` | 서버 목록·연결 상태 |
| `/status` | 턴 수·요청 수·캐시 hit율·대기 큐 요약 |
| `/quit` (또는 Ctrl+C) | 종료 |

### 로그 레벨 4종

| 레벨 | 보이는 것 | 용도 |
|---|---|---|
| `quiet` | 어시스턴트 텍스트 + 큐 접수 확인만 | 시연 |
| `normal` | + 툴콜/결과 요약, 턴 요약, 캐시 한 줄 | 일반 사용 |
| `verbose` | + `⟦sr⟧` 전부, 파이프라인 단계, 배치 분할, 전처리 | **강의 기본값** |
| `trace` | + 델타 재구성 내역 등 기법 해부용 | 딥다이브 |

---

## 5. JSONL 전문 로그

화면은 요약이고, **전문은 무삭제로 파일에 쌓입니다** (레벨 무관):

```
~/.js-code/logs/<세션 시작시각>.jsonl     ← 세션당 1파일
```

옆 터미널에서 실시간 관찰 (프레임워크 없이 얻는 "화면 분할"):

```bash
tail -f ~/.js-code/logs/<파일>.jsonl | jq .
```

`jq` 필터 예시:

```bash
# 캐시 MISS만 — 언제 왜 프리픽스가 깨졌나
jq -r 'select(.evt=="request_usage" and .cache_status=="MISS") | "\(.req_no): \(.miss_reason)"' 세션.jsonl

# 하드 게이트에 막힌 편집 시도만
jq -r 'select(.evt=="edit_gate_result" and .gate!="pass") | "\(.path): \(.gate)"' 세션.jsonl

# 미드턴 주입 이력
jq -c 'select(.evt=="queue_added" or .evt=="queue_inject")' 세션.jsonl
```

---

## 6. 추천 시연 시나리오 (데모 모드, 5분)

1. `js-code` 실행 → `authenticate 함수 찾아서 verify_password로 바꿔줘`
2. 툴이 도는 동안(⏺ 무채) **한 줄 더 타이핑 + 엔터** → `⏎ 대기열 1` → 다음 라운드에 `⟦sr⟧ queued_command` 주입 관찰
3. `[cache]` 줄의 read 토큰이 매 호출 **계단식으로 오르는 것** 확인 (tools 동결 = 프리픽스 생존)
4. `/mcp connect slack` → 다음 턴에서 append-only 델타 고지 + **여전히 캐시 HIT** 확인 ("MCP 붙여도 캐시 안 깨진다"의 증명)
5. `/log path` → 옆 터미널 `tail -f | jq`로 전문 로그 대조

---

## 7. 관측되는 기법 9종

| # | 기법 | 대표 이벤트 (JSONL `evt`) |
|---|---|---|
| ① | system-reminder 주입 (6종 트리거) | `sr_injected` `ghost_message_rebuilt` `spoofing_neutralized` |
| ② | 툴 실행 파이프라인 (형식→값→권한→실행→매핑) | `pipeline_stage` `gate_blocked` `result_truncated` |
| ③ | 하드/소프트 순서규칙 (읽기 강제 게이트·넛지) | `edit_gate_result` `nudge_emitted` `state_self_updated` |
| ④ | 스마트 배치 스케줄링 (safe 병합·unsafe 단독) | `partition_computed` `batch_start` `tool_finish` |
| ⑤ | 멀티 함수호출 루프 | `tool_call` `tool_result` `loop_terminated` |
| ⑥ | ToolSearch KV캐시 (tools 동결) | `request_usage` `tools_array_len` |
| ⑦ | MCP connect/disconnect 델타 | `mcp_connect` `deferred_delta_flushed` |
| ⑧ | 파일시스템 상태 신호 | `file_mtime_bumped` `external_modify` |
| ⑨ | 컨텍스트 전처리 (결과 예산 오프로드) | `preprocess_budget` |

---

## 8. 트러블슈팅

| 증상 | 원인·해결 |
|---|---|
| `ReferenceError: React is not defined` | 다른 폴더에서 `npx tsx src/main.tsx`를 직접 실행하면 프로젝트 tsconfig를 못 찾는 경우가 있음 → **`js-code` 명령(npm link) 사용 권장**. 현재 코드는 React import 폴백이 있어 직접 실행도 동작함 |
| `js-code: command not found` | `cd ~/jinsup_space/mini-claude-code && npm link` 재실행 |
| API 키 오류 (`OPENAI_API_KEY`) | 프로젝트 루트에 `.env` 확인. `--real`로 다른 폴더에서 실행해도 프로젝트 루트 `.env`를 폴백으로 읽음 (실행 폴더에 `.env`가 있으면 그쪽이 우선) |
| 도형 문자(⏺ ⎿)가 깨짐 | `--no-emoji` 플래그 |
| 화면이 너무 시끄러움 / 조용함 | `/log normal` ↔ `/log verbose` 로 즉시 전환 |

---

## 9. 프로젝트 구조

```
src/
  main.tsx          엔트리 (플래그 파싱 → render)
  bus.ts            이벤트 버스 — 코어(harness)와 뷰(ui)의 유일한 경계
  log/
    events.ts       관측 이벤트 43종 zod 유니언 — 단일 진실 (이벤트 추가는 반드시 여기)
    jsonl.ts        전문 파일 로그
  harness/          에이전트 코어 — 파이썬 cc_harness 16모듈의 1:1 포팅 (화면을 모름)
    session.ts      루프의 척추 (1턴 사이클)
    realFs.ts       실FS 백엔드 (TS 신규) — World.fs에 꽂히는 Map 파사드
    fixtures/       목 코퍼스 (orderhub 40파일 · 디퍼드 도구 36종)
  ui/               Ink 뷰 — theme(의미 토큰) · primitives(⏺/⎿) · renderers(이벤트→줄) · App(조립)
bin/
  js-code.mjs       전역 명령 런처 (프로젝트 tsx·tsconfig 고정)
```

코어(`harness/`)는 화면을 모르고 `bus.emit()`만 합니다. 뷰(`ui/`)는 이벤트를 구독해 그립니다.
이 분리 덕에 같은 코어를 로그 레벨만 바꿔 관측할 수 있습니다.
