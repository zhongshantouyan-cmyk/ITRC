#!/usr/bin/env node
'use strict';

// Read process environment only. Never contact providers or print credentials.
const { getIntegrationStatus } = require('../server/ops/providers');
const args = process.argv.slice(2);
if (args.some(arg => arg !== '--json')) {
  process.stderr.write('Usage: node scripts/check-ops-integrations.cjs [--json]\n');
  process.exitCode = 2;
} else {
  const status = getIntegrationStatus(process.env);
  const result = Object.fromEntries(Object.entries(status).map(([name, value]) => [name, {
    configured: value.configured === true,
    status: value.status,
    missing: [...(value.missing || [])],
    invalid: [],
    verified: false,
  }]));
  // The provider adapter only checks the OAuth application's environment.
  // Persisting/using that connection also requires the same encryption key as
  // ops-connection.js. Validate syntax without opening the token store or
  // printing the key. A usable static test token needs no persistence key.
  if (status.canva?.requiresConnection) {
    const value = process.env.OPS_TOKEN_ENCRYPTION_KEY || '';
    if (!value.trim()) {
      result.canva.missing.push('OPS_TOKEN_ENCRYPTION_KEY');
      result.canva.configured = false;
      if (result.canva.status !== 'configuration_invalid') result.canva.status = 'blocked_configuration';
    } else {
      const decoded = Buffer.from(value, 'base64');
      if (decoded.length !== 32 || decoded.toString('base64') !== value) {
        result.canva.invalid.push('OPS_TOKEN_ENCRYPTION_KEY');
        result.canva.configured = false;
        result.canva.status = 'configuration_invalid';
      }
    }
  }
  if (args.includes('--json')) process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  else {
    for (const [name, value] of Object.entries(result)) {
      process.stdout.write(name + ': ' + value.status + '\n');
      if (value.missing.length) process.stdout.write('  需設定：' + value.missing.join('、') + '\n');
      if (value.invalid.length) process.stdout.write('  格式需修正：' + value.invalid.join('、') + '\n');
    }
    process.stdout.write('只檢查設定完整性；未呼叫外部服務，未驗證帳號權益。\n');
  }
  if (Object.values(result).some(value => !value.configured)) process.exitCode = 1;
}
