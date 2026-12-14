'use strict';

// The legacy tools own these Firebase records. Read only the two known locations;
// requests identify a stable row ID, never a database path, row index or snapshot.
const {createHash} = require('node:crypto');
const {OpsError, assert} = require('./errors');
const {executeAction, find, versionCheck, touch, audit, cleanFields} = require('./domain');

const SOURCES = Object.freeze({
  speaker_schedule:{path:'activities/state',keyPath:'activities/state/weeks',tool:'speakers',label:'講師與排程'},
  sponsor_pipeline:{path:'sponsors/pipeline',keyPath:'sponsors/pipeline',tool:'sponsors',label:'合作與贊助'},
});
const TARGETS = Object.freeze({event:'events',task:'tasks'});
const FIELD_NAMES = Object.freeze({
  event:['title','eventType','date','time','venue','speaker','audience','fee','registrationUrl','highlights'],
  task:['title','notes','dueDate','eventId'],
});
const ID = /^[A-Za-z0-9_-]{8,120}$/;
const MAX_SOURCE_BYTES = 512 * 1024;
const MAX_ROWS = 1000;
const READ_TIMEOUT_MS = 10000;
const WORKSPACE = 'https://nsysu-itrc.vercel.app';

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(key => [key,canonical(value[key])]));
  return value;
}
function isObject(value) { return Boolean(value && typeof value === 'object' && !Array.isArray(value)); }
function textField(record,key,max = 2000) {
  const value = record?.[key];
  if (value === undefined || value === null) return '';
  assert(typeof value === 'string' && value.length <= max,409,'HANDOFF_SOURCE_INVALID','來源欄位格式或長度不正確，請先在原工具修正。');
  return value.trim();
}
function rows(value) {
  assert(value === undefined || value === null || typeof value === 'object',409,'HANDOFF_SOURCE_INVALID','來源資料格式不正確，請先在原工具核對。');
  const list = Array.isArray(value) ? value : Object.values(value || {});
  assert(list.length <= MAX_ROWS,409,'HANDOFF_SOURCE_LIMIT','來源資料過多，請由維護者先核對資料範圍。');
  return list.filter(isObject);
}
function byId(list,id) {
  const matches = list.filter(row => row.id === id);
  assert(matches.length > 0,404,'HANDOFF_SOURCE_NOT_FOUND','找不到這筆已儲存的來源，請重新整理原工具後再試。');
  assert(matches.length === 1,409,'HANDOFF_SOURCE_AMBIGUOUS','來源識別碼重複，請先修正原工具資料；尚未建立活動或任務。');
  return matches[0];
}
function validDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const stamp = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(stamp.valueOf()) && stamp.toISOString().slice(0,10) === value;
}
function scheduleDate(week) {
  const original = textField(week,'date',100), full = textField(week,'dateISO',100);
  // New schedules retain the explicit year selected by the officer. An old M/D
  // value or semester label is not enough evidence to guess a calendar year.
  if (validDate(original)) return !full || full === original ? original : '';
  if (!validDate(full)) return '';
  const short = /^(\d{1,2})\/(\d{1,2})$/.exec(original);
  return short && Number(short[1]) === Number(full.slice(5,7)) && Number(short[2]) === Number(full.slice(8,10)) ? full : '';
}
function validateHandoffPayload(payload,{apply = false} = {}) {
  assert(isObject(payload),400,'INVALID_PAYLOAD','資料格式不正確。');
  const permitted = apply
    ? ['sourceKind','sourceId','targetKind','sourceRevision','fields','linkTargetId','expectedTargetVersion']
    : ['sourceKind','sourceId','targetKind'];
  assert(Object.keys(payload).every(key => permitted.includes(key)),400,'HANDOFF_UNSUPPORTED_FIELD','交接只接受來源識別與活動／任務欄位，不能指定身分、來源內容或資料庫路徑。');
  assert(typeof payload.sourceKind === 'string' && Object.hasOwn(SOURCES,payload.sourceKind),400,'HANDOFF_SOURCE_KIND','請從講師排程或合作案件進入交接。');
  assert(typeof payload.sourceId === 'string' && ID.test(payload.sourceId),400,'HANDOFF_SOURCE_ID','這筆來源需要先儲存固定識別碼，請回原工具儲存後再試。');
  assert(typeof payload.targetKind === 'string' && Object.hasOwn(TARGETS,payload.targetKind),400,'HANDOFF_TARGET_KIND','請選擇建立活動或任務。');
  if (!apply) return;
  assert(typeof payload.sourceRevision === 'string' && /^[a-f0-9]{64}$/.test(payload.sourceRevision),400,'HANDOFF_REVISION_REQUIRED','請先讀取目前來源，再建立活動或任務。');
  if (payload.fields !== undefined) {
    assert(isObject(payload.fields) && Object.keys(payload.fields).every(key => FIELD_NAMES[payload.targetKind].includes(key)),400,'HANDOFF_UNSUPPORTED_FIELD','不能在交接時指定身分、完成狀態、負責人或來源證據。');
    cleanFields(TARGETS[payload.targetKind],payload.fields);
  }
  if (payload.linkTargetId !== undefined) {
    assert(typeof payload.linkTargetId === 'string' && ID.test(payload.linkTargetId),400,'INVALID_ID','目標記錄識別碼不正確。');
    assert(Number.isInteger(payload.expectedTargetVersion) && payload.expectedTargetVersion >= 1,400,'VERSION_REQUIRED','連結既有活動或任務前，請先取得目前版本。');
    assert(!payload.fields || Object.keys(payload.fields).length === 0,400,'HANDOFF_LINK_FIELDS','連結既有記錄只保存來源關聯，請在原活動或任務修改內容。');
  } else assert(payload.expectedTargetVersion === undefined,400,'HANDOFF_TARGET_REQUIRED','請先選擇要連結的活動或任務。');
}

function speakerSource(data,id) {
  assert(isObject(data),404,'HANDOFF_SOURCE_NOT_FOUND','講師排程尚無已儲存的資料。');
  const week = byId(rows(data.weeks),id);
  assert(week.off !== true,409,'HANDOFF_SOURCE_INACTIVE','這個週次標示為停課，請先在排程中確認。');
  const speakerId = textField(week,'spId',120);
  assert(speakerId,409,'HANDOFF_SOURCE_INCOMPLETE','這個週次尚未排定講師，請先完成排程再帶入工作台。');
  const speaker = byId(rows(data.pool),speakerId);
  const name = textField(speaker,'name',500);
  assert(name,409,'HANDOFF_SOURCE_INCOMPLETE','來源講師尚未填寫姓名，請先在講師池補齊。');
  const snapshot = {
    term:textField(data,'term',200),
    week:{id,label:textField(week,'label',500),date:textField(week,'date',100),dateISO:textField(week,'dateISO',100),topic:textField(week,'topic'),spId:speakerId,off:false},
    speaker:{id:speakerId,name,topic:textField(speaker,'topic'),bg:textField(speaker,'bg',4000),intro:textField(speaker,'intro',4000),form:textField(speaker,'form',500),status:textField(speaker,'status',500)},
  };
  const date = scheduleDate(week);
  const title = snapshot.week.topic || snapshot.speaker.topic || `${name}｜${snapshot.week.label || '社課'}`;
  const details = [
    [snapshot.term,snapshot.week.label].filter(Boolean).join('｜'),
    snapshot.week.date && `排程原日期：${snapshot.week.date}`,
    snapshot.speaker.form && `形式：${snapshot.speaker.form}`,
    snapshot.speaker.status && `邀約狀態：${snapshot.speaker.status}`,
    snapshot.speaker.bg && `講師背景：${snapshot.speaker.bg}`,
    snapshot.speaker.intro && `講師簡介：${snapshot.speaker.intro}`,
  ].filter(Boolean).join('\n');
  return {
    snapshot,label:['講師與排程',snapshot.term,snapshot.week.label].filter(Boolean).join('｜'),
    proposals:{
      event:{title,eventType:'lecture',speaker:name,date,time:'',venue:'',highlights:details},
      task:{title:`安排社課｜${title}`,notes:details,dueDate:''},
    },
    warnings:date ? [] : ['來源未提供一致的完整年月日，活動日期留待補齊；原排程日期已保留。'],
  };
}
function sponsorSource(data,id) {
  const source = byId(rows(data),id);
  const brand = textField(source,'brand',500);
  assert(brand,409,'HANDOFF_SOURCE_INCOMPLETE','合作案件尚未填寫廠商，請先在原工具補齊。');
  const snapshot = {id,brand,cat:textField(source,'cat',500),stage:textField(source,'stage',500),items:textField(source,'items'),note:textField(source,'note',6000),sent:textField(source,'sent',100)};
  const checks = [['assets','圖示／標誌'],['art','製圖'],['post','發文'],['photo','拍照'],['thank','感謝狀'],['report','報告']];
  for (const [key] of checks) snapshot[key] = source[key] === true;
  const checked = checks.filter(([key]) => snapshot[key]).map(([,label]) => label);
  const details = [
    `合作案件：${brand}`,
    snapshot.stage && `來源階段：${snapshot.stage}`,
    snapshot.items && `品項／數量：${snapshot.items}`,
    snapshot.note && `備註／權益：${snapshot.note}`,
    snapshot.sent && `原寄信日：${snapshot.sent}`,
    checked.length && `原案件已勾選：${checked.join('、')}`,
  ].filter(Boolean).join('\n');
  return {
    snapshot,label:`合作與贊助｜${brand}`,
    proposals:{
      event:{title:`合作活動｜${brand}`,eventType:'activity',date:'',time:'',venue:'',highlights:details},
      task:{title:`合作跟進｜${brand}`,notes:details,dueDate:''},
    },
    warnings:['已結案','婉拒'].includes(snapshot.stage) ? ['原合作案件已結案或婉拒；帶入工作台不會替來源或新任務變更完成狀態。'] : [],
  };
}

async function defaultReadRTDB(path) {
  assert(require('../firebase').isInitialized(),409,'HANDOFF_SOURCE_UNAVAILABLE','講師與合作資料連線尚未就緒，請由維護者檢查原工具連線。');
  return (await require('firebase-admin').database().ref(path).once('value')).val();
}
function createSourceHandoff({readRTDB = defaultReadRTDB} = {}) {
  async function read(payload,stamp) {
    const config = SOURCES[payload.sourceKind];
    let timer, data;
    try {
      data = await Promise.race([
        Promise.resolve().then(() => readRTDB(config.path)),
        new Promise((_,reject) => {timer = setTimeout(() => reject(new OpsError(502,'HANDOFF_SOURCE_UNAVAILABLE','來源讀取逾時，請稍後再試；尚未建立活動或任務。')),READ_TIMEOUT_MS);}),
      ]);
    } catch (error) {
      if (error instanceof OpsError) throw error;
      throw new OpsError(502,'HANDOFF_SOURCE_UNAVAILABLE','無法讀取已儲存的來源，請檢查原工具連線後再試。');
    } finally { clearTimeout(timer); }
    let bytes;
    try {bytes = Buffer.byteLength(JSON.stringify(data ?? null));}
    catch {throw new OpsError(409,'HANDOFF_SOURCE_INVALID','來源資料格式不正確。');}
    assert(bytes <= MAX_SOURCE_BYTES,409,'HANDOFF_SOURCE_LIMIT','來源資料過大，請由維護者先核對資料範圍。');
    const source = payload.sourceKind === 'speaker_schedule' ? speakerSource(data,payload.sourceId) : sponsorSource(data,payload.sourceId);
    const revision = createHash('sha256').update(JSON.stringify(canonical({sourceKind:payload.sourceKind,sourceId:payload.sourceId,snapshot:source.snapshot}))).digest('hex');
    return {
      sourceKind:payload.sourceKind,sourceId:payload.sourceId,
      sourceKey:`firebase:${config.keyPath}:id:${payload.sourceId}`,
      sourceRevision:revision,sourceLabel:source.label,
      sourceUrl:`${WORKSPACE}/ops?tool=${config.tool}&sourceId=${encodeURIComponent(payload.sourceId)}`,
      sourceDate:new Date(Date.parse(stamp) + 8 * 60 * 60 * 1000).toISOString().slice(0,10),
      snapshot:source.snapshot,proposals:source.proposals,warnings:source.warnings,
    };
  }
  return {read};
}
function existingTarget(state,source,targetKind) {
  const matches = state[TARGETS[targetKind]].filter(row => (row.handoffSources || []).some(item => item.sourceKey === source.sourceKey));
  assert(matches.length <= 1,409,'HANDOFF_TARGET_AMBIGUOUS','同一來源已關聯多筆目標，請先核對既有活動或任務；不會再建立重複記錄。');
  const record = matches[0];
  return record ? {record,evidence:record.handoffSources.find(item => item.sourceKey === source.sourceKey)} : null;
}
function handoffPreview(state,source,targetKind) {
  const existing = existingTarget(state,source,targetKind);
  const proposal = cleanFields(TARGETS[targetKind],source.proposals[targetKind]);
  return {
    sourceKind:source.sourceKind,sourceId:source.sourceId,sourceKey:source.sourceKey,sourceRevision:source.sourceRevision,
    sourceLabel:source.sourceLabel,sourceUrl:source.sourceUrl,targetKind,proposal,
    existing:existing ? {id:existing.record.id,version:existing.record.version,title:existing.record.title,sourceChanged:existing.evidence.sourceRevision !== source.sourceRevision} : null,
    warnings:[...source.warnings],
  };
}
function applyHandoff(state,source,payload,actor,stamp) {
  assert(payload.sourceRevision === source.sourceRevision,409,'HANDOFF_SOURCE_CHANGED','來源在讀取後已變更，請重新帶入以取得目前內容；尚未新增或覆寫。');
  const existing = existingTarget(state,source,payload.targetKind);
  if (existing) {
    assert(!payload.linkTargetId || payload.linkTargetId === existing.record.id,409,'HANDOFF_ALREADY_LINKED','這筆來源已連到另一筆活動或任務，請先查看既有記錄。');
    const sourceChanged = existing.evidence.sourceRevision !== source.sourceRevision;
    return {ok:true,record:existing.record,targetKind:payload.targetKind,created:false,alreadyLinked:true,sourceChanged,
      warnings:[...source.warnings,...(sourceChanged ? ['來源已有更新，保留工作台目前內容；請開啟既有記錄核對，不會重複建立或覆寫人工進度。'] : [])]};
  }
  const {sourceKind,sourceId,sourceKey,sourceRevision,sourceLabel,sourceUrl,sourceDate,snapshot} = source;
  const evidence = {sourceKind,sourceId,sourceKey,sourceRevision,sourceLabel,sourceUrl,sourceDate,snapshot,linkedAt:stamp,linkedByEmail:actor.email};
  let record;
  if (payload.linkTargetId) {
    record = find(state,TARGETS[payload.targetKind],payload.linkTargetId);
    versionCheck(record,payload.expectedTargetVersion);
    assert((record.handoffSources || []).length < 50,409,'HANDOFF_LINK_LIMIT','這筆記錄的來源關聯已達上限，請先由維護者核對。');
    const from = record.version;
    record.handoffSources = [...(record.handoffSources || []),evidence];
    touch(record,stamp);
    audit(state,actor,'source.handoff-link',record,from,stamp,`連結來源：${sourceLabel}`);
  } else {
    const fields = {...source.proposals[payload.targetKind],...payload.fields,ownerPersonId:'',ownerEmail:'',sourceLabel,sourceUrl,sourceRevision,sourceDate};
    record = executeAction(state,{action:`${payload.targetKind}.create`,payload:fields},actor,stamp).record;
    Object.assign(record,{sourceKind,sourceId,sourceKey,handoffSources:[evidence]});
    audit(state,actor,'source.handoff-create',record,0,stamp,`由來源建立${payload.targetKind === 'event' ? '活動' : '任務'}：${sourceLabel}`);
  }
  return {ok:true,record,targetKind:payload.targetKind,created:!payload.linkTargetId,linked:Boolean(payload.linkTargetId),alreadyLinked:false,warnings:[...source.warnings]};
}

module.exports = {createSourceHandoff,validateHandoffPayload,handoffPreview,applyHandoff};
