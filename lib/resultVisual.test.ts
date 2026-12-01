// 실행: node --test lib/resultVisual.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseSettingValue, parseCautionThreshold, buildGauge, causeLevel, shortCause, gaugePos } from './resultVisual.ts';

test('parseSettingValue reads leading numbers and ranges', () => {
  assert.deepEqual(parseSettingValue('5 MPa'), { lo: 5, hi: 5, unit: 'MPa' });
  assert.deepEqual(parseSettingValue('8~12 MPa'), { lo: 8, hi: 12, unit: 'MPa' });
  assert.deepEqual(parseSettingValue('8-12 MPa'), { lo: 8, hi: 12, unit: 'MPa' });
  assert.deepEqual(parseSettingValue('40~50% (게이트 통과 구간 감속)'), { lo: 40, hi: 50, unit: '%' });
  assert.deepEqual(parseSettingValue('60%'), { lo: 60, hi: 60, unit: '%' });
  assert.deepEqual(parseSettingValue('285℃'), { lo: 285, hi: 285, unit: '°C' });
  assert.deepEqual(parseSettingValue('90-110 psi'), { lo: 90, hi: 110, unit: 'psi' });
  assert.deepEqual(parseSettingValue('약 250°C'), { lo: 250, hi: 250, unit: '°C' });
  assert.deepEqual(parseSettingValue('300°C (572°F)'), { lo: 300, hi: 300, unit: '°C' });
  assert.deepEqual(parseSettingValue('12 s'), { lo: 12, hi: 12, unit: 's' });
});

test('parseSettingValue refuses prose and missing values', () => {
  assert.equal(parseSettingValue('미입력 (건조 조건 불명)'), null);
  assert.equal(parseSettingValue('제습식 건조기 80°C, 4~6hr, 노점 -30°C 이하'), null);
  assert.equal(parseSettingValue('Not inspected'), null);
  assert.equal(parseSettingValue(''), null);
  assert.equal(parseSettingValue(undefined), null);
});

test('parseCautionThreshold finds limits in ko/en risk text', () => {
  assert.deepEqual(parseCautionThreshold('GF 섬유 파단 가능, 10MPa 초과 주의', 'MPa'), { v: 10, side: 'upper' });
  assert.deepEqual(parseCautionThreshold('Possible GF fiber breakage; caution above 10MPa', 'MPa'), { v: 10, side: 'upper' });
  assert.deepEqual(parseCautionThreshold('260°C 미만이면 미충전 위험', '°C'), { v: 260, side: 'lower' });
  assert.equal(parseCautionThreshold('충전 부족(쇼트샷) 가능', '%'), null);
  // 단위가 다르면 무시
  assert.equal(parseCautionThreshold('10 bar 초과 주의', 'MPa'), null);
});

test('buildGauge: back pressure demo splits target and caution', () => {
  const g = buildGauge('5 MPa', '8~12 MPa', 'GF 섬유 파단 가능, 10MPa 초과 주의', 'up');
  assert.ok(g);
  assert.equal(g.from, 5);
  assert.equal(g.targetLo, 8);
  assert.equal(g.targetHi, 10);
  assert.deepEqual(g.caution, { lo: 10, hi: 12 });
  assert.ok(g.min <= 5 && g.max >= 12);
  assert.ok(g.labels.some(l => l.kind === 'from' && l.v === 5));
});

test('buildGauge: speed demo, no caution', () => {
  const g = buildGauge('60%', '40~50% (게이트 통과 구간 감속)', '충전 부족(쇼트샷) 가능, 사출 압력 모니터링 필수', 'down');
  assert.ok(g);
  assert.equal(g.caution, null);
  assert.equal(g.targetLo, 40);
  assert.equal(g.targetHi, 50);
  assert.ok(g.min >= 0 && g.max <= 100);
  const p = gaugePos(g, 60);
  assert.ok(p > 0 && p < 100);
});

test('buildGauge returns null when it cannot draw honestly', () => {
  assert.equal(buildGauge('미입력 (건조 조건 불명)', '제습식 건조기 80°C, 4~6hr', '', 'up'), null);
  assert.equal(buildGauge('5 MPa', '8~12 bar', '', 'up'), null); // 단위 불일치
  assert.equal(buildGauge('60%', '60%', '', 'same'), null);
  assert.equal(buildGauge('점검 미실시', '20샷 쿠션 실측 후 ±2mm 이상 변동 시 분해 점검', '', 'same'), null);
});

test('causeLevel and shortCause', () => {
  assert.equal(causeLevel(55), 'high');
  assert.equal(causeLevel(30), 'mid');
  assert.equal(causeLevel(15), 'low');
  assert.equal(shortCause('잔류 수분에 의한 가스 발생, 간헐적 패턴과 일치'), '잔류 수분에 의한 가스 발생');
  assert.equal(shortCause('Gas from residual moisture, consistent with the intermittent pattern'), 'Gas from residual moisture');
  assert.equal(shortCause('수분, 기타'), '수분, 기타');
});

test('review fixes: thousands separators, deltas, weak "이상" wording', () => {
  assert.deepEqual(parseSettingValue('1,200 bar'), { lo: 1200, hi: 1200, unit: 'bar' });
  assert.deepEqual(parseSettingValue('15,000 psi'), { lo: 15000, hi: 15000, unit: 'psi' });
  assert.equal(buildGauge('1,200 bar', '900~1000 bar', '', 'down')?.from, 1200);
  assert.equal(parseSettingValue('+10°C'), null);
  assert.equal(parseSettingValue('-5%'), null);
  assert.equal(parseSettingValue('±2mm'), null);
  assert.equal(parseSettingValue('10°C 상향'), null);
  assert.equal(parseSettingValue('5 bar increase'), null);
  assert.equal(buildGauge('250°C', '+10°C', '', 'up'), null);
  // "260°C 이상 유지 필요"는 지킬 값, 진짜 한계는 "290°C 초과 … 주의"
  const g = buildGauge('240°C', '250~300°C', '260°C 이상 유지 필요, 290°C 초과 시 열분해 주의', 'up')!;
  assert.deepEqual([g.targetLo, g.targetHi], [250, 290]);
  assert.deepEqual(g.caution, { lo: 290, hi: 300 });
  // 약한 표현도 주의 말과 같은 구절이면 한계
  assert.deepEqual(parseCautionThreshold('80bar 이상이면 플래시 주의', 'bar'), { v: 80, side: 'upper' });
});
