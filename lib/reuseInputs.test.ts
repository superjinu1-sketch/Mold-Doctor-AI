// 실행: node --test lib/reuseInputs.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inputFromRecord, recentSources, machineSources } from './reuseInputs.ts';

const rec = (id: string, resin: string, settings: Record<string, string>, extra: Record<string, unknown> = {}) => ({
  id, timestamp: '2026-11-28T03:00:00Z',
  defect_type: { ko: '은줄 (Silver Streak)', en: 'Silver Streak' },
  beforeInput: { resinInfo: { resinType: resin, filler: '' }, settings: { pressureUnit: 'bar', ...settings }, advSettings: { backPressure: '', dryingTemp: '80' }, tempUnit: 'C', moldInfo: { gateType: '핀 게이트' } },
  ...extra,
});

test('inputFromRecord keeps resin, filled settings and units, drops blanks', () => {
  const i = inputFromRecord(rec('a', 'PA66', { nozzleTemp: '285', holdTime: '' }))!;
  assert.equal(i.resinType, 'PA66');
  assert.deepEqual(i.settings, { pressureUnit: 'bar', nozzleTemp: '285' });
  assert.deepEqual(i.advSettings, { dryingTemp: '80' });
  assert.equal(i.tempUnit, 'C');
  assert.deepEqual(i.moldInfo, { gateType: '핀 게이트' });
  assert.equal(inputFromRecord({ id: 'x' }), null);
});

test('recentSources skips demo, empty and duplicate setups, caps at max', () => {
  const list = [
    rec('1', 'PA66', { nozzleTemp: '285' }),
    rec('2', 'PA66', { nozzleTemp: '285' }),            // duplicate of 1
    rec('3', 'ABS', { nozzleTemp: '230' }, { is_demo: true }),
    rec('4', 'PC', {}, { beforeInput: { resinInfo: { resinType: 'PC' }, settings: { pressureUnit: 'bar' } } }), // no settings
    rec('5', 'POM(아세탈)', { moldTempFixed: '90' }),
    rec('6', 'PP', { coolTime: '20' }, { summary: 'DEMO' }),
    rec('7', 'PBT', { holdTime: '5' }),
    rec('8', 'PP', { holdTime: '6' }),
  ];
  const out = recentSources(list, 'ko', { max: 3, demoSummaries: ['DEMO'] });
  assert.deepEqual(out.map((s) => s.id), ['r:1', 'r:5', 'r:7']);
  assert.equal(out[1].title, 'POM');
  assert.equal(out[0].sub, '은줄 · 11/28');
  assert.equal(out[0].filled, 2); // nozzleTemp + dryingTemp
  assert.equal(recentSources(list, 'en')[0].sub, 'Silver Streak · 11/28');
});

test('machineSources splits advanced keys and skips machines without a standard', () => {
  const out = machineSources([
    { id: 'm1', name: '3호기', current: { resin: 'PA66', mold_name: 'A금형', item_name: null, settings: { nozzleTemp: '280', backPressure: '8', holdTime: '' } } },
    { id: 'm2', name: '5호기', current: null },
  ], ['backPressure']);
  assert.equal(out.length, 1);
  assert.equal(out[0].title, '3호기');
  assert.equal(out[0].sub, 'PA66 · A금형');
  assert.deepEqual(out[0].input.settings, { nozzleTemp: '280' });
  assert.deepEqual(out[0].input.advSettings, { backPressure: '8' });
  assert.equal(out[0].input.tempUnit, 'C');
  const f = machineSources([{ id: 'm3', name: 'F', current: { resin: 'PC', mold_name: null, item_name: null, settings: { nozzleTemp: '540', tempUnit: 'F' } } }], []);
  assert.equal(f[0].input.tempUnit, 'F');
  assert.equal('tempUnit' in f[0].input.settings!, false);
  assert.equal(f[0].filled, 1);
});
