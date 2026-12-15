import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { Script } from 'node:vm';
import { createLegacyToolAssets } from '../../../scripts/legacy-tools.mjs';
import { createSourceHandoff, DEMO_HANDOFF_SOURCES, handoffRequest, handoffSourceHref, handoffTargetHref, readHandoffMessage } from './handoff.js';
import { loadDemo, performDemoAction } from './demo.js';

const require = createRequire(import.meta.url);
const legacyBridge = require('../../../legacy-tools/itrc-handoff.js');
const payload = { sourceKind: 'speaker_schedule', sourceId: 'saved-week-001', targetKind: 'event' };

function fakeFrame() {
  const listeners = new Set(), timers = new Map(), sent = [];
  const parent = { postMessage: (data, origin) => sent.push({ data, origin }) };
  const window = {
    parent, location: { protocol: 'https:', origin: 'https://workspace.example.invalid' },
    addEventListener: (_type, handler) => listeners.add(handler), removeEventListener: (_type, handler) => listeners.delete(handler),
    setTimeout: (fn, ms) => { const id = timers.size + 1; timers.set(id, { fn, ms }); return id; }, clearTimeout: id => timers.delete(id),
  };
  const emit = (data, source = parent, origin = window.location.origin) => [...listeners].forEach(handler => handler({ data, source, origin }));
  return { window, parent, listeners, timers, sent, emit };
}

test('handoff bridge accepts only the active same-origin tool and its reference-only message', () => {
  const frame = {}, context = { source: frame, origin: 'https://workspace.example.invalid', toolId: 'speakers' };
  const data = { type: 'itrc-workspace:handoff', requestId: 'request-001', ...payload };
  const event = { data, source: frame, origin: context.origin };
  assert.deepEqual(readHandoffMessage(event, context), { requestId: 'request-001', payload });
  for (const invalid of [
    { ...event, origin: 'https://attacker.example.invalid' }, { ...event, source: {} },
    { ...event, data: { ...data, actor: { role: 'advisor' } } },
    { ...event, data: { ...data, title: 'untrusted replacement' } },
    { ...event, data: { ...data, targetKind: 'task' } },
    { ...event, data: { ...data, sourceKind: 'sponsor_pipeline' } },
    { ...event, data: { ...data, sourceId: '../../settings' } },
  ]) assert.equal(readHandoffMessage(invalid, context), null);
  assert.equal(readHandoffMessage(event, { ...context, toolId: 'finance' }), null);
  assert.equal(readHandoffMessage({ ...event, origin: 'null' }, { ...context, origin: 'null' }), null);
});

test('one click previews the authoritative source then applies only its revision', async () => {
  const calls = [];
  const result = { ok: true, targetKind: 'event', record: { id: 'new-event' }, created: true };
  const execute = async (action, record, sent) => {
    calls.push({ action, record, sent });
    return action.endsWith('preview') ? { ok: true, record: { ...payload, sourceRevision: 'server-revision' } } : result;
  };
  assert.equal(await createSourceHandoff(execute, { ...payload, actor: 'ignored', title: 'ignored' }), result);
  assert.deepEqual(calls, [
    { action: 'source.handoff-preview', record: null, sent: payload },
    { action: 'source.handoff-apply', record: null, sent: { ...payload, sourceRevision: 'server-revision' } },
  ]);
});

test('a failed or mismatched source preview never proceeds to apply', async () => {
  for (const preview of [
    { ok: false }, { ok: true, record: { ...payload } },
    { ok: true, record: { ...payload, sourceId: 'different-week', sourceRevision: 'revision' } },
  ]) {
    const calls = [];
    await assert.rejects(createSourceHandoff(async action => { calls.push(action); return preview; }, payload), /尚未讀到/);
    assert.deepEqual(calls, ['source.handoff-preview']);
  }
});

test('legacy missing IDs agree for two readers and survive edits, reordering and retries', () => {
  const first = [{ label: '第1週', date: '9/16', spId: 'speaker-1' }, { label: '第1週', date: '9/16', spId: 'speaker-1' }];
  const second = [{ spId: 'speaker-1', date: '9/16', label: '第1週' }, { spId: 'speaker-1', date: '9/16', label: '第1週' }];
  legacyBridge.hydrateIds(first, 'speaker_schedule:115-1'); legacyBridge.hydrateIds(second, 'speaker_schedule:115-1');
  assert.deepEqual(first.map(row => row.id), second.map(row => row.id));
  assert.notEqual(first[0].id, first[1].id);
  const ids = first.map(row => row.id);
  first[0].date = '2027-03-05'; first.reverse();
  legacyBridge.hydrateIds(first, 'speaker_schedule:115-2'); legacyBridge.ensureIds(first);
  assert.deepEqual(first.map(row => row.id), [...ids].reverse());
  first.push({ brand: 'new row' }); legacyBridge.ensureIds(first);
  assert(legacyBridge.validId(first[2].id)); assert(!ids.includes(first[2].id));
});

test('embedded replies require the parent, exact origin and matching request ID; no credentials cross the bridge', async () => {
  const frame = fakeFrame();
  const promise = legacyBridge.request({ ...payload, token: 'must-not-cross', actor: 'must-not-cross' }, { window: frame.window });
  const { data, origin } = frame.sent[0];
  assert.equal(origin, frame.window.location.origin);
  assert.deepEqual(Object.keys(data).sort(), ['requestId', 'sourceId', 'sourceKind', 'targetKind', 'type']);
  const result = { record: { id: 'new-event', title: 'saved' }, targetKind: 'event', created: true };
  const reply = { type: 'itrc-workspace:handoff-result', requestId: data.requestId, ok: true, result };
  frame.emit(reply, {}, origin); frame.emit(reply, frame.parent, 'https://attacker.example.invalid'); frame.emit({ ...reply, requestId: 'wrong-request' });
  assert.equal(frame.listeners.size, 1);
  frame.emit(reply);
  assert.deepEqual(await promise, result); assert.equal(frame.listeners.size, 0); assert.equal(frame.timers.size, 0);
});

test('local, disconnected or unsaved sources never request a production handoff', async () => {
  for (const mode of ['local', 'disconnected', 'save-failed', 'signout-during-save']) {
    const frame = fakeFrame(); let saved = 0, ready = mode !== 'disconnected';
    const cloud = { isLocal: () => mode === 'local', isReady: () => ready };
    await assert.rejects(legacyBridge.sendSavedSource({ cloud, payload, save: async () => { saved += 1; if (mode === 'signout-during-save') ready = false; return mode !== 'save-failed'; } }, { window: frame.window }));
    assert.equal(frame.sent.length, 0, mode);
    assert.equal(saved, ['local', 'disconnected'].includes(mode) ? 0 : 1, mode);
  }
  const frame = fakeFrame(); frame.window.parent = frame.window;
  await assert.rejects(legacyBridge.request(payload, { window: frame.window }), /從社團工作台/);
});

test('successful cloud acknowledgement precedes the handoff and timeouts remain retryable', async () => {
  const frame = fakeFrame(); let confirmSave;
  const saved = new Promise(resolve => { confirmSave = resolve; });
  const promise = legacyBridge.sendSavedSource({ cloud: { isLocal: () => false, isReady: () => true }, payload, save: () => saved }, { window: frame.window });
  assert.equal(frame.sent.length, 0);
  confirmSave(true);
  await Promise.resolve();
  assert.equal(frame.sent.length, 1);
  assert.equal(frame.timers.values().next().value.ms, 45000);
  frame.timers.values().next().value.fn();
  await assert.rejects(promise, /同一筆來源不會重複新增/);
  assert.equal(frame.listeners.size, 0);
});

test('practice handoffs remain local, create drafts once and preserve manual changes on repeat', async () => {
  const storage = new Map();
  globalThis.localStorage = { getItem: key => storage.get(key) || null, setItem: (key, value) => storage.set(key, value) };
  let state = loadDemo(), networkCalls = 0;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = () => { networkCalls += 1; throw new Error('demo attempted network'); };
  try {
    const execute = async (action, _record, request) => { const response = performDemoAction(state, { action, payload: request }); state = response.state; return response.result; };
    for (const tool of ['speakers', 'sponsors']) {
      const request = handoffRequest(tool, DEMO_HANDOFF_SOURCES[tool].id);
      const first = await createSourceHandoff(execute, request);
      assert.equal(first.created, true); assert.equal(first.record.status, 'todo');
      if (tool === 'speakers') assert.equal(first.record.confirmationStatus, 'draft');
      const records = state[tool === 'speakers' ? 'events' : 'tasks'];
      records.find(item => item.id === first.record.id).title = '編輯後保留';
      const again = await createSourceHandoff(execute, request);
      assert.equal(again.alreadyLinked, true); assert.equal(again.record.id, first.record.id); assert.equal(again.record.title, '編輯後保留');
      assert.equal(records.filter(item => item.sourceKey === first.record.sourceKey).length, 1);
      assert(handoffTargetHref(again, true).startsWith('/ops-demo?'));
      assert(handoffSourceHref(again.record, true).startsWith('/ops-demo?'));
    }
    assert.equal(networkCalls, 0);
    assert.throws(() => performDemoAction(state, { action: 'source.handoff-preview', payload }), /虛構來源/);
  } finally { globalThis.fetch = originalFetch; }
});

test('the bridge is bundled only for live tools and both modified legacy pages parse', () => {
  const directory = fileURLToPath(new URL('../../../legacy-tools/', import.meta.url));
  const production = createLegacyToolAssets(directory, 'production');
  const preview = createLegacyToolAssets(directory, 'preview');
  assert(production.has('tools/itrc-handoff.js')); assert.equal(preview.has('tools/itrc-handoff.js'), false);
  for (const tool of ['speakers', 'sponsors']) {
    const html = production.get(`tools/${tool}.html`);
    assert.match(html, /src="itrc-handoff.js"/);
    for (const match of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
      if (!/\bsrc\s*=|application\/json/i.test(match[1])) assert.doesNotThrow(() => new Script(match[2], { filename: tool + '.html' }));
    }
    assert.doesNotMatch(preview.get(`tools/${tool}.html`), /firebase|itrc-handoff|<script/i);
  }
});
