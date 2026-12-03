// Uptime check's function (app/check.js): one request per check, no redirect followed, no body read, every failure a
// result with a plain reason, and the item it writes, with a deletion time only when the release keeps results.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';

const { checkOnce, itemOf, run } = createRequire(import.meta.url)('./check.js');

const AT = Date.parse('2026-12-01T10:00:00.000Z');
const clock = (...times) => () => times.shift() ?? AT;
function answering(status) {
  const calls = [];
  let cancelled = 0;
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), init });
    return { status, body: { cancel: async () => { cancelled += 1; } } };
  };
  return { fetchImpl, calls, cancelled: () => cancelled };
}

test('an address that answers 2xx or 3xx is up; the redirect is not followed and the body not read', async () => {
  for (const status of [200, 204, 301]) {
    const site = answering(status);
    const r = await checkOnce('https://example.com/health', { fetchImpl: site.fetchImpl, now: clock(AT, AT + 120) });
    assert.deepEqual(r, { at: '2026-12-01T10:00:00.000Z', status, ms: 120, up: true, reason: '' });
    assert.equal(site.calls.length, 1);
    assert.equal(site.calls[0].url, 'https://example.com/health');
    assert.equal(site.calls[0].init.redirect, 'manual');
    assert.equal(site.cancelled(), 1);
  }
});

test('every failure is a result with a plain reason, never a throw', async () => {
  const down = await checkOnce('https://example.com', { fetchImpl: answering(503).fetchImpl, now: clock(AT, AT + 40) });
  assert.deepEqual([down.up, down.status, down.reason], [false, 503, 'answered 503']);
  const timeout = Object.assign(new Error('timed out'), { name: 'TimeoutError' });
  const slow = await checkOnce('https://example.com', { fetchImpl: async () => { throw timeout; }, now: clock(AT, AT + 10_000) });
  assert.deepEqual([slow.up, slow.status, slow.ms, slow.reason], [false, 0, 10_000, 'no answer in 10 s']);
  const refused = await checkOnce('https://example.com', { fetchImpl: async () => { throw new TypeError('fetch failed'); }, now: clock(AT, AT + 5) });
  assert.deepEqual([refused.up, refused.reason], [false, 'could not connect']);
});

test('only an https address is asked; anything else is refused before any request', async () => {
  const site = answering(200);
  for (const [url, reason] of [['http://example.com', 'not an https address'], ['example.com', 'not an address'], [undefined, 'not an address']]) {
    const r = await checkOnce(url, { fetchImpl: site.fetchImpl, now: clock(AT, AT) });
    assert.deepEqual([r.up, r.status, r.reason], [false, 0, reason]);
  }
  assert.equal(site.calls.length, 0);
});

test('the item: one row per check, with a deletion time only when the release keeps results for a while', () => {
  const r = { at: '2026-12-01T10:00:00.000Z', status: 503, ms: 40, up: false, reason: 'answered 503' };
  assert.deepEqual(itemOf('https://example.com', r, 0), {
    url: { S: 'https://example.com' }, at: { S: r.at }, status: { N: '503' }, ms: { N: '40' }, up: { BOOL: false }, reason: { S: 'answered 503' },
  });
  assert.equal(itemOf('https://example.com', r, 30).expires.N, String(AT / 1000 + 30 * 86_400));
  assert.equal(Object.hasOwn(itemOf('https://example.com', { ...r, up: true, reason: '' }, 0), 'reason'), false);
});

test('a run checks the stack\'s address and writes the result to the stack\'s table, and loads no AWS SDK to be tested', async () => {
  const puts = [];
  const env = { CHECK_URL: 'https://example.com', TABLE_NAME: 'uptime-ChecksTable-SAMPLE', KEEP_DAYS: '30' };
  const r = await run({ env, put: async (input) => puts.push(input), fetchImpl: answering(200).fetchImpl, now: clock(AT, AT + 80) });
  assert.equal(r.up, true);
  assert.equal(puts.length, 1);
  assert.equal(puts[0].TableName, env.TABLE_NAME);
  assert.deepEqual(puts[0].Item, itemOf(env.CHECK_URL, r, 30));
});
