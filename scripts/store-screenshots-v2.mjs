// scripts/store-screenshots-v2.mjs — 스토어 스크린샷 1.5.5 (리노베이션 화면).
// 실행: node scripts/store-screenshots-v2.mjs [--locale=ko|en|all] [--base=https://molddoctor.jinsimlabs.com]
//
// 로그인 자격을 쓰지 않는다. 로그인 화면(4·5)은 이 헤드리스 브라우저 안에서만 가짜 세션을 넣고,
// Supabase로 가는 요청을 전부 가로채 예시 데이터로 응답한다 → 실제 DB에는 아무 요청도 닿지 않는다.
// 1~3은 비로그인 '예시로 해보기'(서버가 고정 예시 결과를 돌려줌, AI 호출·크레딧 없음).
//
// 출력(store-assets/는 .gitignore): store-assets/v1.5.5/<ios|play>/<ko|en>/{raw,captioned}/0N-*.png
//   ios  1320×2868 (6.9", 440×956 @3x)   play 1080×2160 (400×800 @2.7x, Play 2:1 비율 제한)
import { chromium } from 'playwright';
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';

const arg = (k, d) => (process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=').slice(1).join('=') ?? d);
const BASE = arg('base', 'https://molddoctor.jinsimlabs.com');
const LOCALES = arg('locale', 'all') === 'all' ? ['ko', 'en'] : [arg('locale', 'ko')];
const OUT = path.join(process.cwd(), 'store-assets', 'v1.5.5');
const SIZES = {
  ios: { viewport: { width: 440, height: 956 }, dpr: 3, caption: 168 },
  // Play는 긴 변이 짧은 변의 2배까지 → 1080×2160(2:1). 400×800 @2.7
  play: { viewport: { width: 400, height: 800 }, dpr: 2.7, caption: 140 },
};
const log = (m) => console.log(`[shots] ${m}`);

// ── 예시 데이터(가짜 계정 전용) ─────────────────────────────────────────
const UID = '00000000-0000-4000-8000-00000000de00';
const iso = (daysAgo) => new Date(Date.now() - daysAgo * 864e5).toISOString();
const DATA = {
  ko: {
    machines: [
      { name: '3호기 (180톤)', resin: 'PA66', mold: '커버 A', settings: { nozzleTemp: '285', moldTempFixed: '80', injPressure1: '120', holdPressure: '70', injSpeed1: '55', holdTime: '6', coolTime: '15', cushion: '5' } },
      { name: '5호기 (220톤)', resin: 'PC', mold: '렌즈 홀더', settings: { nozzleTemp: '300', moldTempFixed: '90', injPressure1: '140', holdPressure: '85', injSpeed1: '45', holdTime: '8', coolTime: '20', cushion: '6' } },
      { name: '7호기 (110톤)', resin: 'PP', mold: '브래킷', settings: { nozzleTemp: '230', moldTempFixed: '40', injPressure1: '100', holdPressure: '60', injSpeed1: '60', holdTime: '5', coolTime: '14', cushion: '4' } },
    ],
    records: [
      { resin: 'PA66', defect: { ko: '은줄 (Silver Streak)', en: 'Silver Streak' }, days: 2 },
      { resin: 'PC', defect: { ko: '기포 (Void/Bubble)', en: 'Void/Bubble' }, days: 9 },
      { resin: 'PP', defect: { ko: '싱크마크 (Sink Mark)', en: 'Sink Mark' }, days: 16 },
    ],
    caption: [
      ['사진 한 장, 셋팅값 몇 칸이면', '불량 원인 추정 시작'],
      ['지금 바꿀 조건을', '눈금으로 한눈에'],
      ['어느 공정에서, 왜 생겼는지', '원인 후보까지 한 장에'],
      ['지난 조건 그대로', '한 번에 다시 시작'],
      ['설비별 작업표준과', '추정 기록이 쌓입니다'],
    ],
  },
  en: {
    machines: [
      { name: 'Press 3 (180 t)', resin: 'PA66', mold: 'Cover A', settings: { nozzleTemp: '285', moldTempFixed: '80', injPressure1: '120', holdPressure: '70', injSpeed1: '55', holdTime: '6', coolTime: '15', cushion: '5' } },
      { name: 'Press 5 (220 t)', resin: 'PC', mold: 'Lens holder', settings: { nozzleTemp: '300', moldTempFixed: '90', injPressure1: '140', holdPressure: '85', injSpeed1: '45', holdTime: '8', coolTime: '20', cushion: '6' } },
      { name: 'Press 7 (110 t)', resin: 'PP', mold: 'Bracket', settings: { nozzleTemp: '230', moldTempFixed: '40', injPressure1: '100', holdPressure: '60', injSpeed1: '60', holdTime: '5', coolTime: '14', cushion: '4' } },
    ],
    records: null, // ko와 같은 기록을 쓴다
    caption: [
      ['One photo, a few settings', 'and the estimate starts'],
      ['What to change now,', 'shown on a gauge'],
      ['Where it starts and why,', 'on one sheet'],
      ['Start again from', 'earlier settings'],
      ['Standards and history,', 'kept per machine'],
    ],
  },
};

function mockRows(locale) {
  const d = DATA[locale];
  const machines = d.machines.map((m, i) => ({ id: `00000000-0000-4000-8000-00000000000${i + 1}`, user_id: UID, name: m.name, memo: null, sort: i, created_at: iso(30 + i), updated_at: iso(3 + i * 4) }));
  const standards = d.machines.map((m, i) => ({
    id: `00000000-0000-4000-8000-0000000001${i + 1}0`, user_id: UID, machine_id: machines[i].id,
    mold_name: m.mold, item_name: null, resin: m.resin, settings: { pressureUnit: 'bar', ...m.settings },
    memo: null, photo_path: null, photo_thumb: null, created_at: iso(3 + i * 4),
  }));
  const recs = (d.records ?? DATA.ko.records).map((r, i) => {
    const m = DATA.ko.machines.find((x) => x.resin === r.resin) ?? DATA.ko.machines[0];
    const settings = { pressureUnit: 'bar', ...m.settings };
    return {
      client_id: `store-demo-${i + 1}`, created_at: iso(r.days), defect_type: r.defect, summary: `${r.resin} ${r.defect.en}`,
      before_resin: r.resin, before_settings: settings, resolved: 'solved', resolved_at: iso(r.days - 1),
      before_input: { defectType: r.defect.ko, resinInfo: { resinType: r.resin }, settings, advSettings: {}, tempUnit: 'C', moldInfo: {}, productInfo: {} },
      severity: 'medium', causes: [{ rank: 1, category: '원재료', description: r.defect.ko, probability: 60 }], recommendations: [],
    };
  });
  return { machines, standards, recs };
}

// 이 브라우저의 Supabase 요청은 모두 여기서 끝난다(실제 서버로 가지 않음).
async function mockSupabase(context, locale) {
  const { machines, standards, recs } = mockRows(locale);
  const user = { id: UID, aud: 'authenticated', role: 'authenticated', email: 'demo@example.com', created_at: '2026-01-01T00:00:00Z', app_metadata: {}, user_metadata: {} };
  await context.route(/https:\/\/[a-z0-9]+\.supabase\.co\/.*/, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const single = (req.headers()['accept'] || '').includes('vnd.pgrst.object');
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (url.pathname.startsWith('/auth/v1/user')) return json(user);
    if (req.method() !== 'GET') return json([], 201);
    const table = url.pathname.replace('/rest/v1/', '');
    const rows = table === 'user_credits' ? [{ credit_balance: 12 }]
      : table === 'machines' ? machines
      : table === 'current_condition_standards' ? standards
      : table === 'diagnosis_records' ? recs
      : [];
    return json(single ? rows[0] ?? null : rows);
  });
  return { user, recs };
}

async function fakeSession(context, user, recs, locale) {
  const exp = Math.floor(Date.now() / 1000) + 86400;
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const tok = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: user.id, exp, role: 'authenticated' })}.store-demo`;
  const local = recs.map((r) => ({ id: r.client_id, timestamp: r.created_at, defect_type: r.defect_type, summary: r.summary, beforeResin: r.before_resin, beforeSettings: r.before_settings, beforeInput: r.before_input, resolved: 'solved', resolvedAt: r.resolved_at }));
  await context.addInitScript(([local, locale, uid]) => {
    localStorage.setItem('molddoctor_locale', locale);
    localStorage.setItem('diagnoseHistory', JSON.stringify(local));
    localStorage.setItem('historyMigratedV1', JSON.stringify({ [uid]: true }));
  }, [local, locale, UID]);
  return { tok, exp, user };
}

async function shot(page, file) {
  await mkdir(path.dirname(file), { recursive: true });
  await page.screenshot({ path: file });
  log(path.relative(process.cwd(), file));
}

async function settle(page, ms = 900) {
  await page.waitForLoadState('networkidle').catch(() => {});
  await page.waitForTimeout(ms);
}

async function rawShots(browser, size, locale) {
  const S = SIZES[size];
  const dir = path.join(OUT, size, locale, 'raw');
  const ctxOpts = { viewport: S.viewport, deviceScaleFactor: S.dpr, isMobile: true, hasTouch: true, locale: locale === 'ko' ? 'ko-KR' : 'en-US' };

  // 1~3: 비로그인 예시
  {
    const ctx = await browser.newContext(ctxOpts);
    await ctx.addInitScript((l) => localStorage.setItem('molddoctor_locale', l), locale);
    const page = await ctx.newPage();
    await page.goto(`${BASE}/diagnose`, { waitUntil: 'networkidle' });
    await settle(page);
    await page.getByRole('button', { name: locale === 'ko' ? '예시로 해보기 ›' : 'Try the example ›' }).click();
    await settle(page, 1200);
    await page.evaluate(() => window.scrollTo(0, 0));
    await shot(page, path.join(dir, '01-input.png'));
    await page.getByRole('button', { name: locale === 'ko' ? 'AI 추정 시작' : 'Start AI Estimate' }).click();
    await page.waitForSelector(`text=${locale === 'ko' ? '가장 유력한 원인' : 'Most likely cause'}`, { timeout: 60000 });
    await settle(page, 1500);
    const toSheet = async (text, offset) => page.evaluate(([t, o]) => {
      const el = [...document.querySelectorAll('div,span')].find((e) => e.textContent?.trim() === t);
      if (!el) return false;
      const y = el.getBoundingClientRect().top + window.scrollY - o;
      window.scrollTo(0, y);
      return true;
    }, [text, offset]);
    // 결과 시트 머리(불량명 메타 줄)부터
    await page.evaluate(() => {
      const sheet = [...document.querySelectorAll('div')].find((d) => d.className?.includes?.('rounded-[6px]') && /가장 유력한 원인|Most likely cause/.test(d.innerText || ''));
      if (sheet) window.scrollTo(0, sheet.getBoundingClientRect().top + window.scrollY - 64);
    });
    if (size === 'play') await toSheet(locale === 'ko' ? '지금 할 일' : 'Do now', 230); // 짧은 화면: 결론 줄 + 눈금이 보이게
    await page.waitForTimeout(400);
    await shot(page, path.join(dir, '02-result-gauges.png'));
    await toSheet(locale === 'ko' ? '어디서 생겼나' : 'Where it starts', 100);
    await page.waitForTimeout(400);
    await shot(page, path.join(dir, '03-result-causes.png'));
    await ctx.close();
  }

  // 4~5: 가짜 계정(이 브라우저 안에서만)
  {
    const ctx = await browser.newContext(ctxOpts);
    const { user, recs } = await mockSupabase(ctx, locale);
    const { tok, exp } = await fakeSession(ctx, user, recs, locale);
    const page = await ctx.newPage();
    await page.goto(`${BASE}/diagnose`, { waitUntil: 'domcontentloaded' });
    // 사이트 번들에서 Supabase 프로젝트 이름을 찾아 세션 키(sb-<ref>-auth-token)에 가짜 세션을 넣고 다시 연다.
    const ref = await page.evaluate(async () => {
      for (const s of [...document.scripts].map((x) => x.src).filter(Boolean)) {
        try { const t = await (await fetch(s)).text(); const m = t.match(/https:\/\/([a-z0-9]{20})\.supabase\.co/); if (m) return m[1]; } catch { /* next */ }
      }
      return null;
    });
    if (!ref) throw new Error('Supabase project ref not found in bundle');
    await page.evaluate(([ref, tok, exp, user]) => {
      localStorage.setItem(`sb-${ref}-auth-token`, JSON.stringify({ access_token: tok, token_type: 'bearer', expires_in: 86400, expires_at: exp, refresh_token: 'store-demo', user }));
    }, [ref, tok, exp, user]);
    await page.goto(`${BASE}/diagnose`, { waitUntil: 'networkidle' });
    await settle(page, 1500);
    await page.evaluate(() => window.scrollTo(0, 0));
    await shot(page, path.join(dir, '04-earlier-settings.png'));
    await page.goto(`${BASE}/ledger`, { waitUntil: 'networkidle' });
    await settle(page, 1500);
    await page.evaluate(() => window.scrollTo(0, 0));
    await shot(page, path.join(dir, '05-my-machines.png'));
    await ctx.close();
  }
}

// 캡션 프레임: 위에 두 줄 문구, 아래에 화면(둥근 테두리, 아래쪽은 잘림).
async function captioned(browser, size, locale) {
  const S = SIZES[size];
  const { width, height } = S.viewport;
  const rawDir = path.join(OUT, size, locale, 'raw');
  const outDir = path.join(OUT, size, locale, 'captioned');
  await mkdir(outDir, { recursive: true });
  const files = ['01-input', '02-result-gauges', '03-result-causes', '04-earlier-settings', '05-my-machines'];
  const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: S.dpr });
  const page = await ctx.newPage();
  for (let i = 0; i < files.length; i++) {
    const img = (await readFile(path.join(rawDir, `${files[i]}.png`))).toString('base64');
    const [l1, l2] = DATA[locale].caption[i];
    const pad = size === 'ios' ? 28 : 22;
    const fs = size === 'ios' ? 31 : 24;
    const shotW = width - pad * 2;
    await page.setContent(`<!doctype html><html><head><meta charset="utf-8"><style>
      :root{--canvas:#F4F5F7;--ink:#14171C;--brand:#1E5FA5;--border-strong:#D0D5DD}
      *{margin:0;box-sizing:border-box}
      body{width:${width}px;height:${height}px;overflow:hidden;background:var(--canvas);font-family:"Apple SD Gothic Neo","Pretendard",-apple-system,system-ui,sans-serif}
      .cap{height:${S.caption}px;padding:0 ${pad}px;display:flex;flex-direction:column;justify-content:center}
      .cap b{display:block;font-size:${fs}px;line-height:1.25;font-weight:900;color:var(--ink);letter-spacing:-.02em}
      .cap b+b{color:var(--brand)}
      .bar{width:36px;height:5px;background:var(--brand);border-radius:2px;margin-bottom:${size === 'ios' ? 14 : 10}px}
      .shot{margin:0 ${pad}px;width:${shotW}px;height:${height - S.caption}px;border:1.5px solid var(--border-strong);border-bottom:none;border-radius:22px 22px 0 0;overflow:hidden;background:#fff}
      .shot img{width:100%;display:block}
    </style></head><body><div class="cap"><div class="bar"></div><b>${l1}</b><b>${l2}</b></div><div class="shot"><img src="data:image/png;base64,${img}"></div></body></html>`);
    await page.waitForTimeout(150);
    await page.screenshot({ path: path.join(outDir, `${files[i]}.png`) });
    log(path.relative(process.cwd(), path.join(outDir, `${files[i]}.png`)));
  }
  await ctx.close();
}

const browser = await chromium.launch({ channel: 'chrome', headless: true });
try {
  for (const locale of LOCALES) {
    for (const size of Object.keys(SIZES)) {
      await rawShots(browser, size, locale);
      await captioned(browser, size, locale);
    }
  }
} finally {
  await browser.close();
}
