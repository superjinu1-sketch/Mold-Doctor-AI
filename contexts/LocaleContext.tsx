'use client';
import { createContext, useContext, useState, useEffect, useRef, ReactNode } from 'react';
import { usePathname } from 'next/navigation';
import { ko } from '@/messages/ko';
import { en } from '@/messages/en';
import { initClientObservability } from '@/lib/observability/client';
import { isNativeApp } from '@/lib/platform';
import { initialLocale, isKoContentPath, isKoreanDevice } from '@/lib/localeRule';

export type Locale = 'ko' | 'en';

const MESSAGES: Record<Locale, Record<string, string>> = { ko, en };
const LS_KEY = 'molddoctor_locale';

interface LocaleCtx {
  locale: Locale;
  setLocale: (l: Locale) => void;
  t: (key: string) => string;
}

const LocaleContext = createContext<LocaleCtx>({
  locale: 'ko',
  setLocale: () => {},
  t: (k) => k,
});

export function LocaleProvider({ children }: { children: ReactNode }) {
  const [locale, setLocaleState] = useState<Locale>('ko');
  const pathname = usePathname();

  // 저장된 선택 없이 기기 언어가 한국어가 아닌 웹 방문자(영어 사용자·구글 로봇). 앱 화면으로 넘어갈 때 영어로 바꾸는 데 쓴다.
  const autoEnglishRef = useRef(false);

  useEffect(() => {
    try {
      const stored = localStorage.getItem(LS_KEY);
      const deviceLang = navigator.languages?.[0] || navigator.language || '';
      const native = isNativeApp();
      // 규칙은 lib/localeRule.ts: 저장값 → (검색에 노출되는 한국어 주소면 한국어) → 기기 언어.
      // 감지 결과는 저장하지 않는다(다음 실행 때 재감지되어 OS 언어 변경 추종).
      setLocaleState(initialLocale({ stored, deviceLang, pathname: window.location.pathname, native }));
      autoEnglishRef.current = stored !== 'en' && stored !== 'ko' && !isKoreanDevice(deviceLang);
    } catch {
      setLocaleState('ko'); // 감지 실패(SSR/privacy mode 등) 시 폴백
    }
    initClientObservability();
  }, []);

  // 한국어 주소로 들어온 영어 사용자가 안내 줄을 누르지 않고 앱 화면(/diagnose 등)으로 넘어가면 그때 영어로 바꾼다.
  // 한 번 영어가 되면 이 방문 동안은 유지한다(한국어 주소로 돌아가도 다시 바꾸지 않음). 구글 로봇은 주소마다
  // 새로 렌더링하므로 한국어 주소는 계속 한국어로 본다.
  useEffect(() => {
    if (!autoEnglishRef.current || !pathname) return;
    if (pathname.startsWith('/en') || pathname.startsWith('/ja') || isKoContentPath(pathname)) return;
    setLocaleState(prev => (prev === 'ko' ? 'en' : prev));
  }, [pathname]);

  const setLocale = (l: Locale) => {
    autoEnglishRef.current = false; // 직접 고른 뒤에는 자동 전환하지 않는다
    setLocaleState(l);
    try { localStorage.setItem(LS_KEY, l); } catch {}
  };

  // <html lang> 클라 동기화(en-locale-leftover-fixes-v1 Fix A) — URL이 고정인 비-/en/* 페이지(예:
  // /diagnose)에서 클라 로케일 토글에 따라 <html lang>을 동기화한다. SSR 초기값(ko)은 그대로 둔다
  // — 크롤 기본값 유지, 클라 토글 시점에만 갱신이라 SEO 회귀 없음.
  // /en/*·/ja/* 라우트는 URL 자체가 해당 언어 콘텐츠라 layout.tsx 인라인 스크립트가 이미
  // lang='en'/'ja'를 박아둔다(ja는 ja-notes-axis-v1) — 로케일 토글 상태(예: 사용자가 그 페이지를
  // 보며 토글은 ko로 둔 경우)로 이걸 덮어써 회귀시키지 않는다.
  useEffect(() => {
    if (pathname?.startsWith('/en') || pathname?.startsWith('/ja')) return;
    document.documentElement.lang = locale;
  }, [locale, pathname]);

  // layout.tsx 인라인 스크립트가 영어 사용자에게 붙인 data-locale-pending(첫 화면 한국어 깜빡임 가림)을
  // en 렌더가 커밋된 뒤 해제한다.
  useEffect(() => {
    if (locale === 'en') document.documentElement.removeAttribute('data-locale-pending');
  }, [locale]);

  const t = (key: string): string =>
    MESSAGES[locale][key] ?? MESSAGES['ko'][key] ?? key;

  return (
    <LocaleContext.Provider value={{ locale, setLocale, t }}>
      {children}
    </LocaleContext.Provider>
  );
}

export const useLocale = () => useContext(LocaleContext);
