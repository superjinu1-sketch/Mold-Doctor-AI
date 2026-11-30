// 결과 기록 알림(앱 전용, 2026-11-30 재방문 개선 3a). 추정 다음 날 오전 10시에 기기 안에서만 1회 알린다.
// 푸시 서버·FCM/APNs 키 없음. OS 권한 창은 사용자가 "알림 받기"를 누른 뒤에만 뜬다(앱 시작 시 묻지 않음).
// 알림을 누르면 그 추정 기록을 열고 "04 결과 기록"으로 스크롤한다(components/OutcomeReminderBridge.tsx).
import { isNativeApp } from '@/lib/platform';

export const OPEN_RECORD_SS_KEY = 'molddoctor_open_record';

/** 기록 id(문자열) → 알림 id(양의 32비트 정수). 같은 기록은 늘 같은 id라 중복 예약이 덮어써진다. */
export function reminderId(recordId: string): number {
  let h = 0;
  for (let i = 0; i < recordId.length; i++) h = (h * 31 + recordId.charCodeAt(i)) | 0;
  return (Math.abs(h) % 2_000_000_000) + 1;
}

/** 다음 날 10:00(기기 현지 시각). */
export function nextMorning(from: Date = new Date(), hour = 10): Date {
  const d = new Date(from);
  d.setDate(d.getDate() + 1);
  d.setHours(hour, 0, 0, 0);
  return d;
}

export function remindersSupported(): boolean {
  return isNativeApp();
}

export type ScheduleOutcome = { ok: true; at: Date } | { ok: false; reason: 'denied' | 'error' };

export async function scheduleOutcomeReminder(recordId: string, title: string, body: string): Promise<ScheduleOutcome> {
  try {
    const { LocalNotifications } = await import('@capacitor/local-notifications');
    let perm = await LocalNotifications.checkPermissions();
    if (perm.display !== 'granted') perm = await LocalNotifications.requestPermissions();
    if (perm.display !== 'granted') return { ok: false, reason: 'denied' };
    const at = nextMorning();
    await LocalNotifications.schedule({
      notifications: [{ id: reminderId(recordId), title, body, schedule: { at }, extra: { recordId } }],
    });
    return { ok: true, at };
  } catch {
    return { ok: false, reason: 'error' };
  }
}

export async function cancelOutcomeReminder(recordId: string): Promise<void> {
  if (!isNativeApp() || !recordId) return;
  try {
    const { LocalNotifications } = await import('@capacitor/local-notifications');
    await LocalNotifications.cancel({ notifications: [{ id: reminderId(recordId) }] });
  } catch { /* 예약이 없으면 무시 */ }
}

/** 이미 예약돼 있으면 그 시각, 없으면 null. */
export async function pendingReminderAt(recordId: string): Promise<Date | null> {
  if (!isNativeApp() || !recordId) return null;
  try {
    const { LocalNotifications } = await import('@capacitor/local-notifications');
    const { notifications } = await LocalNotifications.getPending();
    const hit = notifications.find((n) => n.id === reminderId(recordId));
    const at = hit?.schedule?.at;
    return at ? new Date(at) : null;
  } catch { return null; }
}
