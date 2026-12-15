'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {spawnSync} = require('node:child_process');
const {join} = require('node:path');

const script = join(__dirname,'check-ops-integrations.cjs');
function configuration(overrides = {}) {
  return {
    OPENAI_API_KEY:'fixture-ai-secret-never-print',OPENAI_MODEL:'fixture-model',
    CANVA_CLIENT_ID:'fixture-client',CANVA_CLIENT_SECRET:'fixture-client-secret-never-print',
    CANVA_REDIRECT_URI:'https://example.invalid/canva/callback',CANVA_GENERATION_MODE:'editable_import',
    GOOGLE_SHEETS_ACCESS_TOKEN:'fixture-sheets-secret-never-print',
    OPS_SHEET_SOURCES_JSON:JSON.stringify([{id:'events',name:'Fictional sheet',spreadsheetId:'fictional-sheet-0001',range:'Events!A1:C4',kind:'events',columns:{sourceKey:'id',title:'title'}}]),
    ...overrides,
  };
}
function run(env,args = ['--json']) {
  // Supply only fictional process variables; never inherit deployment secrets.
  const result = spawnSync(process.execPath,[script,...args],{env,encoding:'utf8',timeout:10000});
  assert.ifError(result.error);
  assert.doesNotMatch(result.stdout + result.stderr,/fixture-(?:ai|client|sheets)-secret-never-print/);
  return result;
}

test('OAuth application configuration alone cannot pass without the persistence encryption key',() => {
  const result = run(configuration());
  assert.equal(result.status,1);
  const data = JSON.parse(result.stdout);
  assert.equal(data.drafting.configured,true);
  assert.equal(data.sheets.configured,true);
  assert.equal(data.canva.configured,false);
  assert.equal(data.canva.status,'blocked_configuration');
  assert.deepEqual(data.canva.missing,['OPS_TOKEN_ENCRYPTION_KEY']);
});

test('invalid and noncanonical keys fail without reflecting secret values',() => {
  for (const key of ['invalid-private-key-never-print',Buffer.alloc(31,3).toString('base64'),Buffer.alloc(32,3).toString('base64') + '\n']) {
    const result = run(configuration({OPS_TOKEN_ENCRYPTION_KEY:key}));
    assert.equal(result.status,1);
    assert.ok(!result.stdout.includes(key));
    const data = JSON.parse(result.stdout);
    assert.equal(data.canva.status,'configuration_invalid');
    assert.deepEqual(data.canva.invalid,['OPS_TOKEN_ENCRYPTION_KEY']);
  }
});

test('complete environment configuration remains explicitly unverified',() => {
  const key = Buffer.alloc(32,7).toString('base64');
  const result = run(configuration({OPS_TOKEN_ENCRYPTION_KEY:key}));
  assert.equal(result.status,0);
  assert.ok(!result.stdout.includes(key));
  for (const value of Object.values(JSON.parse(result.stdout))) {
    assert.equal(value.configured,true);
    assert.equal(value.verified,false);
    assert.equal(value.status,'configured_unverified');
  }
});

test('a static test token does not require OAuth storage; invalid command options do not inspect secrets',() => {
  const result = run(configuration({CANVA_ACCESS_TOKEN:'fixture-static-token-never-print'}));
  assert.equal(result.status,0);
  assert.doesNotMatch(result.stdout,/fixture-static-token-never-print/);
  assert.equal(JSON.parse(result.stdout).canva.verified,false);
  const invalid = run(configuration(),['--show-secrets']);
  assert.equal(invalid.status,2);
  assert.equal(invalid.stdout,'');
  assert.match(invalid.stderr,/Usage:/);
});
