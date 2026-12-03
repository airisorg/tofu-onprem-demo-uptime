// Uptime check's function. Each time its schedule runs it, it asks one https address for its page and writes what
// came back to the checks table: when, the status code, how long the answer took, whether the address was up and, if
// not, why. It follows no redirect and reads no body, so one run sends one request and keeps only the headers.
// deploy/build.mjs zips it as index.js into deploy/nuon/terraform/check.zip, which the Terraform module deploys.
'use strict';

const TIMEOUT_MS = 10_000;
const DAY_S = 86_400;

/** One check of url: { at, status, ms, up, reason }. A failure is a result, never a throw. */
async function checkOnce(url, { fetchImpl = fetch, now = Date.now, timeoutMs = TIMEOUT_MS } = {}) {
  const started = now();
  const at = new Date(started).toISOString();
  const result = (status, reason) => ({ at, status, ms: now() - started, up: !reason, reason });
  let address;
  try { address = new URL(url); } catch { return result(0, 'not an address'); }
  if (address.protocol !== 'https:') return result(0, 'not an https address');
  try {
    const answer = await fetchImpl(address, { redirect: 'manual', signal: AbortSignal.timeout(timeoutMs), headers: { 'user-agent': 'uptime-check' } });
    await answer.body?.cancel();
    return result(answer.status, answer.status >= 200 && answer.status < 400 ? '' : `answered ${answer.status}`);
  } catch (e) {
    return result(0, e?.name === 'TimeoutError' ? `no answer in ${timeoutMs / 1000} s` : 'could not connect');
  }
}

/** The table item for one result. With keepDays, DynamoDB deletes it that many days after the check (its TTL). */
function itemOf(url, r, keepDays) {
  const item = { url: { S: url }, at: { S: r.at }, status: { N: String(r.status) }, ms: { N: String(r.ms) }, up: { BOOL: r.up } };
  if (r.reason) item.reason = { S: r.reason };
  if (keepDays > 0) item.expires = { N: String(Math.floor(Date.parse(r.at) / 1000) + keepDays * DAY_S) };
  return item;
}

/** One run: check the address the stack was given, then write the result. */
async function run({ env, put, fetchImpl, now }) {
  const r = await checkOnce(env.CHECK_URL, { fetchImpl, now });
  await put({ TableName: env.TABLE_NAME, Item: itemOf(env.CHECK_URL, r, Number(env.KEEP_DAYS ?? 0)) });
  console.log(JSON.stringify({ up: r.up, status: r.status, ms: r.ms }));
  return r;
}

let put;
function dynamoPut() {
  const { DynamoDBClient, PutItemCommand } = require('@aws-sdk/client-dynamodb');
  const client = new DynamoDBClient({});
  return (input) => client.send(new PutItemCommand(input));
}

exports.handler = () => run({ env: process.env, put: (put ??= dynamoPut()) });
exports.checkOnce = checkOnce;
exports.itemOf = itemOf;
exports.run = run;
