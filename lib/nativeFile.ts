// 앱(Capacitor)에서 파일 내보내기. iOS 앱 화면(WKWebView)에는 '다운로드'가 없어 웹 방식(jsPDF.save)이 실패한다
// (1.5.5 iPhone 테스트 'PDF 저장 중 오류'). 그때는 파일을 앱 캐시에 쓰고 휴대폰 공유 창을 연다
// → 파일 앱·카카오톡·메일 등으로 저장/전송. 이미지 공유는 안드로이드 WebView에 웹 공유가 없어 앱 전체가 이 길을 쓴다.
import { isIosApp } from '@/lib/platform';

export type NativeShareResult = 'shared' | 'cancelled';

/** base64(데이터 URI 접두사 없이) → 캐시 파일 → 공유 창. */
export async function shareNativeFile(base64: string, filename: string, title: string): Promise<NativeShareResult> {
  const { Filesystem, Directory } = await import('@capacitor/filesystem');
  const { Share } = await import('@capacitor/share');
  const safeName = filename.replace(/[^\w.\-가-힣]/g, '_');
  const { uri } = await Filesystem.writeFile({ path: safeName, data: base64, directory: Directory.Cache });
  try {
    await Share.share({ title, files: [uri], dialogTitle: title });
    return 'shared';
  } catch (e) {
    // 사용자가 공유 창을 닫으면 플러그인이 'Share canceled'로 거절한다 → 오류가 아니다.
    if (/cancel/i.test(String((e as { message?: string })?.message ?? e))) return 'cancelled';
    throw e;
  }
}

interface PdfLike {
  save: (filename: string) => unknown;
  output: (type: 'datauristring') => string;
}

/**
 * jsPDF 저장: 웹·안드로이드 앱은 기존대로 저장(안드로이드 실기기에서 정상 확인, 12/1),
 * iOS 앱은 WKWebView에 다운로드가 없어 실패하므로 공유 창으로 보낸다.
 */
export async function savePdf(pdf: PdfLike, filename: string, title: string): Promise<void> {
  if (!isIosApp()) {
    pdf.save(filename);
    return;
  }
  const b64 = pdf.output('datauristring').split(',')[1] ?? '';
  await shareNativeFile(b64, filename, title);
}
