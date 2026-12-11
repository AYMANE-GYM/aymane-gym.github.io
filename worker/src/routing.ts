/**
 * 오상플레이 공용 서버 주소(api.ohsangplay.com)에서 이 서버는 /report 아래를 받는다.
 * https://api.ohsangplay.com/report/api/health → /api/health
 */
export const PATH_PREFIX = '/report';

export function stripPathPrefix(pathname: string): string {
  if (pathname === PATH_PREFIX) return '/';
  if (pathname.startsWith(`${PATH_PREFIX}/`)) return pathname.slice(PATH_PREFIX.length);
  return pathname;
}

export function withoutPrefix(request: Request): Request {
  const url = new URL(request.url);
  const path = stripPathPrefix(url.pathname);
  if (path === url.pathname) return request;
  url.pathname = path;
  return new Request(url.toString(), request);
}
