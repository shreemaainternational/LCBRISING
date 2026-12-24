import assert from 'node:assert/strict';
import { afterEach, mock, test } from 'node:test';
import { boundedFetch } from '../src/lib/supabase/fetch';
import { canOptimizeImage } from '../src/lib/image-hosts';
import { verifyCronAuth } from '../src/lib/cron-auth';

const setEnv = (value: string) => { (process.env as Record<string, string>).NODE_ENV = value; };
afterEach(() => { mock.restoreAll(); setEnv('test'); });

test('an unreachable database answers a read quickly with an error response', async () => {
  const fetchMock = mock.method(globalThis, 'fetch', async () => { throw new TypeError('fetch failed'); });
  mock.method(console, 'error', () => {});
  const started = Date.now();
  const res = await boundedFetch('https://db.example.com/rest/v1/events');
  assert.equal(res.status, 504);
  assert.equal((await res.json()).code, 'DB_UNREACHABLE');
  assert.equal(fetchMock.mock.callCount(), 2);
  assert.ok(Date.now() - started < 2_000);
});

test('a transient failure on a read is retried once', async () => {
  let calls = 0;
  mock.method(globalThis, 'fetch', async () => {
    if (++calls === 1) throw new TypeError('fetch failed');
    return new Response('[]');
  });
  assert.equal((await boundedFetch('https://db.example.com/rest/v1/events')).status, 200);
});

test('writes are never retried', async () => {
  const fetchMock = mock.method(globalThis, 'fetch', async () => { throw new TypeError('fetch failed'); });
  await assert.rejects(boundedFetch('https://db.example.com/rest/v1/payments', { method: 'POST' }));
  assert.equal(fetchMock.mock.callCount(), 1);
});

test('only known hosts go through the image optimiser', () => {
  assert.equal(canOptimizeImage('/hero.jpg'), true);
  assert.equal(canOptimizeImage('https://images.unsplash.com/a'), true);
  for (const src of ['//evil.test/a.avif', 'https://evil.test/a.avif', 'http://images.unsplash.com/a', 'https://other.supabase.co/a', 'nonsense']) {
    assert.equal(canOptimizeImage(src), false, src);
  }
});

test('cron routes are closed in production when no secret is known', async () => {
  const req = new Request('https://site.test/api/cron/automation');
  setEnv('production');
  assert.equal(await verifyCronAuth(req), false);
  setEnv('development');
  assert.equal(await verifyCronAuth(req), true);
});
