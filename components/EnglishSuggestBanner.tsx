'use client';
// 한국어 주소를 연 영어 사용자에게 보이는 한 줄 안내. 화면을 자동으로 영어로 바꾸지 않고 선택하게 한다
// (구글 로봇이 한국어 주소를 영어 본문으로 읽던 문제 대응, 2026-12-03. 규칙은 lib/localeRule.ts).
// 조건: 저장된 언어 선택 없음 + 기기 언어가 한국어 아님 + 웹(네이티브 앱 아님) + 검색에 노출되는 한국어 주소.
import { useEffect, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { useLocale } from '@/contexts/LocaleContext';
import { isNativeApp } from '@/lib/platform';
import { enTwinPath, isKoContentPath, isKoreanDevice } from '@/lib/localeRule';

export default function EnglishSuggestBanner() {
  const { locale, setLocale } = useLocale();
  const pathname = usePathname() || '/';
  const router = useRouter();
  const [eligible, setEligible] = useState(false);
  const [dismissed, setDismissed] = useState(false);

  // 언어를 직접 고르면(저장값 생김) 다시 띄우지 않도록 locale이 바뀔 때마다 다시 본다.
  useEffect(() => {
    try {
      const stored = localStorage.getItem('molddoctor_locale');
      const deviceLang = navigator.languages?.[0] || navigator.language || '';
      setEligible(stored !== 'en' && stored !== 'ko' && !isKoreanDevice(deviceLang) && !isNativeApp());
    } catch {
      setEligible(false);
    }
  }, [locale]);

  if (!eligible || dismissed || locale !== 'ko' || !isKoContentPath(pathname)) return null;

  const viewInEnglish = () => {
    const twin = enTwinPath(pathname);
    setLocale('en');
    if (twin) router.push(twin);
  };

  return (
    <div lang="en" role="region" aria-label="Language" className="bg-brand-tint border-b border-border text-ink">
      <div className="mx-auto max-w-5xl px-4 flex items-center justify-between gap-2">
        <p className="py-2 text-[length:var(--text-body)]">This page is in Korean.</p>
        <div className="flex items-center shrink-0">
          <button
            type="button"
            onClick={viewInEnglish}
            className="min-h-[var(--touch-min)] px-3 text-[length:var(--text-body)] font-semibold text-brand-ink underline underline-offset-2"
          >
            View in English
          </button>
          <button
            type="button"
            onClick={() => setDismissed(true)}
            aria-label="Dismiss"
            className="min-h-[var(--touch-min)] min-w-[var(--touch-min)] flex items-center justify-center text-muted"
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <path d="M6 6l12 12M18 6L6 18" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
            </svg>
          </button>
        </div>
      </div>
    </div>
  );
}
