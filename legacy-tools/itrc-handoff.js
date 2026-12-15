/* Same-origin, reference-only bridge. Authentication stays in the workspace;
   no token, actor or editable source snapshot is sent through postMessage. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ITRCHandoff = factory();
})(typeof globalThis === 'object' ? globalThis : this, function () {
  function validId(value) { return typeof value === 'string' && /^[A-Za-z0-9_-]{8,120}$/.test(value); }
  function newId() {
    return typeof globalThis.crypto?.randomUUID === 'function' ? globalThis.crypto.randomUUID() : 'itrc-' + Date.now() + '-' + Math.random().toString(36).slice(2, 14);
  }
  function ensureIds(rows) {
    rows.forEach(function (row) { if (row && typeof row === 'object' && !row.id) row.id = newId(); });
    return rows;
  }
  function hydrateIds(rows, namespace) {
    function canonical(value) {
      if (Array.isArray(value)) return value.map(canonical);
      if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(function (key) { return [key, canonical(value[key])]; }));
      return value;
    }
    rows.forEach(function (row, index) {
      if (!row || typeof row !== 'object' || row.id) return;
      // Two officers opening the same pre-ID snapshot must assign the same
      // identifier. New rows use UUIDs; stored IDs are never recomputed.
      var text = namespace + ':' + index + ':' + JSON.stringify(canonical(row)), first = 2166136261, second = 5381;
      for (var i = 0; i < text.length; i += 1) { first = Math.imul(first ^ text.charCodeAt(i), 16777619); second = Math.imul(second ^ text.charCodeAt(i), 1597334677); }
      row.id = 'legacy-' + (first >>> 0).toString(16).padStart(8, '0') + (second >>> 0).toString(16).padStart(8, '0');
    });
    return rows;
  }
  function embedded(win) {
    return !!(win && win.parent && win.parent !== win && win.location && /^https?:$/.test(win.location.protocol));
  }
  function validPayload(payload) {
    var targets = { speaker_schedule: 'event', sponsor_pipeline: 'task' };
    return !!(payload && validId(payload.sourceId) && Object.hasOwn(targets, payload.sourceKind) && targets[payload.sourceKind] === payload.targetKind);
  }
  function request(payload, dependencies) {
    var deps = dependencies || {}, win = deps.window || window;
    if (!embedded(win)) return Promise.reject(new Error('請從社團工作台開啟此工具，再加入活動或任務。'));
    if (!validPayload(payload)) return Promise.reject(new Error('來源資料尚未完整儲存，請重新整理後再試。'));
    var requestId = newId(), origin = win.location.origin;
    return new Promise(function (resolve, reject) {
      var timer;
      function cleanup() { win.clearTimeout(timer); win.removeEventListener('message', receive); }
      function receive(event) {
        if (event.origin !== origin || event.source !== win.parent || event.data?.type !== 'itrc-workspace:handoff-result' || event.data.requestId !== requestId) return;
        cleanup();
        if (event.data.ok === true && event.data.result?.record?.id && event.data.result.targetKind === payload.targetKind) resolve(event.data.result);
        else reject(new Error(typeof event.data.error === 'string' ? event.data.error.slice(0, 500) : '尚未收到儲存完成的確認，請重試。'));
      }
      win.addEventListener('message', receive);
      timer = win.setTimeout(function () {
        cleanup(); reject(new Error('尚未收到工作台回覆。請重新整理後查看，或重試帶入；同一筆來源不會重複新增。'));
      }, deps.timeoutMs || 45000);
      try { win.parent.postMessage({ type: 'itrc-workspace:handoff', requestId: requestId, sourceKind: payload.sourceKind, sourceId: payload.sourceId, targetKind: payload.targetKind }, origin); }
      catch (_error) { cleanup(); reject(new Error('無法連接工作台，請重新開啟此工具。')); }
    });
  }
  async function sendSavedSource(options, dependencies) {
    var deps = dependencies || {}, win = deps.window || window, cloud = options.cloud;
    if (!embedded(win)) throw new Error('請從社團工作台開啟此工具，再加入活動或任務。');
    if (!validPayload(options.payload)) throw new Error('來源資料尚未完整儲存，請重新整理後再試。');
    if (!cloud || cloud.isLocal() || !cloud.isReady()) throw new Error('請先登入並等候共用資料載入；本機測試資料不會帶入正式工作台。');
    if (await options.save() !== true) throw new Error('來源尚未儲存到雲端，這次沒有帶入工作台。請確認連線後重試。');
    if (cloud.isLocal() || !cloud.isReady()) throw new Error('登入或連線狀態已變更，請確認後重試帶入。');
    return request(options.payload, deps);
  }
  function resultHref(result) {
    if (!result?.record?.id || !['event', 'task'].includes(result.targetKind)) return '';
    return '/ops?' + new URLSearchParams(result.targetKind === 'event' ? { view: 'activities', event: result.record.id } : { view: 'tasks', task: result.record.id }).toString();
  }
  return { ensureIds: ensureIds, hydrateIds: hydrateIds, newId: newId, validId: validId, request: request, sendSavedSource: sendSavedSource, resultHref: resultHref, isEmbedded: function () { return embedded(window); } };
});
