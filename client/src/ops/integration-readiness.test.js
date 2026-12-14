import test from 'node:test';
import assert from 'node:assert/strict';
import { integrationReadiness } from './integration-readiness.js';

test('invalid configuration remains visible even when an older configured flag is present', () => {
  const result = integrationReadiness('sheets', {
    configured: true, status: 'configuration_invalid', detail: '來源範圍無效', message: '可以讀取試算表',
  });
  assert.equal(result.label, '設定需修正');
  assert.equal(result.tone, 'red');
  assert.equal(result.message, '來源範圍無效');
});

test('server diagnostic detail reaches the card rather than being replaced with generic copy', () => {
  assert.equal(integrationReadiness('drafting', { status: 'rules_only', detail: '尚未設定模型' }).message, '尚未設定模型');
  assert.equal(integrationReadiness('sheets', { configured: true, detail: '尚未驗證讀取權限' }).message, '尚未驗證讀取權限');
});

test('configured credentials are never presented as verified account access', () => {
  for (const key of ['drafting', 'canva', 'sheets']) {
    assert.equal(integrationReadiness(key, { configured: true, verified: false }).label, '設定已提供');
  }
  assert.equal(integrationReadiness('drafting').label, '可用基本草稿');
  assert.equal(integrationReadiness('sheets').label, '可用檔案匯入');
});

test('demo presentation cannot inherit production connection readiness', () => {
  const result = integrationReadiness('canva', { configured: true, verified: true, message: '已連接正式帳號' }, true);
  assert.equal(result.label, '練習模式');
  assert.match(result.message, /不連接/);
  assert.doesNotMatch(result.message, /已連接正式帳號/);
  const fromState = integrationReadiness('canva', { status: 'demo', message: '已連接正式帳號' });
  assert.match(fromState.message, /不連接/);
});
