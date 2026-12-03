#!/usr/bin/env node
/**
 * tests/unit/jsonRepair.test.mjs
 * 모델 JSON 괄호 짝 오류 복구. 2026-11-25 eval cov-pps-coldslug 응답은 process_window_check 뒤 '}'가 하나 더 있어
 * 파싱 실패 → 원인·조치 빈 결과로 나갔다.
 * 실행: node --test tests/unit/jsonRepair.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { repairJsonBrackets, repairMergedKey } from '../../lib/json-repair.ts';

test('루트를 일찍 닫는 여분의 } 를 버린다(실측 형태)', () => {
  const raw = '{"severity":"medium","process_window_check":{"melt_temp":{"status":"warning"},"drying":{"status":"ok"}}}},"causes":[{"rank":1,"description":"콜드슬러그웰 미설치 {예시}"}],"recommendations":[{"priority":1}]}';
  assert.throws(() => JSON.parse(raw));
  const o = JSON.parse(repairJsonBrackets(raw));
  assert.equal(o.causes[0].description, '콜드슬러그웰 미설치 {예시}');
  assert.equal(o.recommendations.length, 1);
  assert.equal(o.process_window_check.drying.status, 'ok');
});

test('짝이 안 맞는 닫는 괄호를 버린다', () => {
  const o = JSON.parse(repairJsonBrackets('{"a":[1,2}],"b":"x]"}'));
  assert.deepEqual(o, { a: [1, 2], b: 'x]' });
});

test('끝까지 안 닫힌 괄호를 닫는다', () => {
  const o = JSON.parse(repairJsonBrackets('{"causes":[{"rank":1},'));
  assert.deepEqual(o, { causes: [{ rank: 1 }] });
});

test('정상 JSON은 그대로', () => {
  const s = '{"a":{"b":[1,{"c":"}\\"]"}]}}';
  assert.equal(repairJsonBrackets(s), s);
});

test('문자열 값이 다음 키를 삼킨 형태를 복구한다(실측 형태)', () => {
  const raw = '{"recommendations":[{"priority":1,"interaction_note":"전환 후 제품 중량·싱크 발생 여부 확인, urgency":"now"},{"priority":2,"risk":"없음"}]}';
  assert.throws(() => JSON.parse(raw));
  const o = JSON.parse(repairMergedKey(raw));
  assert.equal(o.recommendations[0].interaction_note, '전환 후 제품 중량·싱크 발생 여부 확인');
  assert.equal(o.recommendations[0].urgency, 'now');
  assert.equal(o.recommendations.length, 2);
});

test('값은 닫혔고 다음 키의 여는 따옴표만 빠진 형태를 복구한다', () => {
  const o = JSON.parse(repairMergedKey('{"a":[{"risk":"없음", urgency":"now"}]}'));
  assert.deepEqual(o, { a: [{ risk: '없음', urgency: 'now' }] });
});

test('repairMergedKey: 정상 JSON은 그대로(값 안의 쉼표+키 이름, 이스케이프된 따옴표)', () => {
  const a = '{"a":[{"risk":"없음","urgency":"now","note":"속도, risk 확인"}]}';
  assert.equal(repairMergedKey(a), a);
  const b = '{"a":"그는 \\"조심, risk\\": 이라고 했다"}';
  assert.equal(repairMergedKey(b), b);
  JSON.parse(b);
});
