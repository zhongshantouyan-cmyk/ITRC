// The embedded tools send references only. The authenticated server rereads
// each source and decides which fields can become an activity or a task.
export const HANDOFF_TOOLS = Object.freeze({
  speakers: Object.freeze({ sourceKind: 'speaker_schedule', targetKind: 'event', label: '活動' }),
  sponsors: Object.freeze({ sourceKind: 'sponsor_pipeline', targetKind: 'task', label: '任務' }),
});

export const validHandoffId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{8,120}$/.test(value);
const plainObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

export function readHandoffMessage(event, { origin, source, toolId }) {
  if (!source || !origin || origin === 'null' || event.origin !== origin || event.source !== source) return null;
  const data = event.data;
  const tool = HANDOFF_TOOLS[toolId];
  if (!tool || !plainObject(data) || data.type !== 'itrc-workspace:handoff') return null;
  const fields = ['type', 'requestId', 'sourceKind', 'sourceId', 'targetKind'];
  if (Object.keys(data).some(key => !fields.includes(key)) || !validHandoffId(data.requestId) || !validHandoffId(data.sourceId)) return null;
  if (data.sourceKind !== tool.sourceKind || data.targetKind !== tool.targetKind) return null;
  return { requestId: data.requestId, payload: { sourceKind: tool.sourceKind, sourceId: data.sourceId, targetKind: tool.targetKind } };
}

export function handoffRequest(toolId, sourceId) {
  const tool = HANDOFF_TOOLS[toolId];
  if (!tool || !validHandoffId(sourceId)) throw new Error('找不到可帶入的來源，請重新整理後再試。');
  return { sourceKind: tool.sourceKind, sourceId, targetKind: tool.targetKind };
}

export async function createSourceHandoff(execute, request) {
  const toolId = Object.keys(HANDOFF_TOOLS).find(id => HANDOFF_TOOLS[id].sourceKind === request?.sourceKind && HANDOFF_TOOLS[id].targetKind === request?.targetKind);
  const payload = handoffRequest(toolId, request?.sourceId);
  const preview = await execute('source.handoff-preview', null, payload);
  const source = preview?.record;
  if (!preview?.ok || source?.sourceKind !== payload.sourceKind || source?.sourceId !== payload.sourceId || source?.targetKind !== payload.targetKind || typeof source?.sourceRevision !== 'string' || !source.sourceRevision) {
    throw new Error('尚未讀到這筆來源的完整資料，請稍後再試。');
  }
  const result = await execute('source.handoff-apply', null, { ...payload, sourceRevision: source.sourceRevision });
  if (!result?.ok || !result.record?.id || result.targetKind !== payload.targetKind) throw new Error('尚未收到新增完成的確認。可重試帶入，同一筆來源不會重複新增。');
  return result;
}

export function handoffTargetHref(result, demo = false) {
  if (!result?.record?.id || !['event', 'task'].includes(result.targetKind)) return '';
  const params = new URLSearchParams(result.targetKind === 'event' ? { view: 'activities', event: result.record.id } : { view: 'tasks', task: result.record.id });
  return `${demo ? '/ops-demo' : '/ops'}?${params}`;
}

export function handoffSourceHref(record, demo = false) {
  const toolId = Object.keys(HANDOFF_TOOLS).find(id => HANDOFF_TOOLS[id].sourceKind === record?.sourceKind);
  if (!toolId || !validHandoffId(record?.sourceId)) return '';
  return `${demo ? '/ops-demo' : '/ops'}?${new URLSearchParams({ tool: toolId, sourceId: record.sourceId })}`;
}

export function handoffSummary(result) {
  const label = result?.targetKind === 'event' ? '活動' : '任務';
  if (result?.record?.status === 'cancelled') return `原${label}已取消，保留原紀錄。`;
  return result?.alreadyLinked || result?.created === false ? `這筆來源已加入${label}，沿用原紀錄。` : `已加入${label}，可以接著編輯與分工。`;
}

// These are deliberately fictional, static records. A demo never loads an
// iframe, Firebase source, access token or production API to show this flow.
export const DEMO_HANDOFF_SOURCES = Object.freeze({
  speakers: Object.freeze({
    id: 'demo-schedule-001', title: '看懂企業財報（虛構示範）', detail: '示範講師 · 2027/03/05 · 時間與教室待補',
    proposal: Object.freeze({ title: '看懂企業財報（虛構示範）', eventType: 'lecture', speaker: '示範講師', date: '2027-03-05', time: '', venue: '', highlights: '練習把已安排的講師課程帶入活動，接著分派任務和整理宣傳。' }),
  }),
  sponsors: Object.freeze({
    id: 'demo-sponsor-001', title: '示範書店合作（虛構示範）', detail: '合作已確認 · 提供活動贈書 · 素材與回饋待處理',
    proposal: Object.freeze({ title: '公關組｜完成示範書店合作（虛構示範）', status: 'todo', dueDate: '', notes: '合作內容：活動贈書（虛構）\n待辦：收集圖片與標誌、確認曝光內容、活動後整理照片與感謝狀。' }),
  }),
});

export function demoHandoffPreview(state, payload) {
  const toolId = Object.keys(HANDOFF_TOOLS).find(id => HANDOFF_TOOLS[id].sourceKind === payload?.sourceKind && HANDOFF_TOOLS[id].targetKind === payload?.targetKind);
  const source = DEMO_HANDOFF_SOURCES[toolId];
  if (!source || source.id !== payload.sourceId) throw new Error('練習版只接受畫面上的虛構來源。');
  const sourceKey = `demo:handoff:${payload.sourceKind}:${source.id}:${payload.targetKind}`;
  const existing = state[payload.targetKind === 'event' ? 'events' : 'tasks'].find(item => item.sourceKey === sourceKey);
  return {
    ...handoffRequest(toolId, source.id), sourceKey, sourceRevision: `fictional-v1-${source.id}`, sourceLabel: toolId === 'speakers' ? '講師與排程（虛構）' : '合作與贊助（虛構）',
    sourceUrl: '', proposal: { ...source.proposal }, existing: existing ? { id: existing.id, version: existing.version, title: existing.title, sourceChanged: false } : null,
    warnings: toolId === 'speakers' ? ['活動已先保留，時間與地點可稍後補上。'] : [],
  };
}
