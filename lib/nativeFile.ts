// 앱(Capacitor)에서 파일 내보내기: 앱 화면(WebView)에는 '다운로드'가 없어 웹 방식(a[download], jsPDF.save)이
// 실패한다(1.5.5 실기기 테스트 'PDF 저장 중 오류'). 앱에서는 파일을 앱 캐시에 쓰고 휴대폰 공유 창을 연다
// → 사용자가 파일 앱·카카오톡·메일 등으로 저장/전송. 웹에서는 이 모듈을 쓰지 않는다(호출부가 isNativeApp으로 분기).
import { isNativeApp } from '@/lib/platform';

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

/** jsPDF 저장: 웹은 기존대로 내려받기, 앱은 공유 창. */
export async function savePdf(pdf: PdfLike, filename: string, title: string): Promise<void> {
  if (!isNativeApp()) {
    pdf.save(filename);
    return;
  }
  const b64 = pdf.output('datauristring').split(',')[1] ?? '';
  await shareNativeFile(b64, filename, title);
}
