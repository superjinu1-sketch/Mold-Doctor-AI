#!/usr/bin/env node
/**
 * tests/unit/localeRule.test.mjs
 * 첫 화면 언어 규칙: 검색에 노출되는 한국어 주소는 브라우저 언어와 무관하게 한국어로 열려야 한다
 * (구글 로봇은 en-US로 렌더링한다. 12/3 색인 급감 대응).
 * 실행: node --test tests/unit/localeRule.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { initialLocale, isKoContentPath, enTwinPath } from '../../lib/localeRule.ts';

const bot = { stored: null, deviceLang: 'en-US', native: false };

test('한국어 콘텐츠 주소는 영어 브라우저(구글 로봇)에도 한국어', () => {
  for (const pathname of ['/', '/guide', '/guide/sink-mark', '/resins/pmma', '/notes', '/notes/plate-out-wipe-test', '/tools', '/pricing', '/privacy', '/terms', '/guide/']) {
    assert.equal(initialLocale({ ...bot, pathname }), 'ko', pathname);
  }
});

test('앱 화면은 이전처럼 기기 언어', () => {
  for (const pathname of ['/diagnose', '/account', '/history', '/ledger', '/auth', '/tryout']) {
    assert.equal(initialLocale({ ...bot, pathname }), 'en', pathname);
    assert.equal(initialLocale({ ...bot, deviceLang: 'ko-KR', pathname }), 'ko', pathname);
  }
});

test('사용자가 고른 언어가 항상 우선', () => {
  assert.equal(initialLocale({ ...bot, stored: 'en', pathname: '/guide' }), 'en');
  assert.equal(initialLocale({ ...bot, stored: 'ko', pathname: '/diagnose' }), 'ko');
});

test('네이티브 앱은 어느 주소든 기기 언어', () => {
  assert.equal(initialLocale({ ...bot, native: true, pathname: '/guide' }), 'en');
  assert.equal(initialLocale({ ...bot, native: true, deviceLang: 'ko', pathname: '/' }), 'ko');
});

test('콘텐츠 주소 판정은 접두사가 겹치는 다른 주소를 잡지 않는다', () => {
  assert.equal(isKoContentPath('/guidebook'), false);
  assert.equal(isKoContentPath('/en/guide'), false);
  assert.equal(isKoContentPath('/ja/notes'), false);
});

test('영어 쌍둥이 주소', () => {
  assert.equal(enTwinPath('/guide/sink-mark'), '/en/guide/sink-mark');
  assert.equal(enTwinPath('/resins'), '/en/resins');
  assert.equal(enTwinPath('/notes/x/'), '/en/notes/x');
  assert.equal(enTwinPath('/'), null);
  assert.equal(enTwinPath('/pricing'), null);
});
