'use client';

// 결과 기록 알림을 눌렀을 때: 그 추정 기록을 결과 화면으로 열고 "04 결과 기록"으로 스크롤한다.
// 앱에서만 동작(웹은 렌더만 하고 아무것도 안 함). 콜드 스타트에서도 플러그인이 이벤트를 붙잡아 두었다가 전달한다.
import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { isNativeApp } from '@/lib/platform';
import { OPEN_RECORD_SS_KEY } from '@/lib/outcomeReminder';

export default function OutcomeReminderBridge() {
  const router = useRouter();
  useEffect(() => {
    if (!isNativeApp()) return;
    let remove: (() => void) | null = null;
    let alive = true;
    (async () => {
      const { LocalNotifications } = await import('@capacitor/local-notifications');
      const handle = await LocalNotifications.addListener('localNotificationActionPerformed', ({ notification }) => {
        const recordId = String((notification.extra as { recordId?: string } | undefined)?.recordId ?? '');
        try {
          const hist = JSON.parse(localStorage.getItem('diagnoseHistory') || '[]') as { id?: string }[];
          const rec = hist.find((h) => String(h?.id) === recordId);
          if (rec) {
            sessionStorage.setItem('molddoctor_restore', JSON.stringify(rec));
            sessionStorage.setItem(OPEN_RECORD_SS_KEY, '1');
            // 앱 홈이 /diagnose라 이미 그 화면이면 router.push는 다시 마운트하지 않아 복원을 못 읽는다 → 새로 연다.
            if (window.location.pathname.startsWith('/diagnose')) window.location.replace(window.location.pathname);
            else router.push('/diagnose');
            return;
          }
        } catch { /* 기록을 못 읽으면 목록으로 */ }
        router.push('/history');
      });
      if (alive) remove = () => { void handle.remove(); };
      else void handle.remove();
    })().catch(() => {});
    return () => { alive = false; remove?.(); };
  }, [router]);
  return null;
}
