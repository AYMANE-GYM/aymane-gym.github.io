# 오상플레이 리포트 (report.ohsangplay.com)

앱별 익명 사용 기록과 주식 분석 리포트를 한곳에서 보는 비공개 사이트. 휴대폰 먼저, 넓은 화면은 2열.

- `web/` — 화면 (GitHub Pages, report.ohsangplay.com). 빌드 없음.
- `worker/` — 서버 (Cloudflare Worker, api.ohsangplay.com/report)
  - 비밀번호(`REPORT_KEY`)로 모든 API를 막는다.
  - 앱 기록: 앱 서버(Worker)를 서비스 바인딩으로 불러 대신 받아 온다. 앱 기록 비밀번호는 `KEY_<앱>` secret.
  - 주식 리포트: Durable Object(SQLite) 하나에 저장. 목록·검색·종목 거르기·보기·쓰기·고치기·지우기.

## 저장소 Secrets

| 이름 | 값 |
|---|---|
| `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID` | 다른 앱 저장소와 같은 값 |
| `REPORT_KEY` | 리포트 사이트 비밀번호 |
| `KEY_DANGGU` | 오늘도 당구 저장소의 `STATS_KEY`와 같은 값 |

## API (모두 `Authorization: Bearer <REPORT_KEY>`)

| 요청 | 설명 |
|---|---|
| `GET /api/apps` | 연결된 앱 목록 |
| `GET /api/apps/:id/stats?days=14` | 앱 기록 (1~90일) |
| `GET /api/stocks?q=&ticker=&offset=&limit=` | 리포트 목록 (본문 빼고) |
| `GET /api/stocks/:id` | 리포트 하나 |
| `POST /api/stocks` | 쓰기 `{ day, title, tickers, mood, summary, body }` |
| `PUT /api/stocks/:id` | 고치기 (보낸 칸만) |
| `DELETE /api/stocks/:id` | 지우기 |

- `day`: `2026-12-11` (없으면 오늘, 한국 시간) · `tickers`: `"SPYM, QQQM"` 또는 배열 · `mood`: `up`/`flat`/`down`/`""` · `body`: 마크다운

## 앱 기록 형식 (모든 앱 공통)

오늘도 당구와 같은 모양으로 맞추면 기본 화면(기기 수, 실행, 시작·끝, 날짜별 표, 모든 이벤트)이 그대로 나온다.

- 앱 서버: `POST /api/events`로 받아서 날짜별 횟수만 쌓고, `GET /api/stats?days=` (Bearer `STATS_KEY`)로 `{ counts, devices, from, to }`를 돌려준다.
- 공통 이벤트: `open`(실행), `game_start`(시작), `game_end`(끝). 게임이 아닌 앱은 시작·끝 대신 주요 행동을 넣고 `labels`로 이름을 바꾼다.

### 앱 하나 늘리기

1. 앱 저장소에 기록 기능 넣기 (당구의 `worker/src/events.ts`, `stats.ts`를 복사해서 이벤트 이름만 바꾸기)
2. `worker/src/apps.ts`에 `{ id, binding: 'APP_<앱>', key: 'KEY_<앱>' }`
3. `worker/wrangler.toml`에 `[[services]] binding = "APP_<앱>" service = "<앱 Worker 이름>"`
4. `.github/workflows/server.yml`의 env와 `for name in ...` 목록에 `KEY_<앱>`, 저장소 Secret에도 추가
5. `web/js/apps.js`에서 그 앱을 `stats: true`로 바꾸고, 따로 보고 싶은 카드는 `sections`에 추가

## 내 컴퓨터에서 보기

```
cd worker && printf 'REPORT_KEY=test\n' > .dev.vars && npx wrangler dev --port 8787
cd web && python3 -m http.server 8080
# http://127.0.0.1:8080/?api=http://127.0.0.1:8787/report
```
