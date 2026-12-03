// What customers run: the Terraform module Nuon runs (deploy/nuon/terraform) and the function it deploys (check.zip).
// The module must hand the function every setting it reads, grant each role only what it needs under one boundary,
// and run the check on the schedule the customer chose. deploy/nuon.test.mjs checks the Nuon config around it.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { crc32 } from 'node:zlib';
import { OUTPUTS } from './build.mjs';

const read = (file) => readFileSync(new URL(file, import.meta.url), 'utf8');
const tf = read('./nuon/terraform/main.tf');
const vars = read('./nuon/terraform/variables.tf');
const block = (type, name) => new RegExp(`resource "${type}" "${name}" \\{[\\s\\S]*?\\n\\}`).exec(tf)?.[0] ?? '';
const statements = (text) => [...text.matchAll(/^\s*\{ Sid = "([A-Za-z]+)", Effect = "Allow", Action = (\[[^\]]*\]), Resource = (.+) \},?$/gm)]
  .map(([, sid, action, resource]) => ({ sid, actions: JSON.parse(action), resource: resource.trim() }));
const pattern = (name) => new RegExp(JSON.parse(`"${new RegExp(`variable "${name}" \\{[\\s\\S]*?regex\\("((?:[^"\\\\]|\\\\.)+)", var\\.${name}\\)`).exec(vars)[1]}"`), 'u');

test('the committed zip matches app/check.js (npm run build) and holds index.js alone, readable by Lambda', () => {
  for (const [file, make] of Object.entries(OUTPUTS)) {
    const zip = readFileSync(new URL(`../${file}`, import.meta.url));
    assert.ok(zip.equals(make()), `${file} is out of date: run npm run build`);
    const nameLength = zip.readUInt16LE(26);
    const data = zip.subarray(30 + nameLength, 30 + nameLength + zip.readUInt32LE(18));
    assert.equal(zip.subarray(30, 30 + nameLength).toString(), 'index.js');
    assert.equal(zip.readUInt32LE(14), crc32(data));
    assert.ok(data.equals(readFileSync(new URL('../app/check.js', import.meta.url))));
    const end = zip.length - 22;
    assert.equal(zip.readUInt16LE(end + 10), 1, 'one file');
    assert.equal(zip.readUInt32LE(zip.readUInt32LE(end + 16) + 38) >>> 16, 0o100644);
  }
});

test('the function gets every setting the check reads, and the version it runs', () => {
  const code = read('../app/check.js');
  const reads = [...new Set([...code.matchAll(/\benv\.([A-Z_]+)/g)].map((m) => m[1]))].sort();
  const fn = block('aws_lambda_function', 'check');
  const given = [...fn.matchAll(/^\s{6}([A-Z_]+)\s*=/gm)].map((m) => m[1]).sort();
  assert.deepEqual(given, ['APP_VERSION', 'CHECK_URL', 'KEEP_DAYS', 'TABLE_NAME']);
  for (const name of reads) assert.ok(given.includes(name), `the module sets ${name}`);
  assert.match(fn, /CHECK_URL\s+= var\.check_url\n/);
  assert.match(fn, /KEEP_DAYS\s+= tostring\(local\.keep_days\)/);
  assert.match(tf, /keep_days = 30\n/);
  for (const line of ['runtime       = "nodejs22.x"', 'handler       = "index.handler"', 'memory_size      = 128', 'timeout          = 15', 'architectures = ["arm64"]']) assert.ok(fn.includes(line), line);
});

test('each role may do one job, under a boundary that holds the same', () => {
  assert.deepEqual(statements(block('aws_iam_role_policy', 'check')), [
    { sid: 'OwnLogs', actions: ['logs:CreateLogStream', 'logs:PutLogEvents'], resource: '"${aws_cloudwatch_log_group.check.arn}:*"' },
    { sid: 'OwnTable', actions: ['dynamodb:PutItem'], resource: 'aws_dynamodb_table.checks.arn' },
  ]);
  assert.deepEqual(statements(block('aws_iam_role_policy', 'schedule')), [
    { sid: 'RunCheck', actions: ['lambda:InvokeFunction'], resource: 'aws_lambda_function.check.arn' },
  ]);
  assert.deepEqual(statements(block('aws_iam_policy', 'boundary')), [
    { sid: 'OwnLogs', actions: ['logs:CreateLogStream', 'logs:PutLogEvents'], resource: '"${local.arn}:logs:${local.where}:log-group:${local.log_group}:*"' },
    { sid: 'OwnTable', actions: ['dynamodb:PutItem'], resource: '"${local.arn}:dynamodb:${local.where}:table/${local.name}-checks"' },
    { sid: 'RunCheck', actions: ['lambda:InvokeFunction'], resource: '"${local.arn}:lambda:${local.where}:function:${local.name}-check"' },
  ]);
  assert.match(tf, /log_group = "\/aws\/lambda\/\$\{local\.name\}-check"\n/);
  assert.match(block('aws_lambda_function', 'check'), /function_name = "\$\{local\.name\}-check"/);
  assert.match(block('aws_dynamodb_table', 'checks'), /name\s+= "\$\{local\.name\}-checks"/);
  // Only this account's schedules may use the schedule's role.
  assert.match(block('aws_iam_role', 'schedule'), /Principal = \{ Service = "scheduler\.amazonaws\.com" \}[\s\S]*?Condition = \{ StringEquals = \{ "aws:SourceAccount" = data\.aws_caller_identity\.current\.account_id \} \}/);
  assert.ok(!/aws_lambda_permission|aws_lambda_function_url|aws_apigateway/.test(tf), 'nothing outside the account can run it');
});

test('the schedule runs the check every 5, 15 or 60 minutes, as the customer chose, and never retries', () => {
  const schedule = block('aws_scheduler_schedule', 'check');
  assert.match(schedule, /schedule_expression = "rate\(\$\{var\.every_minutes\} minutes\)"/);
  assert.match(schedule, /mode = "OFF"/);
  assert.match(schedule, /arn\s+= aws_lambda_function\.check\.arn\s+role_arn = aws_iam_role\.schedule\.arn/);
  assert.match(schedule, /maximum_retry_attempts = 0/);
  assert.match(vars, /contains\(\["5", "15", "60"\], var\.every_minutes\)/);
  const inputs = read('./nuon/inputs.toml');
  assert.match(inputs, /name\s+= "every_minutes"[\s\S]*?default\s+= "5"/);
});

test('the address must be https, and the installer\'s default passes the module\'s check', () => {
  const ok = pattern('check_url');
  for (const url of ['https://example.com', 'https://example.com/health', 'https://status.example.org/api/ping?x=1']) assert.ok(ok.test(url), url);
  for (const url of ['http://example.com', 'example.com', 'https://Example.com', 'https://example.com/a b', 'ftp://example.com', 'https://example.com\n']) assert.ok(!ok.test(url), url);
  const started = performance.now();
  ok.test(`https://${'a.'.repeat(126)}a/${'b'.repeat(1001)}!`);
  assert.ok(performance.now() - started < 50, 'a long value is checked at once');
  const [, def] = /name\s+= "check_url"[\s\S]*?default\s+= "([^"]+)"/.exec(read('./nuon/inputs.toml'));
  assert.ok(ok.test(def));
});

test('the table keeps each result 30 days, caps its reads and writes, and has no index to pay for', () => {
  const table = block('aws_dynamodb_table', 'checks');
  assert.match(table, /billing_mode = "PAY_PER_REQUEST"/);
  assert.match(table, /hash_key\s+= "url"\s+range_key\s+= "at"/);
  assert.match(table, /max_read_request_units\s+= 10\s+max_write_request_units = 1/);
  assert.match(table, /ttl \{\s*attribute_name = "expires"\s*enabled\s+= true\s*\}/);
  assert.ok(!/global_secondary_index|point_in_time_recovery/.test(table));
});
