// "지난 조건으로 시작" — 재방문 사용자가 같은 설비·금형 조건을 다시 치지 않게 하는 출처 정리.
// 출처 2가지: 최근 추정 기록(beforeInput)과 작업표준 저장소의 설비별 현행 표준.
// 불량 유형·증상·사진은 매번 다르므로 옮기지 않는다(수지·셋팅·금형/제품만).
// 순수 함수만 둔다(node --test 대상). 화면 적용은 app/diagnose/page.tsx의 applyReuse.

export const REUSE_SS_KEY = 'molddoctor_reuse_inputs';

export interface ReusableInput {
  resinType?: string;
  resinInfo?: Record<string, string>;
  settings?: Record<string, string>;
  advSettings?: Record<string, string>;
  tempUnit?: 'C' | 'F';
  moldInfo?: Record<string, string>;
  productInfo?: Record<string, string>;
}

export interface ReuseSource {
  id: string;
  kind: 'recent' | 'machine';
  /** 칩 첫 줄: 설비명 또는 수지 */
  title: string;
  /** 칩 둘째 줄: 수지·불량·날짜 등 */
  sub: string;
  input: ReusableInput;
  /** 채워질 셋팅 칸 수 */
  filled: number;
}

type Rec = Record<string, unknown>;
const str = (v: unknown) => (typeof v === 'string' ? v : '');

function pickStrings(o: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!o || typeof o !== 'object') return out;
  for (const [k, v] of Object.entries(o as Rec)) {
    if (typeof v === 'string' && v.trim() !== '') out[k] = v;
  }
  return out;
}

function countFilled(s?: Record<string, string>, a?: Record<string, string>): number {
  const n = (o?: Record<string, string>) =>
    Object.entries(o ?? {}).filter(([k, v]) => k !== 'pressureUnit' && k !== 'tempUnit' && v && v !== '없음').length;
  return n(s) + n(a);
}

function shortDate(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : `${d.getMonth() + 1}/${d.getDate()}`;
}

/** 추정 기록 1건 → 다시 쓸 입력. 수지가 없으면 null. */
export function inputFromRecord(rec: Rec): ReusableInput | null {
  const bi = (rec.beforeInput ?? null) as Rec | null;
  const ri = pickStrings(bi?.resinInfo);
  const resinType = ri.resinType || str(rec.beforeResin);
  if (!resinType) return null;
  const settings = pickStrings(bi?.settings ?? rec.beforeSettings);
  const advSettings = pickStrings(bi?.advSettings);
  const tu = str(bi?.tempUnit);
  return {
    resinType,
    resinInfo: ri,
    settings,
    advSettings,
    tempUnit: tu === 'F' ? 'F' : tu === 'C' ? 'C' : undefined,
    moldInfo: pickStrings(bi?.moldInfo),
    productInfo: pickStrings(bi?.productInfo),
  };
}

function signature(i: ReusableInput): string {
  const sort = (o?: Record<string, string>) => JSON.stringify(Object.entries(o ?? {}).sort());
  return [i.resinType, sort(i.settings), sort(i.advSettings), sort(i.moldInfo)].join('|');
}

/**
 * 최근 기록에서 서로 다른 조건 최대 `max`개. 예시(데모) 기록·수지 없는 기록·셋팅이 하나도 없는 기록은 뺀다
 * (수지 칩은 이미 폼에 있으므로 셋팅 없는 기록은 칩으로 줄 게 없다).
 */
export function recentSources(records: Rec[], locale: string, opts: { max?: number; demoSummaries?: string[] } = {}): ReuseSource[] {
  const max = opts.max ?? 3;
  const demo = new Set(opts.demoSummaries ?? []);
  const seen = new Set<string>();
  const out: ReuseSource[] = [];
  for (const r of records) {
    if (out.length >= max) break;
    if (r.is_demo || (typeof r.summary === 'string' && demo.has(r.summary))) continue;
    const input = inputFromRecord(r);
    if (!input) continue;
    const filled = countFilled(input.settings, input.advSettings);
    if (filled === 0) continue;
    const sig = signature(input);
    if (seen.has(sig)) continue;
    seen.add(sig);
    const dt = (r.defect_type ?? {}) as { ko?: string; en?: string };
    const defect = locale === 'en' ? (dt.en || dt.ko || '') : (dt.ko || dt.en || '');
    out.push({
      id: `r:${str(r.id)}`,
      kind: 'recent',
      title: input.resinType!.replace(/\s*\(.*\)\s*$/, ''),
      sub: [defect.replace(/\s*\(.*\)\s*$/, ''), shortDate(str(r.timestamp))].filter(Boolean).join(' · '),
      input,
      filled,
    });
  }
  return out;
}

export interface MachineCurrentLike {
  id: string;
  name: string;
  current: { resin: string | null; mold_name: string | null; item_name: string | null; settings: Record<string, string> | null } | null;
}

/** 작업표준 저장소의 설비별 현행 표준 → 출처. 표준이 없는 설비는 뺀다. */
export function machineSources(machines: MachineCurrentLike[], advKeys: readonly string[], max = 4): ReuseSource[] {
  const adv = new Set(advKeys);
  const out: ReuseSource[] = [];
  for (const m of machines) {
    if (out.length >= max) break;
    const c = m.current;
    if (!c) continue;
    const all = pickStrings(c.settings);
    const settings: Record<string, string> = {};
    const advSettings: Record<string, string> = {};
    // 작업표준은 온도 단위를 셋팅 안(tempUnit)에 둔다. 셋팅 칸이 아니므로 따로 꺼낸다(없으면 °C).
    const tempUnit: 'C' | 'F' = all.tempUnit === 'F' ? 'F' : 'C';
    delete all.tempUnit;
    for (const [k, v] of Object.entries(all)) (adv.has(k) ? advSettings : settings)[k] = v;
    const filled = countFilled(settings, advSettings);
    if (!c.resin && filled === 0) continue;
    out.push({
      id: `m:${m.id}`,
      kind: 'machine',
      title: m.name,
      sub: [c.resin?.replace(/\s*\(.*\)\s*$/, ''), c.mold_name, c.item_name].filter(Boolean).join(' · '),
      input: { resinType: c.resin ?? undefined, settings, advSettings, tempUnit },
      filled,
    });
  }
  return out;
}
