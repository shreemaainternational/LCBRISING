import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';

const moduleUrl = new URL('../src/lib/env.ts', import.meta.url).href;
const jwt = (ref) => `header.${Buffer.from(JSON.stringify({ ref })).toString('base64url')}.signature`;

function readEnv(url, anon, serviceRole) {
  const output = execFileSync(process.execPath, [
    '--import', 'tsx',
    '--input-type=module',
    '--eval',
    `import * as loaded from ${JSON.stringify(moduleUrl)};
     // tsx exposes env.ts as CommonJS on some Node versions, as ESM on others.
     const { env, getSupabaseEnvReport } = loaded.env ? loaded : loaded.default;
     console.log(JSON.stringify({ url: env.NEXT_PUBLIC_SUPABASE_URL, anon: env.NEXT_PUBLIC_SUPABASE_ANON_KEY, serviceRole: env.SUPABASE_SERVICE_ROLE_KEY, report: getSupabaseEnvReport() }));`,
  ], {
    env: {
      PATH: process.env.PATH,
      NODE_ENV: 'production',
      ...(url === undefined ? {} : { NEXT_PUBLIC_SUPABASE_URL: url }),
      ...(anon === undefined ? {} : { NEXT_PUBLIC_SUPABASE_ANON_KEY: anon }),
      ...(serviceRole === undefined ? {} : { SUPABASE_SERVICE_ROLE_KEY: serviceRole }),
    },
    encoding: 'utf8',
  });
  return JSON.parse(output);
}

test('normalizes the URL before reconciling matching keys', () => {
  const result = readEnv(' https://db.example123.supabase.co/rest/v1?x=1 ', jwt('example123'), jwt('example123'));
  assert.equal(result.url, 'https://example123.supabase.co');
  assert.equal(result.serviceRole, jwt('example123'));
  assert.equal(result.report.urlMatchesAnon, true);
  assert.equal(result.report.fellBackToBaked, false);
});

test('falls back for mismatched project keys and discards a mismatched service key', () => {
  const result = readEnv('https://example123.supabase.co', jwt('other123'), jwt('other123'));
  assert.equal(result.url, 'https://mvtqqlfzawyhntnsavbx.supabase.co');
  assert.equal(result.serviceRole, undefined);
  assert.equal(result.report.fellBackToBaked, true);
});

test('preserves custom domains and rejects only verifiable service-key mismatches', () => {
  const matching = readEnv(' https://db.example.com/rest/v1 ', jwt('example123'), jwt('example123'));
  assert.equal(matching.url, 'https://db.example.com');
  assert.equal(matching.serviceRole, jwt('example123'));
  assert.equal(matching.report.activeRef, null);
  assert.equal(matching.report.fellBackToBaked, false);
  assert.equal(readEnv('https://db.example.com', jwt('example123'), jwt('other123')).serviceRole, undefined);
  assert.equal(readEnv('https://db.example.com', 'opaque-anon-key-123456', 'opaque-service-key-123456').serviceRole, 'opaque-service-key-123456');
});

test('uses baked defaults when the URL or anonymous key is missing', () => {
  for (const [url, anon] of [[undefined, jwt('example123')], ['https://db.example.com', undefined]]) {
    const result = readEnv(url, anon);
    assert.equal(result.url, 'https://mvtqqlfzawyhntnsavbx.supabase.co');
    assert.equal(result.report.fellBackToBaked, true);
  }
});
