# 오상플레이 리포트 (report.ohsangplay.com)

앱별 익명 사용 기록과 주식 분석 리포트를 한곳에서 보는 비공개 사이트. 휴대폰 먼저, 넓은 화면은 2열.

- `web/` — 화면 (GitHub Pages, report.ohsangplay.com). 빌드 없음.
- `worker/` — **리포트 서버** `report-api` (api.ohsangplay.com/report). 데이터 원본은 갖지 않는다.
  - 로그인은 **메일 허용**: 사이트에서 요청 → `LOGIN_EMAIL`로 허용 메일 → 메일 링크에서 [허용]을 누르면 그 기기가 로그인 (60일). 링크를 여는 것만으로는 허용되지 않는다. 메일은 Cloudflare Email Routing(`send_email`)으로 보낸다.
  - `REPORT_KEY`는 비상용·프로그램용 비밀번호 (화면에서는 "비밀번호로 들어가기").
  - 각 서버의 데이터를 받아 화면에 보여 준다 (서비스 바인딩).
  - 매일 새벽 4시(한국 시간)에 백업을 받아 자기 저장소에 둔다. 예약은 GitHub Actions `backup.yml`이 `POST /api/backups/run`을 부르는 방식 (Cloudflare 무료 플랜 cron 5개 제한 때문).
    - 앱 기록: 날짜별로 계속 보관 (처음엔 앱 서버가 주는 90일, 그 뒤로 매일 최근 3일 다시 받기). 이미 내용이 있는 날을 빈 내용으로 덮지 않는다.
    - 주식 리포트: 전체를 하루 한 벌, 최근 90벌.
  - 앱 서버가 응답하지 않으면 앱 분석 화면에 백업을 대신 보여 준다.
  - 백업 화면에서 지금 백업, JSON 내려받기, 주식 리포트 복원(지금 있는 것은 두고 백업 내용으로 되살리기).
- `ohsangplay-worker/` — **오상플레이 공용 서버** `ohsangplay-api` (ohsangplay.com/api). 주식 리포트 원본을 저장한다 (Durable Object SQLite).
  - 주식 리포트 요청에는 `STOCK_KEY`가 필요하다. 아침 브리핑을 자동으로 올릴 때도 여기에 바로 보내면 된다.
  - `ohsangplay.com/api/…`로 바로 부르려면 Cloudflare DNS의 ohsangplay.com 레코드가 프록시(주황 구름)여야 한다. 리포트 서버는 서비스 바인딩이라 DNS와 상관없다.
  - 나중에 홈페이지에 필요한 기능이 생기면 여기에 경로를 늘린다.
- 앱 서버(예: 당구 `danggu-api`)는 지금처럼 자기 기록을 자기가 갖는다. 리포트 서버는 읽기만 한다.

## 저장소 Secrets

| 이름 | 값 |
|---|---|
| `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID` | 다른 앱 저장소와 같은 값 |
| `REPORT_KEY` | 비상용·프로그램용 비밀번호 |
| `LOGIN_EMAIL` | 로그인 허용 메일을 받을 주소 (Email Routing 대상 주소로 인증해 둔 것) |
| `STOCK_KEY` | 주식 리포트 비밀번호 (공용 서버와 리포트 서버에 같이 들어간다) |
| `KEY_DANGGU` | 오늘도 당구 저장소의 `STATS_KEY`와 같은 값 |

배포 순서: 오상플레이 공용 서버 → 리포트 서버 (workflow가 알아서 한다).

## 메일 보내기 준비 (Cloudflare)

1. ohsangplay.com → Email → Email Routing 켜기 (MX·SPF 레코드가 추가된다)
2. Destination addresses에 `LOGIN_EMAIL` 주소를 넣고 받은 메일에서 인증
3. 보내는 주소는 `report@ohsangplay.com` (`worker/wrangler.toml`의 `MAIL_FROM`)

## 리포트 서버 API (로그인한 기기 토큰 또는 `REPORT_KEY`를 `Authorization: Bearer`로)

| 요청 | 설명 |
|---|---|
| `POST /api/login/request` | 로그인 요청 메일 보내기 (로그인 전) → `{ id, poll }` |
| `GET /api/login/status?id=&poll=` | 허용됐는지 묻기 → 허용되면 `{ status: 'approved', token }` |
| `POST /api/logout` | 이 기기 로그아웃 |
| `GET /api/sessions`, `DELETE /api/sessions/:id`, `POST /api/sessions/revoke-others` | 로그인한 기기 |


| 요청 | 설명 |
|---|---|
| `GET /api/apps` | 연결된 앱 목록 |
| `GET /api/apps/:id/stats?days=14` | 앱 기록 (1~90일). 앱 서버가 안 되면 백업 (`backup: true`) |
| `GET /api/backups` | 백업 현황·최근 실행 |
| `POST /api/backups/run` | 지금 백업 |
| `GET /api/backups/apps/:id` | 앱 기록 백업 전체 JSON |
| `GET /api/backups/stocks/:day` | 그날 주식 리포트 백업 JSON |
| `POST /api/backups/stocks/:day/restore` | 그날 백업으로 복원 `{ replace: false }` |
| `GET /api/stocks?q=&ticker=&offset=&limit=` | 리포트 목록 (본문 빼고) |
| `GET /api/stocks/:id` | 리포트 하나 |
| `POST /api/stocks` | 쓰기 `{ day, title, tickers, mood, summary, body }` |
| `PUT /api/stocks/:id` | 고치기 (보낸 칸만) |
| `DELETE /api/stocks/:id` | 지우기 |

`/api/stocks…`는 리포트 서버가 공용 서버로 그대로 넘긴다. 공용 서버에 바로 보낼 때는 `https://ohsangplay.com/api/stocks…`에 `Bearer <STOCK_KEY>`. 공용 서버에만 `GET /api/stocks/export`(전체), `POST /api/stocks/import`(복원)가 더 있다.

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
cd ohsangplay-worker && printf 'STOCK_KEY=s\n' > .dev.vars && npx wrangler dev --port 8789
cd worker && printf 'REPORT_KEY=test\nSTOCK_KEY=s\nLOGIN_EMAIL=me@example.com\nMAIL_DEV=1\nPUBLIC_API=http://127.0.0.1:8787/report\n' > .dev.vars && npx wrangler dev --port 8787 --test-scheduled
cd web && python3 -m http.server 8080
# http://127.0.0.1:8080/?api=http://127.0.0.1:8787/report  (MAIL_DEV=1이면 허용 링크가 wrangler 로그에 찍힌다)
```
