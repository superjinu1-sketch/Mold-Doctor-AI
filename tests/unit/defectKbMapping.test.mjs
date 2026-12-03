#!/usr/bin/env node
/**
 * tests/unit/defectKbMapping.test.mjs
 * 앱 폼의 불량 유형 12종이 모두 defect-kb 노드로 연결되는지(연결 안 되면 KB 가이드가 프롬프트에 안 들어간다).
 * '크랙 (Crack)'은 6/5부터 11/25까지 연결이 끊겨 있었다.
 * 실행: node --test tests/unit/defectKbMapping.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { getDefect } from '../../lib/defect-kb.ts';

const page = readFileSync(new URL('../../app/diagnose/page.tsx', import.meta.url), 'utf8');
const block = page.match(/const DEFECT_TYPES = \[([\s\S]*?)\];/)[1];
const types = [...block.matchAll(/'([^']+)'/g)].map(m => m[1]).filter(t => !t.startsWith('기타'));

test('앱 불량 유형 12종이 모두 KB 노드에 연결된다', () => {
  assert.equal(types.length, 12);
  const missing = types.filter(t => !getDefect(t));
  assert.deepEqual(missing, []);
});

test('대표 매핑', () => {
  assert.equal(getDefect('크랙 (Crack)')?.id, 'crack');
  assert.equal(getDefect('Crack')?.id, 'crack');
  assert.equal(getDefect('버닝/가스마크 (Burn Mark)')?.id, 'air_trap_burn');
  assert.equal(getDefect('GF 표면백화 (Fiber Read-out)')?.id, 'fiber_readout');
});

test("'기타'에 직접 쓴 이름도 노드에 연결된다(이름 한쪽·띄어쓰기 차이)", () => {
  assert.equal(getDefect('Stringing')?.id, 'stringing');
  assert.equal(getDefect('drooling at gate')?.id, 'stringing');
  assert.equal(getDefect('광택 불균일')?.id, 'surface_gloss');
  assert.equal(getDefect('Gloss variation')?.id, 'surface_gloss');
  assert.equal(getDefect('기포')?.id, 'void_bubble');
  assert.equal(getDefect('이형불량')?.id, 'sticking');
  assert.equal(getDefect('치수불안정')?.id, 'dimensional_instability');
  assert.equal(getDefect('버닝 마크')?.id, 'air_trap_burn');
});

test('관계없는 문구는 연결하지 않는다', () => {
  assert.equal(getDefect('기타 (직접 입력)'), undefined);
  assert.equal(getDefect('게이트 주변 흐림'), undefined);
  assert.equal(getDefect('버'), undefined);
});

// ── KB v1.30(2026-12-03): 실제 추정 기록에서 가이드 없이 추정되던 이름들 ──
import { getSecondaryDefect, formatDefectGuide, DEFECT_KB } from '../../lib/defect-kb.ts';

test('현장 용어·영어 표현 별칭', () => {
  const want = {
    '수축': 'sink_mark', '싱크': 'sink_mark', 'sink': 'sink_mark', '휨': 'warpage', 'warp': 'warpage',
    '황변': 'discoloration', 'yellowing': 'discoloration', '웰드': 'weld_line', 'knit line': 'weld_line',
    '플로우마크': 'flow_mark', '숏샷': 'short_shot', 'splay': 'silver_streak', 'burn': 'air_trap_burn', '가스탄': 'air_trap_burn',
    '스크래치 (긁힘 자국)': 'drag_marks', '하이게이트': 'gate_vestige', '광택 불량': 'surface_gloss',
  };
  for (const [name, id] of Object.entries(want)) assert.equal(getDefect(name)?.id, id, name);
});

test('복합 입력은 두 번째 불량도 잡고, 단일 이름은 두 번째가 없다', () => {
  assert.equal(getDefect('플래시/버 + 미성형')?.id, 'short_shot');
  assert.equal(getSecondaryDefect('플래시/버 + 미성형')?.id, 'flash');
  assert.equal(getSecondaryDefect('플래시(버) + 수축')?.id, 'sink_mark');
  // 앱 12종과 모든 노드의 정식 이름은 단일 불량이어야 한다(엉뚱한 두 번째 가이드가 붙으면 안 됨).
  const single = [...types, ...Object.values(DEFECT_KB).map(n => `${n.nameKo} (${n.nameEn})`), '흑점/탄화물 (Black Spot)'];
  assert.deepEqual(single.filter(n => getSecondaryDefect(n)), []);
});

test('가이드에 전 순위 원인과 확인 방법이 들어간다', () => {
  const g = formatDefectGuide('기포 (Void/Bubble)', null, {}, {}, '');
  assert.match(g, /5순위/);
  assert.match(g, /확인 방법:/);
});

test('금형온도 공통 조언: GF라도 입력값이 권장 범위 안이면 붙지 않는다', () => {
  const spec = { tier: 'engineering', moldC: { min: 80, max: 120, gf: [80, 120] } };
  const has = (s, filler) => formatDefectGuide('GF 표면백화 (Fiber Read-out)', spec, s, {}, filler).includes('[금형온도 조언');
  assert.equal(has({ moldTempFixed: '115', moldTempMoving: '115' }, 'GF(유리섬유)'), false); // 10/16 실사용 오답 조건
  assert.equal(has({ moldTempFixed: '60', moldTempMoving: '60' }, 'GF(유리섬유)'), true);    // 하한 미달
  assert.equal(has({}, 'GF(유리섬유)'), true);                                                // 미입력 GF: 확인 조언
  assert.equal(has({}, '없음'), false);
});
