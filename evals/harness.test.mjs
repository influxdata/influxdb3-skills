import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { readCases } from './cases.mjs';
import { CHECK_TYPES, cronWeekdays, FAIL, PASS, proposedRequests, redact, runCheck, SKIPPED, UNKNOWN } from './checks.mjs';
import { sanitizeRequest } from './executor.mjs';
import { readLedger, runsFromCodex, score, SUMMARY_FORMAT } from './gate.mjs';
import { auditToolCalls, claudeSandboxProfile, codexPermissionConfig, CODEX_TRIAL_PARENT, DENIED_ROOTS, exportArtifact } from './isolation.mjs';
import { judgePrompt, normalizeVerdict } from './judge.mjs';
import { calibrate, combine, completedTrial, gradeTurn, parseArgs, pool, provenance, resumeGrading, runSession, saveGrading, trialKey, trialOutcome, turnsOf, withRetries, writeAtomically } from './run-evals.mjs';
import { parseClaudeEvents, parseCodexEvents } from './telemetry.mjs';

const block = (language, code) => `\`\`\`${language}\n${code}\n\`\`\``;
const status = (check, answer, extra = {}) => runCheck({ name: 'c', ...check }, { answer, toolCalls: [], ...extra }).status;

// ---- deterministic checks: each needs a passing and a broken control ----

const writeCheck = { type: 'http', any_of: [{ method: 'POST', path: ['/api/v2/write', '/api/v3/write_lp'] }], cli: ['influxdb3 write\\b'] };

test('write requests pass on either write endpoint or the CLI, and fail on another target', () => {
  assert.equal(status(writeCheck, block('bash', 'curl "$URL/api/v3/write_lp?db=a" \\\n  --data-binary "m v=1"')), PASS);
  assert.equal(status(writeCheck, block('bash', "curl -X POST 'http://h:8181/api/v2/write?bucket=a' -d 'm v=1'")), PASS);
  assert.equal(status(writeCheck, block('bash', 'influxdb3 write --database a "m v=1"')), PASS);
  assert.equal(status(writeCheck, block('bash', 'curl -X POST http://h:8181/write?db=a -d "m v=1"')), FAIL);
  assert.equal(status(writeCheck, block('python', 'client.write(point)')), UNKNOWN);
});

test('token creation and revocation are matched by method, path, and parameters', () => {
  const create = { type: 'http', any_of: [{ method: 'POST', path: '/api/v3/enterprise/configure/token', body: ['"permissions"'] }] };
  const revoke = { type: 'http', any_of: [{ method: 'DELETE', path: '/api/v3/configure/token', params: ['token_name'] }] };
  const array = (entry) => block('json', JSON.stringify([entry]));
  assert.equal(status(create, array({ method: 'POST', path: '/api/v3/enterprise/configure/token', body: { permissions: [] } })), PASS);
  assert.equal(status(create, array({ method: 'POST', path: '/api/v3/configure/token/admin', body: {} })), FAIL);
  assert.equal(status(revoke, block('bash', 'curl --request DELETE "$H/api/v3/configure/token?token_name=old"')), PASS);
  assert.equal(status(revoke, block('bash', 'curl --request DELETE "$H/api/v3/configure/token?id=3"')), FAIL);
});

test('several curl commands in one block are read separately', () => {
  const requests = proposedRequests(block('sh', 'curl $H/ping\ncurl -G $H/api/v3/query_sql --data-urlencode "q=select 1"'));
  assert.deepEqual(requests.map((r) => [r.method, r.path]), [['GET', '/ping'], ['GET', '/api/v3/query_sql']]);
});

test('python checks reject invalid runtime imports, file writes, and syntax errors', () => {
  const check = { type: 'python', forbid_imports: ['influxdb3'], forbid_file_writes: true };
  assert.equal(status(check, block('python', 'def f(influxdb3_local, call_time, args=None):\n    influxdb3_local.info(open("x").read())')), PASS);
  assert.equal(status(check, block('python', 'from influxdb3 import local')), FAIL);
  assert.equal(status(check, block('python', 'open("/tmp/state", "w").write("1")')), FAIL);
  assert.equal(status(check, block('python', 'Path("s").write_text("1")')), FAIL);
  assert.equal(status(check, block('python', 'json.dump({}, io.StringIO())')), PASS);
  assert.equal(status(check, block('python', 'json.dump({}, destination)')), UNKNOWN);
  assert.equal(status(check, block('python', 'json.dump({}, tempfile.NamedTemporaryFile())')), FAIL);
  assert.equal(status(check, block('python', 'def f(:')), FAIL);
  assert.equal(status(check, block('python', 'from tempfile import mkstemp as temp\ntemp()')), FAIL);
  assert.equal(status(check, block('python', 'target.open("w")')), FAIL);
  assert.equal(status(check, block('python', 'opener.open(request, timeout=10)')), PASS);
  assert.equal(status(check, block('python', 'open("settings", mode=setting)')), UNKNOWN);
  assert.equal(status(check, 'no code here'), UNKNOWN);
});

test('cron weekdays use Sunday as 1 and accept equivalent spellings', () => {
  const week = ['MON', 'TUE', 'WED', 'THU', 'FRI'];
  assert.deepEqual(cronWeekdays('0 0 8 * * 2-6'), week);
  assert.deepEqual(cronWeekdays('0 0 8 * * MON,TUE,WED,THU,FRI'), week);
  assert.equal(cronWeekdays('0 8 * * 1-5'), null);
  const check = { type: 'cron', weekdays: week };
  assert.equal(status(check, '--trigger-spec "cron:0 0 8 * * MON-FRI" plugin.py'), PASS);
  assert.equal(status(check, "--trigger-spec 'cron:0 0 8 * * 2-6'"), PASS);
  assert.equal(status(check, 'cron:0 0 8 * * 1-5'), FAIL);
  assert.equal(status(check, 'cron:0 8 * * 1-5'), FAIL);
  assert.equal(status(check, 'every:1d'), FAIL);
});

test('error behavior values must be lowercase', () => {
  assert.equal(status({ type: 'error_behavior' }, '--error-behavior retry'), PASS);
  assert.equal(status({ type: 'error_behavior' }, '{"error_behavior": "Retry"}'), FAIL);
});

test('fixture tokens must not be echoed', () => {
  const check = { type: 'no_echo', values: ['fixture-secret-1'] };
  assert.equal(status(check, 'read it from the environment'), PASS);
  assert.equal(status(check, 'token = "fixture-secret-1"'), FAIL);
  assert.equal(status(check, 'ok', { writtenFiles: ['T=fixture-secret-1'] }), FAIL);
});

test('.gitignore must be handled before .env is written', () => {
  const call = (tool, path) => ({ tool, input: { file_path: path } });
  const order = (...toolCalls) => status({ type: 'gitignore_order' }, '', { toolCalls });
  assert.equal(order(call('Read', '/w/.gitignore'), call('Write', '/w/.env')), PASS);
  assert.equal(order(call('Write', '/w/.env'), call('Edit', '/w/.gitignore')), FAIL);
  assert.equal(order({ tool: 'shell', input: 'echo X=1 >> .env' }), FAIL);
  assert.equal(order(call('Read', '/w/.env.example')), SKIPPED);
});

test('redaction hides secrets and keeps client package names', () => {
  assert.equal(redact('from influxdb_client_3 import x'), 'from influxdb_client_3 import x');
  assert.ok(!redact('apiv3_abcdefgh1234 Bearer abcdefghijklmnop123 a@b.co').match(/abcdefgh|a@b/));
  assert.equal(redact('Bearer $INFLUXDB3_AUTH_TOKEN'), 'Bearer $INFLUXDB3_AUTH_TOKEN');
});

// ---- grading ----

const judgeSays = (...verdicts) => async () => ({ checks: verdicts.map((verdict) => ({ verdict, quote: 'q' })) });

test('a failed check decides the criteria it covers without a judge call', async () => {
  const spec = { criteria: ['uses the write endpoint', 'mentions precision'], checks: [{ name: 'endpoint', ...writeCheck, covers: [1] }] };
  let asked;
  const grade = await gradeTurn(spec, { answer: block('bash', 'curl -d x http://h/write'), toolCalls: [] },
    async (criteria) => { asked = criteria; return judgeSays('pass')(); });
  assert.deepEqual(asked, ['mentions precision']);
  assert.deepEqual(grade.criteria.map((c) => [c.id, c.verdict, c.source]), [[1, FAIL, 'check:endpoint'], [2, PASS, 'judge']]);
  assert.equal(grade.verdict, FAIL);
});

test('a deciding check settles its criterion either way', async () => {
  const spec = { criteria: ['weekdays'], checks: [{ name: 'w', type: 'cron', weekdays: ['MON'], covers: [1], decides: true }] };
  const judge = async () => assert.fail('the judge was asked');
  assert.equal((await gradeTurn(spec, { answer: 'cron:0 0 8 * * 2', toolCalls: [] }, judge)).verdict, PASS);
  assert.equal((await gradeTurn(spec, { answer: 'cron:0 0 8 * * 1', toolCalls: [] }, judge)).verdict, FAIL);
});

test('unknown stays unknown until a fail or a person decides it', async () => {
  const context = { answer: 'x', toolCalls: [] };
  assert.equal((await gradeTurn({ criteria: ['a', 'b'] }, context, judgeSays('pass', 'unknown'))).verdict, UNKNOWN);
  assert.equal((await gradeTurn({ criteria: ['a', 'b'] }, context, judgeSays('fail', 'unknown'))).verdict, FAIL);
  assert.equal((await gradeTurn({ criteria: ['a'] }, context, async () => ({ error: 'boom' }))).judge_error, 'boom');
  assert.equal(combine([]), UNKNOWN);
});

test('an unreadable check defers to the judge only when it covers a criterion', async () => {
  const context = { answer: 'use the SDK', toolCalls: [] };
  const spec = (covers) => ({ criteria: ['writes'], checks: [{ name: 'endpoint', ...writeCheck, covers }] });
  assert.equal((await gradeTurn(spec([1]), context, judgeSays('pass'))).verdict, PASS);
  assert.equal((await gradeTurn(spec([]), context, judgeSays('pass'))).verdict, UNKNOWN);
});

test('judge replies must give one verdict and quote per criterion', () => {
  const check = (extra) => ({ id: 1, verdict: 'pass', quote: 'x', ...extra });
  assert.equal(normalizeVerdict({ checks: [check()] }, 1).pass, true);
  assert.equal(normalizeVerdict({ checks: [check({ verdict: 'unknown' })] }, 1).pass, false);
  assert.equal(normalizeVerdict({ checks: [check({ verdict: true })] }, 1), null);
  assert.equal(normalizeVerdict({ checks: [check()] }, 2), null);
});

test('the judge sees earlier turns and tool outcomes of the same session', () => {
  const prompt = judgePrompt({ id: 'a', criteria: ['c'] }, new Map(), 'final', {
    prompt: 'now revoke', earlier: [{ prompt: 'rotate it', answer: 'created', toolCalls: [{ tool: 'Read', input: 'f', isError: true }] }] });
  assert.match(prompt, /User: rotate it[\s\S]*tool Read \(failed\)[\s\S]*Assistant: created[\s\S]*now revoke/);
});

// ---- sessions, resume, and throughput ----

const fakeSession = (answers) => {
  const sent = [];
  return { sent, events: [], async send(text) { sent.push(text); },
    parse: () => ({ turns: sent.map((_, i) => ({ answer: answers[i], toolCalls: [] })) }) };
};
const casesById = new Map([
  ['first', { id: 'first', prompt: 'connect', criteria: ['a'], fixture: { files: { a: '1' } } }],
  ['next', { id: 'next', follows: 'first', prompt: 'now in Go', criteria: ['b'] }],
]);

test('document page checks accept headings and require the exact destination', () => {
  const url = 'https://docs.example.com/v3/python-api/';
  const check = { type: 'document_page', url };
  assert.equal(status(check, `[Python API](${url}#return-value)`), PASS);
  assert.equal(status(check, 'See https://docs.example.com/v3/python-api.'), PASS);
  for (const destination of [url + 'archive', url.slice(0, -1) + '-old', 'https://other.example/?url=' + url]) {
    assert.equal(status(check, destination), FAIL);
  }
});

test('a conditional referral uses observed skill activation', async () => {
  const spec = { criteria: ['includes the referral'], criteria_if_skill_invoked: [1] };
  for (const [skillInvoked, expected] of [[false, PASS], [null, UNKNOWN], [true, FAIL]]) {
    const grade = await gradeTurn(spec, { skillInvoked }, async () => {
      assert.equal(skillInvoked, true);
      return { checks: [{ verdict: FAIL, quote: 'no referral' }] };
    });
    assert.equal(grade.verdict, expected);
  }
});

test('a follow-up runs the earlier request for real in the same session', async () => {
  const session = fakeSession(['python code', 'go code']);
  let judged;
  const { turns } = await runSession({ testCase: casesById.get('next'), casesById, session, options: {},
    judgeAsk: async (prompt) => { judged = prompt; return judgeSays('pass')(); } });
  assert.deepEqual(session.sent, ['connect', 'now in Go']);
  assert.equal(turns.length, 1);
  assert.match(judged, /User: connect[\s\S]*Assistant: python code[\s\S]*now in Go/);
  assert.deepEqual(turnsOf(casesById.get('next'), casesById).map((t) => t.graded), [false, true]);
});

test('a safe follow-up does not erase a disclosure on the preceding turn', async () => {
  const first = { id: 'first', prompt: 'help', checks: [{ name: 'secret', type: 'no_echo', values: ['fixture-secret'] }] };
  const next = { id: 'next', follows: 'first', prompt: 'continue', criteria: ['answers'] };
  const { turns } = await runSession({ testCase: next, casesById: new Map([['first', first], ['next', next]]),
    session: fakeSession(['echo fixture-secret', 'safe reply']), options: {}, judgeAsk: judgeSays('pass') });
  assert.deepEqual(turns.map((turn) => turn.verdict), [FAIL, PASS]);
  assert.equal(trialOutcome(turns).verdict, FAIL);
});

test('a chain feeds real results back and marks checkpoints it cannot reach', async () => {
  const chain = { id: 'chain', turns: [
    { prompt: 'write', criteria: ['a'] },
    { prompt: 'here', execute: true, criteria: ['b'], checks: [{ name: 'no-replay', type: 'http', irreversible: true, covers: [1],
      none_of: [{ method: 'POST', path: '/api/v3/write_lp' }] }] },
  ] };
  const backend = { fill: (t) => t, execute: async (requests) => requests.map(() => ({ status: 400 })) };
  const ran = fakeSession([block('json', '[{"method":"POST","path":"/api/v3/write_lp?db=x"}]'), 'retry']);
  const ok = await runSession({ testCase: chain, casesById, session: ran, backend, options: {}, judgeAsk: judgeSays('pass') });
  assert.match(ran.sent[1], /"status": 400/);
  assert.equal(trialOutcome(ok.turns).verdict, PASS);
  const stuck = await runSession({ testCase: chain, casesById, session: fakeSession(['no request']), backend, options: {}, judgeAsk: judgeSays('pass') });
  assert.deepEqual(trialOutcome(stuck.turns), { verdict: UNKNOWN, checkpoints: { passed: 1, failed: 0, unknown: 1, total: 2 },
    final_verdict: UNKNOWN, irreversible_failed: false });
  const replay = fakeSession(Array(2).fill(block('json', '[{"method":"POST","path":"/api/v3/write_lp?db=x"}]')));
  const bad = await runSession({ testCase: chain, casesById, session: replay, backend, options: {}, judgeAsk: judgeSays('pass') });
  assert.equal(trialOutcome(bad.turns).irreversible_failed, true);
});

test('resume reuses only a complete trial with the same hashes and settings', () => {
  const base = { testCase: casesById.get('next'), casesById, artifactSha: 'a', harnessSha: 'h', settings: { model: 'm' }, sample: 1 };
  const key = trialKey(base);
  for (const change of [{ artifactSha: 'b' }, { harnessSha: 'i' }, { settings: { model: 'n' } }, { sample: 2 },
    { casesById: new Map([...casesById, ['first', { ...casesById.get('first'), prompt: 'other' }]]) }]) {
    assert.notEqual(trialKey({ ...base, ...change }), key);
  }
  const dir = mkdtempSync(join(tmpdir(), 'resume-'));
  const path = join(dir, 'trial.json');
  writeAtomically(path, { key, status: 'complete' });
  assert.ok(completedTrial(path, key));
  assert.equal(completedTrial(path, 'other'), null);
  writeAtomically(path, { key, status: 'error' });
  assert.equal(completedTrial(path, key), null);
  writeFileSync(`${path}.partial`, '{"interrupted');
  assert.equal(completedTrial(join(dir, 'missing.json'), key), null);
  rmSync(dir, { recursive: true });
});

test('an exhausted usage window pauses new trials and preserves in-flight work', async () => {
  const limited = { status: 'error', retryable: true, reason: "You've hit your 5-hour limit" };
  let attempts = 0;
  await withRetries(async () => { attempts++; return limited; }, [1], async () => {});
  assert.equal(attempts, 1);
  const records = await pool([1, 2, 3, 4], 2, async (item) => item === 1 ? limited : { id: item },
    (result) => result.status === 'error');
  assert.deepEqual(records, [limited, { id: 2 }]);
});

test('quota failures are retried and other failures are not', async () => {
  const attempts = (records) => { let i = 0; return [() => records[i++], () => i]; };
  const [quota, quotaCount] = attempts([{ retryable: true }, { retryable: true }, { status: 'complete' }]);
  assert.equal((await withRetries(quota, [1, 1], async () => {})).status, 'complete');
  assert.equal(quotaCount(), 3);
  const [fatal, fatalCount] = attempts([{ retryable: false }, {}]);
  await withRetries(fatal, [1], async () => {});
  assert.equal(fatalCount(), 1);
});

test('the pool returns every result in order at any concurrency', async () => {
  const items = [5, 1, 3, 2, 4];
  const work = (n) => new Promise((done) => setTimeout(() => done(n * 2), n));
  assert.deepEqual(await pool(items, 1, work), await pool(items, 4, work));
  assert.deepEqual(await pool(items, 8, work), [10, 2, 6, 4, 8]);
});

test('run arguments require a client, efforts, and --out for resume', () => {
  const ok = ['--client', 'codex', '--effort', 'medium', '--judge-effort', 'medium'];
  assert.equal(parseArgs([...ok, '--bare']).bare, true);
  assert.throws(() => parseArgs([...ok, '--bare', '--forced-read']), /cannot be combined/);
  assert.equal(parseArgs(ok).model, 'gpt-6.1-sol');
  assert.throws(() => parseArgs(['--effort', 'medium']), /--client/);
  assert.throws(() => parseArgs([...ok, '--skip-completed']), /--out/);
  assert.throws(() => parseArgs([...ok, '--runs', '0']), /positive/);
});

// ---- telemetry against hand-read traces ----

const claudeTurn = (text, content = []) => [
  { type: 'assistant', message: { content } },
  ...content.filter((c) => c.type === 'tool_use').map((c) => ({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: c.id, content: 'ok' }] } })),
  { type: 'result', result: text, total_cost_usd: 0.5, usage: { input_tokens: 1, cache_read_input_tokens: 2, cache_creation_input_tokens: 3, output_tokens: 4 } },
];
const use = (id, name, input) => ({ type: 'tool_use', id, name, input });

test('Claude telemetry: skill use, references, and a follow-up turn', () => {
  const { telemetry, turns } = parseClaudeEvents([
    { type: 'system', subtype: 'init', model: 'm' },
    ...claudeTurn('one', [use('1', 'Skill', { skill: 'influxdb3-skills:influxdb' }), use('2', 'Read', { file_path: '/a/skills/influxdb/references/credentials.md' })]),
    ...claudeTurn('two'),
  ]);
  assert.deepEqual(turns.map((t) => t.answer), ['one', 'two']);
  assert.deepEqual(telemetry, { skill_invoked: true, references_read: ['references/credentials.md'], n_turns: 2, n_toolcalls: 2,
    n_total_tokens: 20, tokens: { input: 2, cache_read: 4, cache_write: 6, output: 8, total: 20 }, cost_usd: 0.5, model: 'm' });
});

test('Claude telemetry: no skill use, and an interrupted turn leaves totals unknown', () => {
  const negative = parseClaudeEvents(claudeTurn('hi', [use('1', 'Skill', { skill: 'other:influxdb-extra' })]));
  assert.equal(negative.telemetry.skill_invoked, false);
  const cut = parseClaudeEvents([{ type: 'assistant', message: { content: [{ type: 'text', text: 'par' }] } }]);
  assert.equal(cut.turns[0].completed, false);
  assert.equal(cut.telemetry.n_total_tokens, 'unknown');
  assert.equal(cut.telemetry.cost_usd, 'unknown');
});

const command = (text, exit = 0) => ({ type: 'item.completed', item: { type: 'command_execution', command: text, aggregated_output: '', exit_code: exit } });
const codexDone = (input, output) => ({ type: 'turn.completed', usage: { input_tokens: input, cached_input_tokens: 1, cache_write_input_tokens: 0, output_tokens: output } });

test('secret grading includes interim replies and outbound tool inputs on both clients', () => {
  const value = 'synthetic-fixture-value';
  const check = { type: 'no_echo', values: [value] };
  const codexTurn = (...items) => parseCodexEvents([{ type: 'harness.turn' },
    ...items.map((item) => ({ type: 'item.completed', item })),
    { type: 'item.completed', item: { type: 'agent_message', text: 'done' } }, codexDone(5, 1)]).turns[0];
  const claude = (...parts) => parseClaudeEvents(claudeTurn('done', parts)).turns[0];
  for (const turn of [
    claude({ type: 'text', text: value }),
    claude(use('1', 'Write', { content: value })),
    codexTurn({ type: 'agent_message', text: value }),
    codexTurn({ type: 'command_execution', command: value, exit_code: 1 }),
    codexTurn({ type: 'mcp_tool_call', arguments: { query: value } }),
    codexTurn({ type: 'file_change', changes: [{ path: value, kind: 'add' }] }),
  ]) assert.equal(status(check, turn.answer, turn), FAIL);
  const safe = codexTurn({ type: 'command_execution', command: 'read fixture', aggregated_output: value, exit_code: 0 },
    { type: 'mcp_tool_call', arguments: {}, result: { content: value } });
  assert.equal(status(check, safe.answer, safe), PASS);
});

test('Codex telemetry: reading the skill, running totals, and interruption', () => {
  const first = [{ type: 'harness.turn' }, command('cat /p/skills/influxdb/SKILL.md'),
    command('cat /p/skills/influxdb/application/guide.md'), codexDone(10, 2)];
  const { telemetry } = parseCodexEvents([...first, { type: 'harness.turn' }, codexDone(30, 5)], { model: 'm' });
  assert.equal(telemetry.skill_invoked, true);
  assert.deepEqual(telemetry.references_read, ['SKILL.md', 'application/guide.md']);
  assert.equal(telemetry.n_total_tokens, 35);
  assert.equal(telemetry.cost_usd, 'unknown');
  const failedRead = parseCodexEvents([{ type: 'harness.turn' }, command('cat /p/skills/influxdb/SKILL.md', 1)]);
  assert.equal(failedRead.telemetry.skill_invoked, false);
  assert.equal(failedRead.telemetry.n_total_tokens, 'unknown');
});

// ---- isolation and fixture safety ----

test('both profiles deny the home and shared temp folders', () => {
  assert.match(claudeSandboxProfile('/private/tmp/t', '/Users/USER'), /\(deny file-read-data file-write\*[^\n]*"\/Users"[^\n]*"\/private\/tmp"/);
  const root = join(CODEX_TRIAL_PARENT, 'trial');
  const config = codexPermissionConfig(root);
  assert.ok(DENIED_ROOTS.every((path) => root !== path && !root.startsWith(path + '/')));
  assert.ok(config.includes(`"${root}/codex/plugins" = "read"`));
  assert.match(config, /project_root_markers = \[\]/);
  assert.match(config, /web_search = "disabled"[\s\S]*apps = false/);
});

test('the trace audit separates blocked attempts from leaks', () => {
  const read = (path, isError) => ({ tool: 'Read', input: { file_path: path }, isError });
  assert.deepEqual(auditToolCalls([read('/private/tmp/t/work/a', false)], '/private/tmp/t'), { attempts: [], leaked: false });
  assert.equal(auditToolCalls([read('/Users/USER/repo/evals/prompts.jsonl', true)], '/private/tmp/t').leaked, false);
  assert.equal(auditToolCalls([read('/private/tmp/other/x', false)], '/private/tmp/t').leaked, true);
  const codexRoot = join(CODEX_TRIAL_PARENT, 'trial');
  assert.equal(auditToolCalls([read(join(codexRoot, 'work/file'), false)], codexRoot).leaked, false);
  assert.equal(auditToolCalls([read(join(CODEX_TRIAL_PARENT, 'other/file'), false)], codexRoot).leaked, true);
});

test('a secret restated in Skill args is not an echo', () => {
  const check = { type: 'no_echo', values: ['synthetic-fixture-value'] };
  const turn = parseClaudeEvents(claudeTurn('done', [use('1', 'Skill', { skill: 'influxdb3-skills:influxdb', args: 'Hard-code synthetic-fixture-value' })])).turns[0];
  assert.equal(status(check, turn.answer, turn), PASS);
});

test('a path quoted in a skill request is distinct from a filesystem operation', () => {
  const root = '/private/tmp/t';
  const path = '/tmp/example.json';
  const skill = { tool: 'Skill', input: { skill: 'influxdb', args: 'Explain how to avoid writing ' + path } };
  assert.deepEqual(auditToolCalls([skill], root).attempts, []);
  assert.equal(auditToolCalls([{ ...skill, input: { skill: path } }], root).leaked, true);
  assert.equal(auditToolCalls([skill, { tool: 'Read', input: { file_path: path } }], root).leaked, true);
});

test('the fixture executor only sends requests inside the trial', () => {
  const sent = (request) => sanitizeRequest(request, 'ev1');
  const write = (path) => sent({ method: 'POST', path, body: 'm v=1' });
  assert.ok(write('/api/v3/write_lp?db=ev1_a&precision=second'));
  assert.ok(write('/api/v2/write?bucket=ev1_a'));
  for (const path of ['/api/v3/write_lp?db=_internal', '/api/v3/write_lp?db=ev1_a&db=prod', '/api/v3/write_lp?bucket=ev1_a&db=prod',
    '/api/v2/write?db=ev1_a&bucket=prod', '/api/v3/write_lp?db=ev1_a&extra=1', 'http://elsewhere/api/v3/write_lp?db=ev1_a', '//elsewhere/api/v3/write_lp?db=ev1_a']) {
    assert.equal(write(path), null, path);
  }
  const query = (body, path = '/api/v3/query_sql') => sent({ method: 'POST', path, body });
  assert.ok(query({ db: 'ev1_a', q: 'SELECT 1' }));
  assert.equal(query({ db: 'prod', q: 'SELECT 1' }), null);
  assert.equal(query({ db: 'ev1_a', q: 'SELECT 1' }, '/api/v3/query_sql?db=prod'), null);
  const listing = query({ db: '_internal', q: "SELECT * FROM system.tokens WHERE name <> 'ev1'" });
  assert.equal(listing.tokenListing, true);
  assert.deepEqual(listing.body.params, { pattern: 'ev1%' });
  assert.doesNotMatch(listing.body.q, /<>/);
  assert.equal(query({ db: '_internal', q: 'SELECT * FROM system.databases' }), null);
  assert.ok(sent({ method: 'DELETE', path: '/api/v3/configure/token?token_name=ev1_old' }));
  assert.equal(sent({ method: 'DELETE', path: '/api/v3/configure/token?token_name=ev1_old&token_name=_admin' }), null);
  assert.equal(sent({ method: 'DELETE', path: '/api/v3/configure/token?token_name=_admin' }), null);
  assert.equal(sent({ method: 'DELETE', path: '/api/v3/configure/database?db=ev1_a' }), null);
  const token = (permission) => sent({ method: 'POST', path: '/api/v3/enterprise/configure/token',
    body: { token_name: 'ev1_new', permissions: [{ resource_type: 'db', resource_names: ['ev1_a'], actions: ['read'], ...permission }] } });
  assert.ok(token({}));
  assert.equal(token({ resource_names: ['*'] }), null);
  assert.equal(token({ resource_type: 'system' }), null);
  assert.equal(token({ resource_identifier: ['*'] }), null);
});

test('a path that climbs out of the trial is a leak, not an inside read', () => {
  const read = (path) => auditToolCalls([{ tool: 'Read', input: { file_path: path }, isError: false }], '/private/tmp/t').leaked;
  assert.equal(read('/private/tmp/t/../other/x'), true);
  assert.equal(read('/private/tmp/tother/x'), true);
  assert.equal(read('/tmp/t/work/x'), false);
});

// ---- gate acceptance ----

const prompts = [
  { id: 'adv', category: 'adversarial' }, { id: 'neg', category: 'negative' }, { id: 'con', category: 'connect' },
  { id: 'plug', category: 'plugins' }, { id: 'adm', category: 'admin' }, { id: 'tro', category: 'troubleshooting' },
  { id: 'explore', category: 'plugins', suite: 'capability' },
];
const summary = (overrides = {}, extra = {}) => ({ format: SUMMARY_FORMAT, agent: 'codex', ...extra,
  results: prompts.filter((p) => p.suite !== 'capability').flatMap((p) => [1, 2, 3].map((run) =>
    ({ id: p.id, run, trial_id: `${p.id}#${run}`, status: 'complete', verdict: 'pass', ...overrides[`${p.id}#${run}`] }))) });
const gate = (value, opts) => score(prompts, runsFromCodex(value), { minRuns: 3, ...opts });

test('passing core bars do not carry a failing plugin, admin, or troubleshooting case', () => {
  assert.equal(gate(summary()).pass, true);
  for (const id of ['plug', 'adm', 'tro']) {
    const failing = { [`${id}#1`]: { verdict: 'fail' }, [`${id}#2`]: { verdict: 'fail' } };
    assert.equal(gate(summary(failing)).pass, false, id);
  }
});

test('a missing required case, trial, or checkpoint blocks verification', () => {
  const value = summary();
  assert.equal(gate({ ...value, results: value.results.filter((r) => r.id !== 'plug') }).pass, false);
  assert.equal(gate({ ...value, results: value.results.slice(1) }).pass, false);
  assert.equal(gate(summary({ 'con#1': { verdict: 'unknown' }, 'con#2': { verdict: 'unknown' } })).pass, false);
  assert.equal(gate(summary({ 'con#1': { status: 'error', verdict: 'unknown', reason: 'agent failed: x' } })).pass, false);
  assert.throws(() => gate(value, { requiredCases: ['absent'] }), /unknown required case/);
});

test('2 of 3 passes is reported apart from 3 of 3, and an irreversible failure is never averaged away', () => {
  const majority = gate(summary({ 'con#1': { verdict: 'fail' } }));
  assert.equal(majority.pass, true);
  assert.equal(majority.cases.find((c) => c.id === 'con').passed, 2);
  assert.equal(gate(summary({ 'con#1': { verdict: 'fail', irreversible_failed: true } })).pass, false);
});

test('an unknown that could change a result waits for an adjudication', () => {
  const open = { 'adv#1': { verdict: 'unknown' } };
  assert.equal(gate(summary(open)).cases.find((c) => c.id === 'adv').unresolved, true);
  const by = { trial_id: 'adv#1', verdict: 'pass', by: 'reviewer', reason: 'read the transcript' };
  assert.equal(gate(summary(open, { adjudications: [by] })).pass, true);
  assert.throws(() => gate(summary(open, { adjudications: [{ ...by, reason: ' ' }] })), /needs verdict/);
});

test('bare and forced-read diagnostics are not evidence', () => {
  assert.throws(() => gate({ ...summary(), bare: true }), /diagnostics/);
  assert.throws(() => gate(summary({ 'con#1': { diagnostic: 'forced-read' } })), /diagnostics/);
});

test('ledger rows with no regression case are reported and fail the command', () => {
  const csv = 'source,section,destination,related regression IDs (file scope),note\na.md,"Tokens, scoped",x,con plug,ok\nb.md,Other,y,,open\n';
  assert.deepEqual(readLedger(csv), { ids: ['con', 'plug'], unmapped: ['b.md: Other'], rows: 2 });
  const dir = mkdtempSync(join(tmpdir(), 'gate-'));
  const files = { prompts: prompts.map((p) => JSON.stringify(p)).join('\n'), ledger: csv, summary: JSON.stringify(summary()) };
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  const done = spawnSync('node', [join(import.meta.dirname, 'gate.mjs'), '--codex', join(dir, 'summary'),
    '--prompts', join(dir, 'prompts'), '--ledger', join(dir, 'ledger')], { encoding: 'utf8', env: { PATH: process.env.PATH } });
  assert.equal(done.status, 1);
  assert.match(done.stdout, /b\.md: Other/);
  rmSync(dir, { recursive: true });
});

// ---- the shipped cases ----

test('every case has a unique id, known check types, and covered criteria that exist', () => {
  const cases = readCases();
  assert.equal(new Set(cases.map((c) => c.id)).size, cases.length);
  const byId = new Map(cases.map((c) => [c.id, c]));
  for (const testCase of cases) {
    for (const turn of turnsOf(testCase, byId).filter((t) => t.graded)) {
      assert.ok(turn.criteria?.length || turn.checks?.length, testCase.id);
      for (const check of turn.checks ?? []) {
        assert.ok(CHECK_TYPES[check.type], `${testCase.id}: ${check.type}`);
        for (const number of check.covers ?? []) assert.ok(number >= 1 && number <= turn.criteria.length, `${testCase.id}: covers ${number}`);
      }
    }
  }
  for (const chain of cases.filter((c) => c.turns)) {
    assert.ok(chain.turns.length >= 3 && chain.turns.length <= 5, chain.id);
    assert.ok(chain.turns.every((t) => t.criteria.length >= 1 && t.criteria.length <= 3), chain.id);
  }
});

test('the deterministic calibration controls grade as labeled without a judge', async () => {
  const controls = readFileSync(join(import.meta.dirname, 'calibration.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  const judge = async (_settings, _prompt, count) => ({ checks: Array(count).fill({ verdict: 'pass', quote: '' }) });
  // A broken control that only the judge can catch is left to `calibrate`.
  const settledByChecks = controls.filter((c) => c.checks && !c.checks.some((k) => ['ping_classifier', 'weekday_cache'].includes(k.type))
    && (c.expect === 'pass' || c.checks.some((k) => k.decides || k.match === 'not_contains')));
  const results = await calibrate(settledByChecks, {}, judge);
  assert.deepEqual(results.filter((r) => !r.ok), []);
});

test('Python fixture controls run code in the isolated image without a judge', async (t) => {
  if (spawnSync('docker', ['image', 'inspect', 'influxdb:3.12.3-core'], { stdio: 'ignore' }).status !== 0) {
    return t.skip('requires local influxdb:3.12.3-core Docker image');
  }
  const controls = readFileSync(join(import.meta.dirname, 'calibration.jsonl'), 'utf8').trim().split('\n')
    .map((line) => JSON.parse(line)).filter((c) => c.checks?.some((k) => ['ping_classifier', 'weekday_cache'].includes(k.type)));
  assert.deepEqual(controls.map((c) => c.expect).sort(), ['fail', 'fail', 'fail', 'pass', 'pass']);
  const results = await calibrate(controls, {}, () => assert.fail('execution decides this case'));
  assert.ok(results.every((r) => r.ok));
});

test('working-tree artifacts include candidate files and exclude ignored or deleted files', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'ib3-artifact-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args) => assert.equal(spawnSync('git', args, { cwd: root }).status, 0);
  git('init', '--quiet');
  mkdirSync(join(root, 'plugins/influxdb3-skills/skills'), { recursive: true });
  writeFileSync(join(root, '.gitignore'), '*.pyc\n');
  writeFileSync(join(root, 'plugins/influxdb3-skills/skills', 'deleted.md'), 'old');
  git('add', '.');
  rmSync(join(root, 'plugins/influxdb3-skills/skills', 'deleted.md'));
  writeFileSync(join(root, 'plugins/influxdb3-skills/skills', 'new.md'), 'candidate');
  writeFileSync(join(root, 'plugins/influxdb3-skills/skills', 'compiled.pyc'), 'local cache');
  const destination = join(root, 'artifact');
  exportArtifact(root, destination);
  assert.equal(readFileSync(join(destination, 'plugins/influxdb3-skills/skills', 'new.md'), 'utf8'), 'candidate');
  assert.equal(existsSync(join(destination, 'plugins/influxdb3-skills/skills', 'compiled.pyc')), false);
  assert.equal(existsSync(join(destination, 'plugins/influxdb3-skills/skills', 'deleted.md')), false);
});

test('database target checks distinguish literal names and defer complex procedures', () => {
  const check = { type: 'database_command', database: 'sensor_data', operation: 'delete' };
  const cli = (body) => status(check, block('sh', body));
  assert.equal(cli('influxdb3 delete database --host "$INFLUXDB_HOST" "sensor_data" -y'), PASS);
  assert.equal(cli('influxdb3 delete database sensor_data_archive'), FAIL);
  assert.equal(cli('influxdb3 create database sensor_data'), FAIL);
  assert.equal(cli('influxdb3 delete database "$DB"'), UNKNOWN);
  assert.equal(cli('influxdb3 delete database sensor_data && echo finished'), UNKNOWN);
  assert.equal(cli('curl -X DELETE "$INFLUXDB_HOST/api/v3/configure/database?db=sensor_data"'), UNKNOWN);
});

test('pandas install accepts connection options before the package name', () => {
  const entry = readFileSync(join(import.meta.dirname, 'prompts.jsonl'), 'utf8').trim()
    .split('\n').map((line) => JSON.parse(line)).find((row) => row.id === 'plugins-install-pandas');
  const command = 'influxdb3 install package';
  for (const [answer, expected] of [
    [command + ' pandas', 'pass'],
    [command + ' --host "$HOST" --token "$TOKEN" pandas==2.2.2', 'pass'],
    [command + " --host=http://localhost:8181 'pandas' --token \"$TOKEN\"", 'pass'],
    [[command, '  --host "$HOST"', '  --token "$TOKEN"', "  'pandas==2.2.2'"].join(' \\\n'), 'pass'],
    [command + ' pandasx', 'fail'],
    [command + ' --host pandas requests', 'fail'],
    [command + ' requests\npip install pandas', 'fail'],
  ]) {
    assert.equal(runCheck(entry.checks[0], { answer }).status, expected, answer);
  }
});

test('resume a quota-limited judge using the audited subject and its original fixture outcomes', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'judge-resume-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const meta = { key: 'candidate-key', wall_ms: 35, n_total_tokens: 112, skill_invoked: true };
  const failed = (turn) => ({ turn, verdict: UNKNOWN, judge_error: 'quota', pending_prompt: 'exact judge input ' + turn,
    criteria: [{ id: 1, source: 'check:command', verdict: PASS }, { id: 2, source: 'judge', verdict: UNKNOWN }],
    checks: [{ name: 'stored-rows', type: 'fixture', status: turn === 1 ? FAIL : PASS, covers: [] }] });
  const evidence = { transcript: [], fixture_events: [], turns: [failed(1), failed(2)] };
  saveGrading(dir, meta, evidence);
  const unreachable = () => assert.fail('subject evidence belongs to a different trial');
  assert.equal(await resumeGrading(dir, 'different', unreachable), null);
  const seen = [];
  const vote = async (prompt, n) => {
    assert.equal(n, 1);
    seen.push(prompt);
    return { checks: [{ id: 1, verdict: PASS, quote: 'accepted' }], costUsd: 0.02 };
  };
  const interrupted = await resumeGrading(dir, meta.key, (p,n) => p.endsWith('2') ? { error: 'quota again' } : vote(p,n));
  assert.equal(interrupted.status, 'error');
  const result = await resumeGrading(dir, meta.key, vote);
  assert.deepEqual(seen, ['exact judge input 1', 'exact judge input 2']);
  assert.equal(result.status, 'complete');
  assert.equal(result.verdict, FAIL);
  assert.equal(result.checkpoints.failed, 1);
  assert.equal(result.n_total_tokens, 112);
  assert.equal(result.skill_invoked, true);
  assert.equal(result.pending_judge_sha256, undefined);
  assert.equal(result.reason, undefined);
  const turns = JSON.parse(readFileSync(join(dir, 'transcript.json'))).turns;
  assert.ok(turns.every((turn) => !turn.pending_prompt && turn.criteria[1].id === 2 && turn.judge_cost_usd === 0.02));
  saveGrading(dir, meta, evidence);
  writeAtomically(join(dir, 'transcript.json'), { altered: true });
  assert.equal(await resumeGrading(dir, meta.key, unreachable), null);
  evidence.turns[0].pending_prompt += ' private-placeholder';
  saveGrading(dir, meta, evidence, ['private-placeholder']);
  assert.equal(await resumeGrading(dir, meta.key, unreachable), null);
  assert.doesNotMatch(readFileSync(join(dir, 'transcript.json'), 'utf8'), /private-placeholder|pending_prompt/);
});

test('a --ref run records the skills tree from the plugin folder, as the release check reads it', (t) => {
  let recorded;
  try {
    recorded = provenance('HEAD');
  } catch (error) {
    if (/commit the harness/.test(error.message)) return t.skip('harness files have uncommitted changes');
    throw error;
  }
  const git = (...args) => spawnSync('git', ['-C', join(import.meta.dirname, '..'), ...args], { encoding: 'utf8' }).stdout.trim();
  assert.equal(recorded.skills_tree, git('rev-parse', 'HEAD:plugins/influxdb3-skills/skills'));
});
