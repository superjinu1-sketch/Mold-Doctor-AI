'use client';

// 추정 기록은 "내 설비"(/ledger#history)로 옮겼다(3b, 2026-11-30). 기존 링크 호환용 redirect.
import { useEffect } from 'react';
import { useRouter } from 'next/navigation';

export default function HistoryPage() {
  const router = useRouter();
  useEffect(() => {
    router.replace('/ledger#history');
  }, [router]);
  return <div className="p-8 text-center text-muted">…</div>;
}
