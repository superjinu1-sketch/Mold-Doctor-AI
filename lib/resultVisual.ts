// 결과 화면 시각화(조건표 시트)용 순수 함수. AI가 이미 돌려주는 문자열(현재값·권장값·주의 문구)에서
// 숫자를 읽어 눈금자(gauge)를 만든다. 읽을 수 없는 값이면 null을 돌려 화면이 글 카드로 대체한다.
// AI 지시문·KB는 건드리지 않는다(2026-11-30 결과 화면 시각화, _mandates/app-simplify-renovation-v1.md 1c).

export interface ParsedValue {
  lo: number;
  hi: number;
  unit: string; // 정규화된 단위, 없으면 ''
}

const UNIT_RE = /^\s*(kgf\/cm[²2]|kgf|°C|℃|°F|℉|MPa|bar|psi|mm\/s|mm|rpm|%|sec|s|초|hr|h|시간)(?![A-Za-z가-힣])/i;
const NUM = '(-?\\d+(?:\\.\\d+)?)';
const FIRST_NUM_RE = new RegExp(NUM);
const RANGE_TAIL_RE = new RegExp(`^\\s*(?:°C|℃|°F|℉|MPa|bar|psi|%|mm\\/s|mm)?\\s*(?:~|〜|–|-|to)\\s*${NUM}`, 'i');

function normUnit(u: string): string {
  const s = u.trim();
  if (s === '℃') return '°C';
  if (s === '℉') return '°F';
  if (/^kgf/i.test(s)) return 'kgf/cm2';
  if (/^mpa$/i.test(s)) return 'MPa';
  if (s === 'sec' || s === '초') return 's';
  if (s === 'hr' || s === '시간') return 'h';
  return s;
}

/**
 * "5 MPa" → {5,5,'MPa'}, "8~12 MPa" → {8,12,'MPa'}, "40~50% (게이트…)" → {40,50,'%'}.
 * 숫자가 맨 앞(접두 3자 이내, 예: "약 ")에 있어야 한다. "제습식 건조기 80°C, 4~6hr"처럼 글 속 숫자는 읽지 않는다.
 */
export function parseSettingValue(text: string | undefined | null): ParsedValue | null {
  if (!text) return null;
  const s = String(text).trim();
  const m = FIRST_NUM_RE.exec(s);
  if (!m || m.index > 3) return null;
  let lo = Number(m[1]);
  let hi = lo;
  let rest = s.slice(m.index + m[0].length);
  const r = RANGE_TAIL_RE.exec(rest);
  if (r) {
    hi = Number(r[1]);
    rest = rest.slice(r[0].length);
    // "8~12 MPa"의 단위는 두 번째 숫자 뒤, "8 MPa~12 MPa"는 앞에도 있다 — 앞쪽 단위는 RANGE_TAIL_RE가 삼켰다.
  }
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) return null;
  if (hi < lo) [lo, hi] = [hi, lo];
  const u = UNIT_RE.exec(rest);
  let unit = u ? normUnit(u[1]) : '';
  if (!unit && r) {
    // "8 MPa ~ 12" 형태: 첫 숫자 바로 뒤 단위
    const u0 = UNIT_RE.exec(s.slice(m.index + m[0].length));
    if (u0) unit = normUnit(u0[1]);
  }
  return { lo, hi, unit };
}

export interface Gauge {
  from: number;
  unit: string;
  recLo: number; // AI 권장 범위 그대로
  recHi: number;
  targetLo: number; // 주의 구간을 뺀 목표
  targetHi: number;
  caution: { lo: number; hi: number } | null;
  min: number;
  max: number;
  ticks: number[];
  labels: { v: number; kind: 'from' | 'target' | 'caution' | 'end' }[];
}

/** 주의 문구에서 권장 범위 안쪽의 경계값을 찾는다. "10MPa 초과 주의" → {v:10, side:'upper'} */
export function parseCautionThreshold(risk: string | undefined | null, unit: string): { v: number; side: 'upper' | 'lower' } | null {
  if (!risk) return null;
  const s = String(risk);
  const unitPart = '\\s*(kgf\\/cm[²2]|°C|℃|°F|℉|MPa|bar|psi|%|mm\\/s|mm|rpm)?\\s*';
  const after = new RegExp(`${NUM}${unitPart}(초과|이상|넘|above|over|or more)`, 'i').exec(s);
  const afterLow = new RegExp(`${NUM}${unitPart}(미만|이하|below|under|or less)`, 'i').exec(s);
  const before = /(above|over|exceed(?:ing|s)?|beyond|more than)\s*(-?\d+(?:\.\d+)?)\s*(kgf\/cm[²2]|°C|℃|°F|℉|MPa|bar|psi|%|mm\/s|mm|rpm)?/i.exec(s);
  const beforeLow = /(below|under|less than)\s*(-?\d+(?:\.\d+)?)\s*(kgf\/cm[²2]|°C|℃|°F|℉|MPa|bar|psi|%|mm\/s|mm|rpm)?/i.exec(s);
  const ok = (u?: string) => !u || !unit || normUnit(u) === unit;
  if (after && ok(after[2])) return { v: Number(after[1]), side: 'upper' };
  if (before && ok(before[3])) return { v: Number(before[2]), side: 'upper' };
  if (afterLow && ok(afterLow[2])) return { v: Number(afterLow[1]), side: 'lower' };
  if (beforeLow && ok(beforeLow[3])) return { v: Number(beforeLow[2]), side: 'lower' };
  return null;
}

function niceStep(raw: number): number {
  if (raw <= 0) return 1;
  const p = Math.pow(10, Math.floor(Math.log10(raw)));
  for (const k of [1, 2, 2.5, 5, 10]) if (k * p >= raw) return k * p;
  return 10 * p;
}

const round6 = (n: number) => Math.round(n * 1e6) / 1e6;

/**
 * 현재값·권장값·주의 문구로 눈금자를 만든다. 다음이면 null(글 카드로 대체):
 * 숫자를 못 읽음 / 단위가 서로 다름 / 바꾸지 않는 점검 항목(direction 'same' 또는 값 동일).
 */
export function buildGauge(current: string | undefined, recommended: string | undefined, risk?: string, direction?: string): Gauge | null {
  if (direction === 'same') return null;
  const c = parseSettingValue(current);
  const r = parseSettingValue(recommended);
  if (!c || !r) return null;
  if (c.lo !== c.hi) return null; // 현재값이 범위면 눈금 하나로 못 찍는다
  if (c.unit && r.unit && c.unit !== r.unit) return null;
  const unit = r.unit || c.unit;
  const from = c.lo;
  if (from === r.lo && from === r.hi) return null;

  let targetLo = r.lo;
  let targetHi = r.hi;
  let caution: Gauge['caution'] = null;
  const th = parseCautionThreshold(risk, unit);
  if (th && th.v > r.lo && th.v < r.hi) {
    if (th.side === 'upper') { targetHi = th.v; caution = { lo: th.v, hi: r.hi }; }
    else { targetLo = th.v; caution = { lo: r.lo, hi: th.v }; }
  }

  const vmin = Math.min(from, r.lo);
  const vmax = Math.max(from, r.hi);
  let span = vmax - vmin;
  if (span === 0) span = Math.abs(vmax) * 0.2 || 1;
  let min = vmin - span * 0.4;
  let max = vmax + span * 0.4;
  if (vmin >= 0 && min < 0) min = 0;
  if (unit === '%') { min = Math.max(0, min); max = Math.min(100, max); }
  const step = niceStep((max - min) / 8);
  min = round6(Math.floor(min / step) * step);
  max = round6(Math.ceil(max / step) * step);
  if (vmin >= 0 && min < 0) min = 0;
  if (unit === '%') max = Math.min(100, max);

  const ticks: number[] = [];
  for (let v = min; v <= max + step / 2 && ticks.length < 41; v = round6(v + step)) ticks.push(v);

  // 라벨: 겹치면(폭 9% 이내) 우선순위 낮은 것을 뺀다.
  const cand: Gauge['labels'] = [
    { v: from, kind: 'from' },
    { v: targetLo, kind: 'target' },
    { v: targetHi, kind: 'target' },
    // 주의 구간의 바깥 끝(목표와 맞닿지 않은 쪽)
    ...(caution ? [{ v: caution.lo === targetHi ? caution.hi : caution.lo, kind: 'caution' as const }] : []),
    { v: min, kind: 'end' },
    { v: max, kind: 'end' },
  ];
  const width = max - min || 1;
  const labels: Gauge['labels'] = [];
  for (const l of cand) {
    if (labels.some(x => x.v === l.v)) continue;
    if (labels.some(x => Math.abs(x.v - l.v) / width < 0.09)) continue;
    labels.push(l);
  }
  labels.sort((a, b) => a.v - b.v);

  return { from, unit, recLo: r.lo, recHi: r.hi, targetLo, targetHi, caution, min, max, ticks, labels };
}

/** 눈금 위치(%) */
export function gaugePos(g: Pick<Gauge, 'min' | 'max'>, v: number): number {
  const w = g.max - g.min || 1;
  return Math.min(100, Math.max(0, ((v - g.min) / w) * 100));
}

export function fmtNum(n: number): string {
  return String(round6(n));
}

export type CauseLevel = 'high' | 'mid' | 'low';
/** 확률 숫자를 높음/중간/낮음으로. 숫자는 AI 추정치라 화면에 그대로 찍지 않는다. */
export function causeLevel(probability: number | undefined): CauseLevel {
  const p = Number(probability) || 0;
  if (p >= 45) return 'high';
  if (p >= 25) return 'mid';
  return 'low';
}

/** 헤드라인용 원인 한 줄: 첫 쉼표·괄호·대시 앞까지(너무 짧아지면 원문). */
export function shortCause(desc: string | undefined): string {
  const s = (desc ?? '').trim();
  if (!s) return '';
  const cut = s.split(/\s*(?:,|，|\(|—| - |;)\s*/)[0].trim();
  return cut.length >= 6 ? cut : s;
}
