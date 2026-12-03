// 첫 화면 언어 규칙. 2026-12-03 구글 색인 급감 대응으로 분리.
// 이전에는 모든 주소에서 브라우저 언어가 한국어가 아니면 영어로 바꿔 그렸다(7/22). 구글 로봇은 en-US로
// 렌더링하므로 한국어 주소(제목·표준 주소는 한국어)가 영어 본문으로 보였고, /en 페이지와 중복으로 읽힐 수 있었다.
// 지금 규칙: 검색에 노출되는 한국어 주소는 브라우저 언어와 무관하게 한국어로 연다(저장된 선택이 있으면 그 선택).
// 영어 사용자는 안내 줄(EnglishSuggestBanner)로 영어 주소로 보낸다. 앱 화면(/diagnose 등)과 네이티브 앱은 이전처럼 기기 언어.
export type LocaleCode = 'ko' | 'en';

const strip = (pathname: string) => pathname.replace(/\/+$/, '') || '/';

/** 사이트맵에 실리는 한국어 주소(홈·가이드·노트·수지·도구·요금·약관). */
export function isKoContentPath(pathname: string): boolean {
  const p = strip(pathname);
  return p === '/' || /^\/(guide|notes|resins|tools|pricing|privacy|terms)(\/|$)/.test(p);
}

/** 같은 내용의 영어 주소(/en/...)가 있는 한국어 주소면 그 주소, 없으면 null. */
export function enTwinPath(pathname: string): string | null {
  const p = strip(pathname);
  return /^\/(guide|notes|resins)(\/|$)/.test(p) ? `/en${p}` : null;
}

export const isKoreanDevice = (deviceLang: string) => deviceLang.toLowerCase().startsWith('ko');

/** 첫 로드 때의 화면 언어. stored = 사용자가 직접 고른 값(localStorage). */
export function initialLocale(o: { stored: string | null; deviceLang: string; pathname: string; native: boolean }): LocaleCode {
  if (o.stored === 'en' || o.stored === 'ko') return o.stored;
  if (!o.native && isKoContentPath(o.pathname)) return 'ko';
  return isKoreanDevice(o.deviceLang) ? 'ko' : 'en';
}
