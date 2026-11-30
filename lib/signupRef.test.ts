// 실행: node --test lib/signupRef.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sanitizeRef } from './signupRef.ts';

test('sanitizeRef accepts short channel tags and rejects junk', () => {
  assert.equal(sanitizeRef('X'), 'x');
  assert.equal(sanitizeRef(' threads '), 'threads');
  assert.equal(sanitizeRef('blog_1124'), 'blog_1124');
  assert.equal(sanitizeRef(''), null);
  assert.equal(sanitizeRef(null), null);
  assert.equal(sanitizeRef('<script>'), null);
  assert.equal(sanitizeRef('a'.repeat(40)), null);
  assert.equal(sanitizeRef('me@mail.com'), null);
});
