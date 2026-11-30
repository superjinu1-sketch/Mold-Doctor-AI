// 가입 경로 태그(?ref=x, threads, blog …). 제3자 트래커 없이 1st-party로만 기록한다.
// 1) 첫 방문 시 ?ref= (없으면 utm_source)를 localStorage에 first-touch로 저장
// 2) 로그인 후, 저장 시점 이후에 생성된 계정이면 auth user_metadata.ref에 1회 기록
//    (기존 회원이 링크로 재방문한 경우는 가입 경로가 아니므로 기록하지 않고 비운다)
// 확인: Supabase SQL — select raw_user_meta_data->>'ref' as ref, count(*) from auth.users group by 1;
import type { User } from '@supabase/supabase-js';

const KEY = 'md_signup_ref_v1';
const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000; // 30일 지난 태그는 버림

interface StoredRef { ref: string; at: number; path: string }

export function sanitizeRef(raw: string | null | undefined): string | null {
  const v = (raw ?? '').trim().toLowerCase();
  return /^[a-z0-9][a-z0-9._-]{0,31}$/.test(v) ? v : null;
}

function read(): StoredRef | null {
  try {
    const s = localStorage.getItem(KEY);
    if (!s) return null;
    const o = JSON.parse(s) as StoredRef;
    if (!o?.ref || typeof o.at !== 'number' || Date.now() - o.at > MAX_AGE_MS) {
      localStorage.removeItem(KEY);
      return null;
    }
    return o;
  } catch { return null; }
}

/** 첫 방문 태그 저장(first-touch). 이미 유효한 태그가 있으면 덮어쓰지 않는다. */
export function captureSignupRef(): void {
  if (typeof window === 'undefined') return;
  try {
    const q = new URLSearchParams(window.location.search);
    const ref = sanitizeRef(q.get('ref')) ?? sanitizeRef(q.get('utm_source'));
    if (!ref || read()) return;
    localStorage.setItem(KEY, JSON.stringify({ ref, at: Date.now(), path: window.location.pathname.slice(0, 80) }));
  } catch { /* storage 차단 — 무시 */ }
}

/** 로그인 직후 호출. 새 가입자면 metadata에 1회 기록, 아니면 태그만 비운다. */
export async function syncSignupRef(user: User): Promise<void> {
  const stored = read();
  if (!stored) return;
  const meta = (user.user_metadata ?? {}) as Record<string, unknown>;
  const created = Date.parse(user.created_at ?? '');
  const clear = () => { try { localStorage.removeItem(KEY); } catch { /* ignore */ } };
  if (meta.ref || !Number.isFinite(created) || created < stored.at - 60_000) { clear(); return; }
  const { supabase } = await import('@/lib/supabase/client'); // 동적 import: 순수 함수 테스트가 클라이언트를 안 끌어오게
  const { error } = await supabase.auth.updateUser({ data: { ref: stored.ref, ref_path: stored.path } });
  if (!error) clear();
}
