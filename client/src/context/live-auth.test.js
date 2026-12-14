import test from 'node:test';
import assert from 'node:assert/strict';
import { attachRequestAuth, isOpsDemoPath, observeAuthSession } from './live-auth.js';

const flush = () => new Promise(resolve => setImmediate(resolve));
const verified = { uid: 'fictional-user', email: 'fictional@example.invalid', emailVerified: true, displayName: '虛構幹部' };

function sessionFixture() {
  let pathname = '/ops', loads = 0, roleReads = 0;
  const callbacks = new Set(), states = [];
  const client = {
    auth: { currentUser: verified },
    resolveRole: async () => { roleReads++; return 'officer'; },
    subscribe: callback => { callbacks.add(callback); callback(client.auth.currentUser); return () => callbacks.delete(callback); },
  };
  const options = { onState: state => states.push(state), getPathname: () => pathname, loadAuth: async () => { loads++; return client; } };
  return { client, callbacks, states, options, get loads() { return loads; }, get roleReads() { return roleReads; }, setPath: value => { pathname = value; } };
}

test('the demo route and its query, trailing slash and encoded forms are isolated', () => {
  for (const path of ['/ops-demo', '/ops-demo?tool=speakers', '/ops-demo/?tool=sponsors', '/OPS-DEMO#section', '/%6Fps-demo', '/ops-demo/subpage']) assert.equal(isOpsDemoPath(path), true, path);
  for (const path of ['/ops', '/login', '/admin', '/', '/ops-demo-copy', '/ops?next=/ops-demo', 'https://example.invalid/ops-demo', '/%malformed']) assert.equal(isOpsDemoPath(path), false, path);
});

test('opening a demo with an already signed-in account does not load auth or read roles', async () => {
  for (const path of ['/ops-demo', '/ops-demo?tool=sponsors']) {
    const fixture = sessionFixture(); fixture.setPath(path);
    const stop = observeAuthSession(fixture.options); await flush();
    assert.equal(fixture.loads, 0); assert.equal(fixture.roleReads, 0); assert.equal(fixture.callbacks.size, 0);
    assert.deepEqual(fixture.states, [{ user: null, loading: false }]);
    assert.equal(fixture.client.auth.currentUser, verified, 'practice must not sign out the saved session');
    stop();
  }
});

test('entering demo detaches the live observer and leaving it freshly rechecks the existing login', async () => {
  const fixture = sessionFixture();
  const stopLive = observeAuthSession(fixture.options); await flush();
  assert.equal(fixture.states.at(-1).user.role, 'officer'); assert.equal(fixture.roleReads, 1);
  const queued = [...fixture.callbacks][0];
  fixture.setPath('/ops-demo?tool=speakers');
  await queued(verified); // A queued callback may run before React effect cleanup.
  assert.equal(fixture.roleReads, 1, 'no role lookup starts once the route is demo');
  stopLive(); assert.equal(fixture.callbacks.size, 0);
  const stopDemo = observeAuthSession(fixture.options); await flush();
  assert.equal(fixture.loads, 1); assert.equal(fixture.roleReads, 1);
  stopDemo(); fixture.setPath('/ops');
  const stopRestored = observeAuthSession(fixture.options); await flush();
  assert.equal(fixture.loads, 2); assert.equal(fixture.roleReads, 2);
  assert.equal(fixture.states.at(-1).user.uid, verified.uid);
  assert.equal(fixture.states.at(-1).user.role, 'officer');
  stopRestored();
});

test('late SDK loads and role results cannot reinstate a live user after navigation or sign-out', async () => {
  const cancelled = sessionFixture(); const stopEarly = observeAuthSession(cancelled.options); stopEarly(); await flush();
  assert.equal(cancelled.loads, 0);
  for (const change of ['demo', 'signout']) {
    const fixture = sessionFixture(); let resolveRole;
    fixture.client.resolveRole = () => new Promise(resolve => { resolveRole = resolve; });
    const stop = observeAuthSession(fixture.options); await flush();
    if (change === 'demo') { fixture.setPath('/ops-demo'); stop(); }
    else { fixture.client.auth.currentUser = null; await [...fixture.callbacks][0](null); }
    const count = fixture.states.length;
    resolveRole('advisor'); await flush();
    assert.equal(fixture.states.length, count, change);
    assert(fixture.states.every(state => !state.user), change);
    stop();
  }
});

test('unverified users and unavailable role lookups receive no elevated role', async () => {
  const unverified = sessionFixture(); unverified.client.auth.currentUser = { ...verified, emailVerified: false };
  const stopUnverified = observeAuthSession(unverified.options); await flush();
  assert.equal(unverified.roleReads, 0); assert.equal(unverified.states.at(-1).user.role, ''); stopUnverified();
  const rejected = sessionFixture(); rejected.client.resolveRole = async () => { throw new Error('offline'); };
  const stopRejected = observeAuthSession(rejected.options); await flush();
  assert.equal(rejected.states.at(-1).user.role, ''); assert.equal(rejected.states.at(-1).loading, false); stopRejected();
});

test('demo API attempts fail before loading Firebase or touching any saved credential', async () => {
  let loads = 0, credentialReads = 0;
  const options = { getPathname: () => '/ops-demo?tool=speakers', loadAuth: async () => { loads++; throw new Error('must not load'); }, storage: { getItem: () => { credentialReads++; return 'fictional'; } } };
  await assert.rejects(attachRequestAuth({ headers: {} }, options), /練習模式/);
  assert.equal(loads, 0); assert.equal(credentialReads, 0);
});

test('live requests retain Firebase and legacy auth; navigation to demo cancels pending auth attachment', async () => {
  const config = { headers: {} };
  const firebase = { getPathname: () => '/ops', loadAuth: async () => ({ auth: { currentUser: { getIdToken: async () => 'fictional-firebase' } } }), storage: { getItem: () => { throw new Error('Firebase must take precedence'); } } };
  assert.equal(await attachRequestAuth(config, firebase), config); assert.equal(config.headers.Authorization, 'Bearer fictional-firebase');
  const legacy = await attachRequestAuth({}, { getPathname: () => '/admin', loadAuth: async () => ({ auth: { currentUser: null } }), storage: { getItem: key => { assert.equal(key, 'itrc_token'); return 'fictional-legacy'; } } });
  assert.equal(legacy.headers.Authorization, 'Bearer fictional-legacy');

  let pathname = '/ops', finishToken;
  const pending = attachRequestAuth({ headers: {} }, { getPathname: () => pathname, loadAuth: async () => ({ auth: { currentUser: { getIdToken: () => new Promise(resolve => { finishToken = resolve; }) } } }) });
  await flush(); pathname = '/ops-demo'; finishToken('must-not-send');
  await assert.rejects(pending, /練習模式/);
});
