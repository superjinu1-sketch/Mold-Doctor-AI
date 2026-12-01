#!/usr/bin/env node
// Capacitor 전용 정적 export 빌드 — POST-only API route 7개 + middleware.ts는
// `output: 'export'`를 깨므로, 빌드 동안만 .cap-excluded/로 옆으로 치웠다가 무조건 원위치 복원한다.
import { existsSync, renameSync, mkdirSync, rmdirSync, rmSync, statSync } from 'fs';
import { spawnSync } from 'child_process';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const API_BASE_URL_DEFAULT = 'https://mold-doctor-ai.vercel.app';

const apiSrc = join(root, 'app', 'api');
const apiDest = join(root, '.cap-excluded', 'api');
const middlewareSrc = join(root, 'middleware.ts');
const middlewareDest = join(root, '.cap-excluded', 'middleware.ts');

function restore(movedApi, movedMw) {
  const errors = [];
  if (movedApi) {
    try {
      renameSync(apiDest, apiSrc);
    } catch (e) {
      errors.push(`app/api 복원 실패: ${e.message}`);
    }
  }
  if (movedMw) {
    try {
      renameSync(middlewareDest, middlewareSrc);
    } catch (e) {
      errors.push(`middleware.ts 복원 실패: ${e.message}`);
    }
  }
  if (errors.length > 0) {
    console.error('[build:cap] ⚠ 원위치 복원 실패 — 수동 복원 필요:');
    for (const e of errors) console.error(`  - ${e}`);
    console.error(`  수동 복원: mv ${apiDest} ${apiSrc} && mv ${middlewareDest} ${middlewareSrc}`);
    process.exitCode = 1;
    return false;
  }
  try {
    rmdirSync(join(root, '.cap-excluded'));
  } catch {
    // 비어있지 않거나 이미 없으면 무시 (정리는 선택 사항)
  }
  return true;
}

let movedApi = false;
let movedMw = false;
let buildFailed = false;
try {
  console.log('[build:cap] app/api, middleware.ts 를 .cap-excluded/ 로 이동 (빌드 동안만)...');
  mkdirSync(join(root, '.cap-excluded'), { recursive: true });
  if (existsSync(apiSrc)) { renameSync(apiSrc, apiDest); movedApi = true; }
  if (existsSync(middlewareSrc)) { renameSync(middlewareSrc, middlewareDest); movedMw = true; }

  const result = spawnSync('npx', ['next', 'build'], {
    cwd: root,
    stdio: 'inherit',
    env: {
      ...process.env,
      BUILD_TARGET: 'capacitor',
      NEXT_PUBLIC_API_BASE_URL: process.env.NEXT_PUBLIC_API_BASE_URL || API_BASE_URL_DEFAULT,
    },
  });
  buildFailed = result.status !== 0;
} catch (e) {
  console.error(`[build:cap] 빌드 실행 중 예외: ${e.message}`);
  buildFailed = true;
} finally {
  console.log('[build:cap] app/api, middleware.ts 원위치 복원 중...');
  const restored = restore(movedApi, movedMw);
  if (restored) console.log('[build:cap] 원위치 복원 완료.');
}

if (buildFailed) {
  console.error('[build:cap] next build 실패.');
  process.exit(1);
}

// 앱에서는 쓰지 않는 웹 전용 미디어를 번들에서 뺀다(1.5.5, 다운로드 약 5MB 절감).
// - media/machine-web.* · machine-poster.jpg: 웹 로그아웃 홈(LandingHero)에만 나오고, 앱은 '/'에서 바로 /diagnose로 간다.
// - marketing/: 코드에서 참조하지 않는 외부 게시용 이미지. 웹(public/)에는 그대로 남는다.
// 스토어 배지 SVG(media/*-badge.svg)는 남긴다.
const WEB_ONLY = ['media/machine-web.mp4', 'media/machine-web.webm', 'media/machine-poster.jpg', 'marketing'];
let freed = 0;
for (const rel of WEB_ONLY) {
  const p = join(root, 'out', rel);
  if (!existsSync(p)) continue;
  try {
    const st = statSync(p);
    freed += st.isDirectory() ? 0 : st.size;
    rmSync(p, { recursive: true, force: true });
  } catch (e) {
    console.warn(`[build:cap] ${rel} 제거 실패(무시): ${e.message}`);
  }
}
console.log(`[build:cap] 웹 전용 미디어 제거: ${WEB_ONLY.join(', ')} (파일 ${(freed / 1048576).toFixed(1)}MB + marketing/)`);

const outDir = join(root, 'out');
const outApiDir = join(root, 'out', 'api');
if (!existsSync(outDir)) {
  console.error('[build:cap] out/ 디렉토리가 생성되지 않았습니다.');
  process.exit(1);
}
if (existsSync(outApiDir)) {
  console.error('[build:cap] out/api 가 존재합니다 — export에 API route가 포함됨(예상치 못한 상태).');
  process.exit(1);
}
console.log('[build:cap] 검증 완료: out/ 존재, out/api 부재.');
