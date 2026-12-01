// 결과 시트를 PNG 한 장으로 만들어 공유(메신저로 반장·동료에게 보내는 용도).
// 공유 시트(navigator.share files)가 되면 그걸 쓰고, 안 되면 파일로 내려받는다.
// html2canvas-pro는 repeating-linear-gradient(주의 빗금)를 못 그려 복제본에서 단색으로 바꾼다.

import { isNativeApp } from '@/lib/platform';
import { shareNativeFile } from '@/lib/nativeFile';

export type ShareImageResult = 'shared' | 'downloaded' | 'cancelled';

/** 웹은 공유 창 또는 내려받기, 앱은 파일을 쓰고 휴대폰 공유 창(@capacitor/share) — 브라우저에서는 항상 가능. */
export function canShareImage(): boolean {
  return typeof window !== 'undefined';
}

export async function shareElementAsImage(
  el: HTMLElement,
  opts: { filename: string; title: string; footer: string },
): Promise<ShareImageResult> {
  const { default: html2canvas } = await import('html2canvas-pro');
  const canvas = await html2canvas(el, {
    scale: 2,
    useCORS: true,
    backgroundColor: null, // 시트 자체가 bg-surface라 배경 지정 불필요(raw hex 회피)
    onclone: (_doc, clone) => {
      clone.querySelectorAll<HTMLElement>('[data-share-skip], button').forEach((n) => { n.style.display = 'none'; });
      clone.querySelectorAll<HTMLElement>('[style*="repeating-linear-gradient"]').forEach((n) => {
        n.style.background = 'var(--warn-border)';
      });
      const foot = clone.ownerDocument.createElement('div');
      foot.textContent = opts.footer;
      foot.style.cssText = 'border-top:1px solid var(--border-strong);padding:8px 14px;font-size:13px;font-weight:700;color:var(--faint);';
      clone.appendChild(foot);
    },
  });
  if (isNativeApp()) {
    // 앱 화면(WebView)에는 다운로드도, 안드로이드는 웹 공유도 없다 → 파일로 쓰고 휴대폰 공유 창.
    const b64 = canvas.toDataURL('image/png').split(',')[1] ?? '';
    const r = await shareNativeFile(b64, opts.filename, opts.title);
    return r === 'shared' ? 'shared' : 'cancelled';
  }
  const blob: Blob | null = await new Promise((r) => canvas.toBlob(r, 'image/png'));
  if (!blob) throw new Error('image encode failed');
  const file = new File([blob], opts.filename, { type: 'image/png' });

  if (typeof navigator.share === 'function' && navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: opts.title });
      return 'shared';
    } catch (e) {
      if ((e as { name?: string })?.name === 'AbortError') return 'cancelled';
      throw e;
    }
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = opts.filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  return 'downloaded';
}
