// Keep the practice route independent of the live Firebase session. Loading
// this module itself does not initialize Firebase or inspect stored credentials.
export function isOpsDemoPath(value) {
  if (typeof value !== 'string') return false;
  let pathname = value.split(/[?#]/, 1)[0];
  try { pathname = decodeURIComponent(pathname); } catch { return false; }
  return /^\/ops-demo(?:\/|$)/i.test(pathname);
}

const browserPathname = () => globalThis.window?.location?.pathname || '';
const loggedOut = () => ({ user: null, loading: false });

export async function loadLiveAuth() {
  const [client, sdk] = await Promise.all([import('../firebase.js'), import('firebase/auth')]);
  return { ...client, subscribe: callback => sdk.onAuthStateChanged(client.auth, callback) };
}

export function observeAuthSession({ onState, loadAuth = loadLiveAuth, getPathname = browserPathname }) {
  let active = true, revision = 0, unsubscribe = () => {};
  const allowed = () => active && !isOpsDemoPath(getPathname());
  if (!allowed()) { onState(loggedOut()); return () => { active = false; }; }
  Promise.resolve().then(() => allowed() ? loadAuth() : null).then(client => {
    if (!client || !allowed()) return;
    unsubscribe = client.subscribe(async user => {
      if (!allowed()) return;
      const currentRevision = ++revision;
      if (!user) { onState(loggedOut()); return; }
      onState({ user: null, loading: true });
      let role = '';
      try { if (user.emailVerified) role = await client.resolveRole(user.email); } catch { /* No role is granted on an unavailable source. */ }
      if (!allowed() || currentRevision !== revision || client.auth.currentUser?.uid !== user.uid) return;
      onState({ user: { uid: user.uid, email: user.email, name: user.displayName || user.email, role }, loading: false });
    });
  }).catch(() => { if (allowed()) onState(loggedOut()); });
  return () => { active = false; revision++; unsubscribe(); };
}

export async function attachRequestAuth(config, { loadAuth = loadLiveAuth, getPathname = browserPathname, storage } = {}) {
  const assertLive = () => {
    if (isOpsDemoPath(getPathname())) throw new Error('練習模式只使用虛構資料，不會連接正式服務。');
  };
  assertLive();
  const { auth } = await loadAuth();
  assertLive();
  const current = auth.currentUser;
  const token = current ? await current.getIdToken() : (storage || globalThis.localStorage).getItem('itrc_token');
  assertLive();
  if (token) { config.headers ||= {}; config.headers.Authorization = `Bearer ${token}`; }
  return config;
}
