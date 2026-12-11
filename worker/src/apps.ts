/**
 * 분석 기록을 가진 앱 목록 (서버 쪽).
 * 앱 서버(Worker)는 서비스 바인딩으로 바로 부르고, 앱마다 기록 비밀번호는 이 서버의 secret에 둔다.
 *   binding: wrangler.toml [[services]]의 binding 이름
 *   key:     wrangler secret 이름 (앱 서버의 STATS_KEY와 같은 값)
 * 앱을 늘릴 때: 여기 한 줄 + wrangler.toml [[services]] + 저장소 Secret 하나 + web/js/apps.js 한 줄.
 */
export interface AppDef {
  id: string;
  binding: string;
  key: string;
}

export const APPS: AppDef[] = [
  { id: 'danggu', binding: 'APP_DANGGU', key: 'KEY_DANGGU' },
];

export const findApp = (id: string): AppDef | undefined => APPS.find((a) => a.id === id);
