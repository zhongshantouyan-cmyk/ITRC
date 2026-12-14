'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const {mkdtemp,rm} = require('node:fs/promises');
const {tmpdir} = require('node:os');
const {join} = require('node:path');
const {createClient} = require('@libsql/client');
const express = require('express');
const {createOpsService} = require('./service');
const {createOpsRouter} = require('./index');
const {actorFromIdentity} = require('./auth');
const {createPreviewWriteGuard} = require('../preview-policy');

const identity = email => ({uid:email,email,email_verified:true,name:'示範幹部'});
const officer = actorFromIdentity(identity('officer@example.invalid'),'officer',{});
const colleague = actorFromIdentity(identity('colleague@example.invalid'),'officer',{});
const advisor = actorFromIdentity(identity('advisor@example.invalid'),'advisor',{});
const providers = {getIntegrationStatus:() => ({})};
const weekId = 'week-fixture-0001', sponsorId = 'sponsor-fixture-0001';
const speakerCommand = {sourceKind:'speaker_schedule',sourceId:weekId,targetKind:'event'};
const sponsorCommand = {sourceKind:'sponsor_pipeline',sourceId:sponsorId,targetKind:'task'};

function sources() {
  return {
    'activities/state':{
      term:'115-1',
      pool:[{id:'speaker-1',name:'範例講師',topic:'資產配置入門',bg:'範例單位',intro:'僅用於隔離測試。',form:'實體',status:'已確認',contact:'private-speaker@example.invalid',note:'不應自動複製的私人聯絡筆記'}],
      weeks:[{id:weekId,label:'第1週',date:'9/16',spId:'speaker-1',off:false,topic:''}],
    },
    'sponsors/pipeline':[{id:sponsorId,brand:'範例廠商',stage:'洽談中',items:'文具 10 份',note:'活動後回傳成果報告',email:'private-sponsor@example.invalid',assets:true,post:false}],
  };
}
async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(),'itrc-handoff-'));
  const dbPath = join(dir,'test.db');
  const db = createClient({url:`file:${dbPath}`});
  const data = sources(), reads = [];
  const readRTDB = async location => {reads.push(location);return structuredClone(data[location]);};
  const now = () => '2030-01-01T18:00:00.000Z';
  const service = createOpsService({db,providers,readRTDB,env:{},now});
  await service.ready;
  t.after(async () => {db.close();await rm(dir,{recursive:true,force:true});});
  const action = (name,payload,actor = officer,key = randomUUID(),record) => service.action(actor,{action:name,payload,idempotencyKey:key,id:record?.id,expectedVersion:record?.version});
  const preview = async (payload = speakerCommand) => (await action('source.handoff-preview',payload)).record;
  const apply = async (payload = speakerCommand,extra = {},actor = officer,key) => {
    const value = await preview(payload);
    return action('source.handoff-apply',{...payload,sourceRevision:value.sourceRevision,...extra},actor,key);
  };
  return {db,dbPath,data,reads,readRTDB,now,service,action,preview,apply};
}

test('speaker handoff uses the stored schedule and leaves unknown dates, owners and approval unset',async t => {
  const f = await fixture(t);
  const preview = await f.preview();
  assert.equal(preview.proposal.title,'資產配置入門');
  assert.equal(preview.proposal.speaker,'範例講師');
  assert.equal(preview.proposal.date,'');
  assert.equal(preview.existing,null);
  assert.ok(preview.warnings.some(value => value.includes('年月日')));
  assert.deepEqual(f.reads,['activities/state']);
  assert.equal((await f.service.store.read()).events.length,0);
  const result = await f.action('source.handoff-apply',{...speakerCommand,sourceRevision:preview.sourceRevision});
  assert.equal(result.created,true);
  assert.equal(result.record.title,'資產配置入門');
  assert.equal(result.record.ownerEmail,'');
  assert.equal(result.record.ownerPersonId,'');
  assert.equal(result.record.status,'todo');
  assert.equal(result.record.confirmationStatus,'draft');
  assert.equal(result.record.sourceKind,'speaker_schedule');
  assert.equal(result.record.sourceId,weekId);
  assert.equal(result.record.sourceDate,'2030-01-02');
  assert.equal(result.record.sourceRevision,preview.sourceRevision);
  assert.match(result.record.sourceUrl,/\/ops\?tool=speakers&sourceId=week-fixture-0001$/);
  assert.equal(result.record.handoffSources[0].snapshot.week.date,'9/16');
  assert.equal(result.record.handoffSources[0].linkedByEmail,officer.email);
  const saved = await f.service.store.read();
  assert.equal(saved.events.length,1);
  assert.equal(saved.tasks.length,0);
  assert.equal(saved.posts.length,0);
  assert.equal(saved.jobs.length,0);
  assert.doesNotMatch(JSON.stringify({preview,saved}),/private-speaker|私人聯絡筆記/);
  assert.deepEqual(f.data,sources()); // The bridge never writes back to Firebase.
});

test('only explicit consistent calendar dates are carried over; no semester-to-year inference',async t => {
  const f = await fixture(t);
  const week = f.data['activities/state'].weeks[0];
  week.dateISO = '2026-09-16';
  assert.equal((await f.preview()).proposal.date,'2026-09-16');
  week.date = '9/17';
  assert.equal((await f.preview()).proposal.date,'');
  week.date = '2026-09-16';
  assert.equal((await f.preview()).proposal.date,'2026-09-16');
  week.date = '2026-02-30';week.dateISO = '';
  assert.equal((await f.preview()).proposal.date,'');
});

test('a changed source, duplicated source ID or missing assigned speaker cannot create a stale event',async t => {
  const f = await fixture(t);
  const preview = await f.preview();
  f.data['activities/state'].pool[0].topic = '來源已改版';
  await assert.rejects(f.action('source.handoff-apply',{...speakerCommand,sourceRevision:preview.sourceRevision}),{code:'HANDOFF_SOURCE_CHANGED'});
  assert.equal((await f.service.store.read()).events.length,0);
  const current = await f.preview();
  f.data['activities/state'].weeks.push({...f.data['activities/state'].weeks[0]});
  await assert.rejects(f.action('source.handoff-apply',{...speakerCommand,sourceRevision:current.sourceRevision}),{code:'HANDOFF_SOURCE_AMBIGUOUS'});
  f.data['activities/state'].weeks.pop();
  f.data['activities/state'].weeks[0].off = true;
  await assert.rejects(f.preview(),{code:'HANDOFF_SOURCE_INACTIVE'});
  f.data['activities/state'].weeks[0].off = false;
  f.data['activities/state'].pool = [];
  await assert.rejects(f.preview(),{code:'HANDOFF_SOURCE_NOT_FOUND'});
  assert.equal((await f.service.store.read()).events.length,0);
});

test('source locations, snapshots, roles, owners and completion flags cannot be supplied by the browser',async t => {
  const f = await fixture(t);
  for (const payload of [
    {...speakerCommand,sourceKind:'roles'},
    {...speakerCommand,sourceKind:'constructor'},
    {...speakerCommand,sourceId:'../../roles'},
    {...speakerCommand,sourceId:'0'},
    {...speakerCommand,path:'roles'},
    {...speakerCommand,snapshot:{title:'fake'}},
    {...speakerCommand,actor:{role:'advisor'}},
    {...speakerCommand,sourceRevision:'anything'},
  ]) await assert.rejects(f.preview(payload));
  assert.equal(f.reads.length,0);
  const preview = await f.preview();
  for (const fields of [
    {ownerEmail:advisor.email},{status:'done'},{sourceKey:'forged'},{sourceUrl:'https://example.invalid/fake'},
    {handoffSources:[]},{confirmationStatus:'confirmed'},
  ]) await assert.rejects(f.action('source.handoff-apply',{...speakerCommand,sourceRevision:preview.sourceRevision,fields}),{code:'HANDOFF_UNSUPPORTED_FIELD'});
  assert.equal(f.reads.length,1);
  assert.equal((await f.service.store.read()).events.length,0);
});

test('separate officers and operation keys create one task; later source and manual progress edits are preserved',async t => {
  const f = await fixture(t);
  const preview = await f.preview(sponsorCommand);
  const payload = {...sponsorCommand,sourceRevision:preview.sourceRevision};
  const responses = await Promise.all([
    f.action('source.handoff-apply',payload,officer),
    f.action('source.handoff-apply',payload,colleague),
  ]);
  assert.equal(responses.filter(result => result.created).length,1);
  assert.equal(responses.filter(result => result.alreadyLinked).length,1);
  assert.equal(responses[0].record.id,responses[1].record.id);
  let task = (await f.action('task.update',{title:'幹部已調整的任務',notes:'保留人工補充',status:'done'},officer,randomUUID(),responses[0].record)).record;
  f.data['sponsors/pipeline'].unshift({id:'sponsor-unrelated-2',brand:'另一家',stage:'待寄信'});
  f.data['sponsors/pipeline'][1].note = '來源的權益也改了';
  const changed = await f.preview(sponsorCommand);
  assert.equal(changed.existing.id,task.id);
  assert.equal(changed.existing.sourceChanged,true);
  const repeated = await f.action('source.handoff-apply',{...sponsorCommand,sourceRevision:changed.sourceRevision});
  assert.equal(repeated.alreadyLinked,true);
  assert.equal(repeated.sourceChanged,true);
  assert.equal(repeated.record.status,'done');
  assert.equal(repeated.record.title,'幹部已調整的任務');
  assert.equal(repeated.record.notes,'保留人工補充');
  assert.equal(repeated.record.version,task.version);
  const saved = await f.service.store.read();
  assert.equal(saved.tasks.length,1);
  assert.equal(saved.audit.filter(item => item.action === 'source.handoff-create').length,1);
  assert.doesNotMatch(JSON.stringify(saved),/private-sponsor/);
});

test('array reordering, same-brand cases and separate target kinds keep distinct stable identities',async t => {
  const f = await fixture(t);
  const first = await f.apply(sponsorCommand);
  const another = {...f.data['sponsors/pipeline'][0],id:'sponsor-fixture-0002'};
  f.data['sponsors/pipeline'] = {b:another,a:f.data['sponsors/pipeline'][0]};
  const repeated = await f.apply(sponsorCommand);
  const second = await f.apply({...sponsorCommand,sourceId:another.id});
  const event = await f.apply({...sponsorCommand,targetKind:'event'});
  assert.equal(repeated.record.id,first.record.id);
  assert.notEqual(second.record.id,first.record.id);
  assert.equal(second.created,true);
  assert.equal(event.targetKind,'event');
  assert.equal(event.record.eventType,'activity');
  assert.equal(event.record.date,'');
  const saved = await f.service.store.read();
  assert.equal(saved.tasks.length,2);
  assert.equal(saved.events.length,1);
});

test('the durable result survives a lost response and source removal; restart still deduplicates new requests',async t => {
  const f = await fixture(t);
  const preview = await f.preview(sponsorCommand);
  const key = randomUUID();
  const payload = {...sponsorCommand,sourceRevision:preview.sourceRevision};
  const first = await f.action('source.handoff-apply',payload,officer,key);
  const original = f.data['sponsors/pipeline'];
  f.data['sponsors/pipeline'] = null;
  const db = createClient({url:`file:${f.dbPath}`});
  t.after(() => db.close());
  const restarted = createOpsService({db,providers,readRTDB:f.readRTDB,env:{},now:f.now});
  await restarted.ready;
  const before = f.reads.length;
  const replay = await restarted.action(officer,{action:'source.handoff-apply',payload,idempotencyKey:key});
  assert.equal(replay.replayed,true);
  assert.equal(replay.record.id,first.record.id);
  assert.equal(f.reads.length,before);
  await assert.rejects(restarted.action(officer,{action:'source.handoff-apply',payload:{...payload,fields:{title:'changed'}},idempotencyKey:key}),{code:'IDEMPOTENCY_CONFLICT'});
  f.data['sponsors/pipeline'] = original;
  const other = await restarted.action(colleague,{action:'source.handoff-apply',payload,idempotencyKey:randomUUID()});
  assert.equal(other.alreadyLinked,true);
  assert.equal(other.record.id,first.record.id);
  assert.equal((await restarted.store.read()).tasks.length,1);
});

test('linking an existing record is version checked, keeps its source and content, and prevents retargeting',async t => {
  const f = await fixture(t);
  const task = (await f.action('task.create',{title:'已有人維護',notes:'不要覆寫',sourceUrl:'https://example.invalid/master',sourceLabel:'原始主表'})).record;
  const preview = await f.preview(sponsorCommand);
  const payload = {...sponsorCommand,sourceRevision:preview.sourceRevision,linkTargetId:task.id,expectedTargetVersion:task.version};
  const updated = (await f.action('task.update',{notes:'新版本人工內容'},officer,randomUUID(),task)).record;
  await assert.rejects(f.action('source.handoff-apply',payload),{code:'VERSION_CONFLICT'});
  const linked = await f.action('source.handoff-apply',{...payload,expectedTargetVersion:updated.version});
  assert.equal(linked.created,false);
  assert.equal(linked.linked,true);
  assert.equal(linked.record.id,task.id);
  assert.equal(linked.record.notes,'新版本人工內容');
  assert.equal(linked.record.sourceLabel,'原始主表');
  assert.equal(linked.record.sourceUrl,'https://example.invalid/master');
  assert.equal(linked.record.handoffSources[0].sourceId,sponsorId);
  const another = (await f.action('task.create',{title:'另一筆任務'})).record;
  await assert.rejects(f.action('source.handoff-apply',{...payload,linkTargetId:another.id,expectedTargetVersion:another.version}),{code:'HANDOFF_ALREADY_LINKED'});
});

test('departed officers cannot read sources, apply a preview or replay a formerly authorized result',async t => {
  const f = await fixture(t);
  const preview = await f.preview();
  const payload = {...speakerCommand,sourceRevision:preview.sourceRevision}, key = randomUUID();
  await f.action('source.handoff-apply',payload,officer,key);
  const people = [{personId:'ITRC-P0001',name:'離任測試',email:officer.email,status:'retired'}];
  const peoplePreview = (await f.action('people.import-preview',{people},advisor)).record;
  await f.action('people.import-apply',{people,previewToken:peoplePreview.previewToken},advisor);
  const before = f.reads.length;
  await assert.rejects(f.preview(),{code:'PERSON_ACCESS_REVOKED'});
  await assert.rejects(f.action('source.handoff-apply',payload),{code:'PERSON_ACCESS_REVOKED'});
  await assert.rejects(f.action('source.handoff-apply',payload,officer,key),{code:'PERSON_ACCESS_REVOKED'});
  assert.equal(f.reads.length,before);
});

test('a source failure is sanitized and cannot be confused with a successful handoff',async t => {
  const f = await fixture(t);
  const service = createOpsService({db:f.db,providers,env:{},readRTDB:async () => {throw Error('Bearer secret-token private source path');}});
  await service.ready;
  await assert.rejects(service.action(officer,{action:'source.handoff-preview',payload:speakerCommand,idempotencyKey:randomUUID()}),error => {
    assert.equal(error.code,'HANDOFF_SOURCE_UNAVAILABLE');
    assert.doesNotMatch(error.message,/secret-token|private source path/);
    return true;
  });
  assert.equal((await service.store.read()).events.length,0);
});

test('handoff HTTP actions inherit verified identity and preview write isolation',async t => {
  const f = await fixture(t);
  const firebase = {
    verifyFirebaseToken:async token => {if (token !== 'firebase-test') throw Error('invalid');return identity(officer.email);},
    resolveRole:async () => 'officer',
  };
  const app = express();
  app.use('/live',createOpsRouter({db:f.db,providers,readRTDB:f.readRTDB,firebase,env:{}}));
  app.use('/preview',createPreviewWriteGuard({VERCEL_ENV:'preview'}),createOpsRouter({db:f.db,providers,readRTDB:f.readRTDB,firebase,env:{VERCEL_ENV:'preview'}}));
  const server = app.listen(0,'127.0.0.1');
  await new Promise(resolve => server.once('listening',resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const post = (path,token,body) => fetch(`${origin}${path}/actions`,{method:'POST',headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'},body:JSON.stringify(body)});
  const command = {action:'source.handoff-preview',payload:speakerCommand,idempotencyKey:randomUUID(),actor:{role:'advisor',email:advisor.email}};
  assert.equal((await post('/live','legacy-token',command)).status,401);
  assert.equal(f.reads.length,0);
  const preview = await post('/live','firebase-test',command);
  assert.equal(preview.status,200);
  assert.equal((await preview.json()).record.targetKind,'event');
  const applyCommand = {...command,action:'source.handoff-apply',payload:{...speakerCommand,sourceRevision:(await f.preview()).sourceRevision}};
  const applied = await post('/live','firebase-test',applyCommand);
  assert.equal(applied.status,200);
  assert.equal((await applied.json()).record.createdByEmail,officer.email);
  const before = f.reads.length;
  const blocked = await post('/preview','firebase-test',applyCommand);
  assert.equal(blocked.status,503);
  assert.equal((await blocked.json()).code,'PREVIEW_READ_ONLY');
  assert.equal(f.reads.length,before);
});
