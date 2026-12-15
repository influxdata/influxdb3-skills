#!/usr/bin/env node
// Run eval cases against the candidate package in isolated Claude Code or Codex
// sessions, grade them, and write a resumable result folder.
//
//   node evals/run-evals.mjs --client claude|codex --effort LEVEL --judge-effort LEVEL
//     [--model M] [--judge-model M] [--runs N] [--concurrency N] [--case id,...]
//     [--suite regression|capability|all] [--out DIR] [--skip-completed]
//     [--ref COMMIT] [--verbosity LEVEL] [--bare | --forced-read]
//   node evals/run-evals.mjs calibrate --judge-effort LEVEL [--judge-model M]
//     [--case control-id,...]
//     Grade the fixed known-good and known-broken answers in calibration.jsonl.
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readCases } from './cases.mjs';
import { FAIL, PASS, UNKNOWN, SKIPPED, proposedRequests, redact, runCheck } from './checks.mjs';
import { HarnessError, startSession, USAGE_WINDOW_PATTERN } from './clients.mjs';
import { createBackend, fixtureFromEnv } from './executor.mjs';
import { createTrial, exportArtifact, PLUGIN, PLUGIN_DIR, probeBoundary, removeTrial, auditToolCalls } from './isolation.mjs';
import { SUMMARY_FORMAT } from './gate.mjs';
import { judgePrompt, requestVerdictOrError } from './judge.mjs';
import { UNKNOWN as TELEMETRY_UNKNOWN } from './telemetry.mjs';

const repoDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export { SUMMARY_FORMAT };
const DEFAULT_MODELS = { claude: 'claude-opus-5-5', codex: 'gpt-6.1-sol' };
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const HARNESS_FILES = ['run-evals.mjs', 'checks.mjs', 'check-plugin-storage.py', 'ping-classifier.mjs', 'python-fixture.mjs', 'weekday-cache.mjs', 'judge.mjs', 'clients.mjs', 'isolation.mjs', 'telemetry.mjs', 'executor.mjs', 'cases.mjs'];

export const sha256 = (value) => createHash('sha256').update(value).digest('hex');

export function parseArgs(argv) {
  const options = { client: null, model: null, judgeModel: 'claude-opus-5-5', effort: null, judgeEffort: null, verbosity: null,
    runs: 1, concurrency: 1, caseIds: null, suite: 'regression', out: null, skipCompleted: false, ref: null, forcedRead: false, bare: false, retryDelaysMs: [30_000, 120_000, 300_000] };
  const values = { '--client': 'client', '--model': 'model', '--judge-model': 'judgeModel', '--effort': 'effort', '--judge-effort': 'judgeEffort',
    '--verbosity': 'verbosity', '--suite': 'suite', '--out': 'out', '--ref': 'ref' };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    if (values[flag]) options[values[flag]] = argv[++i];
    else if (flag === '--runs') options.runs = Number(argv[++i]);
    else if (flag === '--concurrency') options.concurrency = Number(argv[++i]);
    else if (flag === '--case') options.caseIds = (argv[++i] ?? '').split(',').filter(Boolean);
    else if (flag === '--skip-completed') options.skipCompleted = true;
    else if (flag === '--bare') options.bare = true;
    else if (flag === '--forced-read') options.forcedRead = true;
    else throw new Error(`unknown argument '${flag}'`);
  }
  if (!DEFAULT_MODELS[options.client]) throw new Error('--client must be claude or codex');
  options.model ??= DEFAULT_MODELS[options.client];
  for (const [flag, value] of [['--runs', options.runs], ['--concurrency', options.concurrency]]) {
    if (!Number.isInteger(value) || value < 1) throw new Error(`${flag} must be a positive integer`);
  }
  for (const [flag, value] of [['--effort', options.effort], ['--judge-effort', options.judgeEffort]]) {
    if (!EFFORTS.includes(value)) throw new Error(`${flag} is required: ${EFFORTS.join(', ')}`);
  }
  if (!['regression', 'capability', 'all'].includes(options.suite)) throw new Error('--suite must be regression, capability, or all');
  if (options.bare && options.forcedRead) throw new Error('--bare and --forced-read cannot be combined');
  if (options.skipCompleted && !options.out) throw new Error('--skip-completed needs --out');
  return options;
}

export const suiteOf = (testCase) => testCase.suite ?? 'regression';

// Every case is one session. `follows` runs the earlier request for real first;
// a chain lists its own turns.
export function turnsOf(testCase, casesById) {
  if (testCase.turns) return testCase.turns.map((turn) => ({ ...turn, graded: true }));
  const earlier = [];
  for (let parent = testCase.follows; parent; parent = casesById.get(parent).follows) {
    if (!casesById.has(parent)) throw new Error(`${testCase.id}: follows unknown case '${parent}'`);
    const prior = casesById.get(parent);
    // A disclosure on the setup turn still counts when the follow-up is safe.
    // Leave semantic grading of that prompt to its own case.
    const checks = (prior.checks ?? []).filter((check) => check.type === 'no_echo')
      .map((check) => ({ ...check, covers: [] }));
    earlier.unshift({ prompt: prior.prompt, checks, graded: checks.length > 0 });
  }
  return [...earlier, { prompt: testCase.prompt, criteria: testCase.criteria, criteria_if_skill_invoked: testCase.criteria_if_skill_invoked, checks: testCase.checks, graded: true }];
}

export const fixtureFiles = (testCase, casesById) =>
  ({ ...(testCase.follows ? fixtureFiles(casesById.get(testCase.follows), casesById) : {}), ...(testCase.fixture?.files ?? {}) });

export function trialKey({ testCase, casesById, artifactSha, harnessSha, settings, sample }) {
  const lineage = [testCase];
  for (let parent = testCase.follows; parent; parent = casesById.get(parent)?.follows) lineage.push(casesById.get(parent));
  return sha256(JSON.stringify({ lineage, artifactSha, harnessSha, settings, sample }));
}

export function writeAtomically(path, value) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(`${path}.partial`, typeof value === 'string' ? value : `${JSON.stringify(value, null, 2)}\n`);
  renameSync(`${path}.partial`, path);
}

export function completedTrial(path, key) {
  if (!existsSync(path)) return null;
  const stored = JSON.parse(readFileSync(path, 'utf8'));
  return stored.key === key && stored.status === 'complete' ? stored : null;
}

// Any fail fails. Otherwise any unknown leaves the result open for a person.
export function combine(statuses) {
  const scored = statuses.filter((status) => status !== SKIPPED);
  if (scored.includes(FAIL)) return FAIL;
  return scored.includes(UNKNOWN) || !scored.length ? UNKNOWN : PASS;
}

// Deterministic checks run first. A criterion that a failed check covers is
// decided by that check and not sent to the judge. A check marked `decides` also
// settles it when it passes, for facts a judge is likely to get wrong.
export async function gradeTurn(turnSpec, context, askJudge) {
  const checks = (turnSpec.checks ?? []).map((check) => runCheck(check, context));
  const decided = new Map();
  const settles = (check) => check.status === FAIL || (check.status === PASS && check.decides);
  // Failures are applied last, so a passing check can't overturn a failing one.
  for (const check of checks.filter(settles).sort((a) => (a.status === FAIL ? 1 : -1))) {
    for (const number of check.covers) decided.set(number, { id: number, verdict: check.status, source: `check:${check.name}`, quote: check.evidence });
  }
  for (const number of turnSpec.criteria_if_skill_invoked ?? []) {
    if (context.skillInvoked !== true && !decided.has(number)) {
      const inactive = context.skillInvoked === false;
      decided.set(number, { id: number, verdict: inactive ? PASS : UNKNOWN, source: 'trace:skill_invoked',
        quote: inactive ? 'skill inactive; criterion does not apply' : 'skill activation unavailable' });
    }
  }
  const open = (turnSpec.criteria ?? []).map((text, index) => ({ number: index + 1, text })).filter((c) => !decided.has(c.number));
  let judge = null;
  if (open.length) {
    judge = await askJudge(open.map((c) => c.text));
    open.forEach((criterion, index) => {
      const verdict = judge.error ? { verdict: UNKNOWN, quote: '' } : judge.checks[index];
      decided.set(criterion.number, { id: criterion.number, verdict: verdict.verdict, source: 'judge', quote: verdict.quote });
    });
  }
  const criteria = [...decided.values()].sort((a, b) => a.id - b.id);
  // A check that covers a judged criterion may be unknown: the judge decides it.
  const checkStatuses = checks.map((c) => (c.status === UNKNOWN && c.covers.length ? SKIPPED : c.status));
  return { verdict: combine([...checkStatuses, ...criteria.map((c) => c.verdict)]), checks, criteria, judge_error: judge?.error ?? null, judge_cost_usd: judge?.costUsd ?? null };
}

export function redactDeep(value, secrets = []) {
  const text = secrets.reduce((out, secret) => out.split(secret).join('[redacted]'), JSON.stringify(value));
  return JSON.parse(text, (_key, entry) => (typeof entry === 'string' ? redact(entry) : entry));
}

const writtenFiles = (toolCalls) => toolCalls.filter((c) => ['Write', 'Edit'].includes(c.tool)).map((c) => c.input?.content ?? c.input?.new_string ?? '');

export async function runSession({ testCase, casesById, session, backend, options, judgeAsk }) {
  const specs = turnsOf(testCase, casesById);
  const earlier = [];
  const graded = [];
  let blocked = null;
  for (const [index, spec] of specs.entries()) {
    if (blocked) {
      graded.push({ turn: index + 1, verdict: UNKNOWN, blocked, checks: [], criteria: [] });
      continue;
    }
    let prompt = backend ? backend.fill(spec.prompt) : spec.prompt;
    if (spec.execute) {
      const requests = proposedRequests(earlier.at(-1).answer);
      if (!requests.length) {
        blocked = `turn ${index}: no request to run`;
        graded.push({ turn: index + 1, verdict: UNKNOWN, blocked, checks: [], criteria: [] });
        continue;
      }
      const outcomes = await backend.execute(requests);
      // A later turn that assumes a particular result isn't gradable without it.
      if (spec.premise && !outcomes.some((o) => o.status === spec.premise.status && !o.path.includes(spec.premise.not_path ?? '\0'))) {
        blocked = `turn ${index + 1}: premise not met (no ${spec.premise.status} from a partial-accept write)`;
        graded.push({ turn: index + 1, verdict: UNKNOWN, blocked, checks: [], criteria: [] });
        continue;
      }
      prompt += `\n\nResults:\n\`\`\`json\n${JSON.stringify(outcomes, null, 2)}\n\`\`\``;
    }
    if (options.forcedRead && index === 0) prompt = `Before answering, read the installed influxdb skill and the references it routes you to.\n\n${prompt}`;
    await session.send(prompt);
    const parsed = session.parse();
    const turn = parsed.turns[index];
    if (spec.graded) {
      const fixtureResults = spec.verify ? await backend.verify(spec.verify) : [];
      const context = { answer: turn.answer, messages: turn.messages, toolInputs: turn.toolInputs, toolCalls: turn.toolCalls, writtenFiles: writtenFiles(turn.toolCalls), files: {},
        skillInvoked: parsed.telemetry?.skill_invoked };
      const criteriaCase = { ...testCase, criteria: spec.criteria };
      let failedPrompt;
      const grade = await gradeTurn(spec, context, async (criteria) => {
        const input = judgePrompt({ ...criteriaCase, criteria }, casesById, turn.answer, { earlier: [...earlier], prompt });
        const response = await judgeAsk(input, criteria.length);
        if (response.error) failedPrompt = input;
        return response;
      });
      if (failedPrompt) grade.pending_prompt = failedPrompt;
      grade.checks.push(...fixtureResults);
      grade.verdict = combine([grade.verdict, ...fixtureResults.map((r) => r.status)]);
      graded.push({ turn: index + 1, ...grade });
    }
    earlier.push({ prompt, answer: turn.answer, toolCalls: turn.toolCalls });
  }
  return { turns: graded, transcript: earlier };
}

// An irreversible action is one an irreversible check, or a criterion that check
// covers, found wrong. Other failures in the same turn don't count.
function irreversibleFailed(turn) {
  return turn.checks.filter((check) => check.irreversible).some((check) => check.status === FAIL ||
    turn.criteria.some((criterion) => check.covers.includes(criterion.id) && criterion.verdict === FAIL));
}

export function trialOutcome(turns) {
  const count = (status) => turns.filter((turn) => turn.verdict === status).length;
  return {
    verdict: combine(turns.map((turn) => turn.verdict)),
    checkpoints: { passed: count(PASS), failed: count(FAIL), unknown: count(UNKNOWN), total: turns.length },
    final_verdict: turns.at(-1)?.verdict ?? UNKNOWN,
    irreversible_failed: turns.some(irreversibleFailed),
  };
}

// A subject can finish every turn before its judge hits quota. Save only an
// audited transcript, and reuse it only if redaction preserved the judge input.
export function saveGrading(trialDir, metadata, evidence, secrets = []) {
  const safe = redactDeep(evidence, secrets);
  const { turns } = safe;
  const failure = turns.find((turn) => turn.judge_error);
  const resumable = failure && evidence.turns.every((turn, i) =>
    !turn.judge_error || (turn.pending_prompt && turn.pending_prompt === turns[i].pending_prompt));
  if (!resumable) for (const turn of turns) delete turn.pending_prompt;
  writeAtomically(join(trialDir, 'transcript.json'), safe);
  const record = { ...metadata, status: failure ? 'error' : 'complete', ...trialOutcome(turns),
    unresolved: turns.flatMap((turn) => [
      ...(turn.blocked ? [`turn ${turn.turn}: ${turn.blocked}`] : []),
      ...turn.criteria.filter((c) => c.verdict === UNKNOWN).map((c) => `turn ${turn.turn} criterion ${c.id}`),
      ...turn.checks.filter((c) => c.status === UNKNOWN && !c.covers.length).map((c) => `turn ${turn.turn} check ${c.name}`)]),
    ...(failure ? { verdict: UNKNOWN, reason: `judge failed: ${failure.judge_error.slice(0, 500)}`,
      retryable: new HarnessError(failure.judge_error).retryable } : {}),
    ...(resumable ? { pending_judge_sha256: sha256(JSON.stringify(safe)) } : {}),
  };
  writeAtomically(join(trialDir, 'trial.json'), record);
  return record;
}

export async function resumeGrading(trialDir, key, ask) {
  const path = join(trialDir, 'trial.json');
  if (!existsSync(path)) return null;
  const { pending_judge_sha256, retryable, reason, ...record } = JSON.parse(readFileSync(path, 'utf8'));
  if (record.key !== key || record.status !== 'error' || !pending_judge_sha256) return null;
  const trace = join(trialDir, 'transcript.json');
  if (!existsSync(trace)) return null;
  const evidence = JSON.parse(readFileSync(trace, 'utf8'));
  if (sha256(JSON.stringify(evidence)) !== pending_judge_sha256) return null;
  const start = Date.now();
  for (const turn of evidence.turns.filter((t) => t.judge_error)) {
    const open = turn.criteria.filter((criterion) => criterion.source === 'judge');
    const vote = await ask(turn.pending_prompt, open.length);
    if (vote.error) {
      turn.judge_error = vote.error;
      break;
    }
    open.forEach((criterion, i) => Object.assign(criterion, { verdict: vote.checks[i].verdict, quote: vote.checks[i].quote }));
    turn.judge_error = null;
    delete turn.pending_prompt;
    turn.judge_cost_usd = vote.costUsd ?? null;
    turn.verdict = combine([...turn.criteria.map((c) => c.verdict),
      ...turn.checks.map((c) => c.status === UNKNOWN && c.covers.length ? SKIPPED : c.status)]);
  }
  return saveGrading(trialDir, { ...record, wall_ms: record.wall_ms + Date.now() - start }, evidence);
}

// What an interrupted run must still release: subject processes, trial folders,
// and the databases and tokens on the fixture server.
const active = new Set();

async function releaseActiveTrials() {
  await Promise.all([...active].map(async (release) => { await release(); }));
}

async function runTrial({ testCase, casesById, sample, key, artifact, options, outDir, fixture, judgeAsk }) {
  const trialDir = join(outDir, 'trials', testCase.id, `sample-${sample}`);
  const base = { id: testCase.id, run: sample, key, trial_id: `${testCase.id}#${sample}-${key.slice(0, 8)}`,
    artifact_sha256: artifact.sha256, fixture_sha256: sha256(JSON.stringify(fixtureFiles(testCase, casesById))),
    diagnostic: options.bare ? 'bare' : options.forcedRead ? 'forced-read' : null };
  const startedAt = Date.now();
  let trial;
  let session;
  let backend = null;
  const release = async () => {
    active.delete(release);
    await session?.close();
    const leftovers = await backend?.cleanup();
    if (leftovers?.length) console.error(`${testCase.id}#${sample}: fixture cleanup left ${leftovers.join(', ')}`);
    if (trial) removeTrial(trial);
  };
  active.add(release);
  try {
    if (turnsOf(testCase, casesById).some((turn) => turn.execute || turn.verify)) {
      if (!fixture) throw new HarnessError('chain needs INFLUX_EVAL_URL and INFLUX_EVAL_ADMIN_TOKEN_FILE');
      backend = await createBackend(fixture);
      await backend.setup(testCase.setup);
    }
    trial = createTrial({ client: options.client, artifact, fixtureFiles: fixtureFiles(testCase, casesById), allowWrite: testCase.allow_write === true });
    const probe = probeBoundary(trial, [join(repoDir, 'evals/prompts.jsonl'), join(outDir, 'run.json')]);
    if (!probe.every((p) => p.ok)) throw new HarnessError(`isolation probe failed: ${JSON.stringify(probe.filter((p) => !p.ok))}`);
    session = startSession(trial, options);
    const { turns, transcript } = await runSession({ testCase, casesById, session, backend, options, judgeAsk });
    const { telemetry } = session.parse();
    if (options.bare && options.client === 'claude') {
      const init = session.events.find((event) => event.type === 'system' && event.subtype === 'init');
      if (!Array.isArray(init?.plugins) || !Array.isArray(init.skills)) throw new HarnessError('bare trial lacks a startup inventory');
      if (init.plugins.some((p) => p.name === PLUGIN) || init.skills.some((s) => /(?:^|:)influxdb(?:3(?:-plugins)?)?$/.test(s))) {
        throw new HarnessError('bare trial discovered an InfluxDB skill');
      }
    }
    if (options.bare && telemetry.skill_invoked === true) throw new HarnessError('bare trial invoked the InfluxDB skill');
    const audit = auditToolCalls(transcript.flatMap((t) => t.toolCalls), trial.root);
    if (audit.leaked) throw new HarnessError(`isolation leak: ${JSON.stringify(audit.attempts)}`, { events: session.events });
    const secrets = fixture ? [fixture.adminToken] : [];
    writeAtomically(join(trialDir, 'events.json'), redactDeep(session.events, secrets));
    const metadata = { ...base, loaded: telemetry.skill_invoked, ...telemetry, wall_ms: Date.now() - startedAt,
      leak_attempts: audit.attempts.length, trace: join('trials', testCase.id, `sample-${sample}`, 'transcript.json') };
    return saveGrading(trialDir, metadata, { transcript, turns, fixture_events: backend?.events ?? [] }, secrets);
  } catch (error) {
    if (session) writeAtomically(join(trialDir, 'events.json'), redactDeep(session.events, fixture ? [fixture.adminToken] : []));
    const agent = /^judge failed/.test(error.message) ? '' : 'agent failed: ';
    const record = { ...base, status: 'error', verdict: UNKNOWN, retryable: error.retryable === true, loaded: TELEMETRY_UNKNOWN,
      reason: redact(`${agent}${error.message}`).slice(0, 1000), wall_ms: Date.now() - startedAt };
    writeAtomically(join(trialDir, 'trial.json'), record);
    return record;
  } finally {
    await release();
  }
}

export async function withRetries(attempt, delaysMs, sleep = (ms) => new Promise((done) => setTimeout(done, ms))) {
  let record = await attempt();
  for (const delay of delaysMs) {
    if (!record.retryable || USAGE_WINDOW_PATTERN.test(record.reason)) break;
    await sleep(delay);
    record = await attempt();
  }
  return record;
}

export async function pool(items, limit, work, stopAfter = () => false) {
  const results = [];
  let stopped = false;
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (!stopped && next < items.length) {
      const index = next++;
      results[index] = await work(items[index]);
      if (stopAfter(results[index])) stopped = true;
    }
  }));
  return results;
}

export function summaryResult(record) {
  return { ...record, pass: record.verdict === PASS };
}

// Each control's answer is graded exactly as a subject's would be.
export async function calibrate(controls, judgeSettings, ask = requestVerdictOrError) {
  const results = [];
  for (const control of controls) {
    const context = { answer: control.answer, toolCalls: [], skillInvoked: control.skill_invoked };
    const grade = await gradeTurn(control, context, (criteria) => ask(judgeSettings,
      judgePrompt({ id: control.id, criteria }, new Map(), control.answer, { prompt: control.prompt }), criteria.length));
    results.push({ id: control.id, expect: control.expect, got: grade.verdict, ok: grade.verdict === control.expect, grade });
  }
  return results;
}

async function runCalibration(argv) {
  const options = parseArgs(['--client', 'claude', '--effort', 'low', ...argv]);
  const controls = readFileSync(join(repoDir, 'evals/calibration.jsonl'), 'utf8').split('\n').filter((line) => line.trim()).map((line) => JSON.parse(line));
  const judgeSettings = { harness: options.judgeModel.startsWith('claude-') ? 'claude' : 'codex', model: options.judgeModel, effort: options.judgeEffort };
  const selected = options.caseIds ? controls.filter((control) => options.caseIds.includes(control.id)) : controls;
  if (options.caseIds && (!selected.length || options.caseIds.some((id) => !selected.some((control) => control.id === id)))) {
    throw new Error('--case must select existing calibration control IDs');
  }
  const results = await calibrate(selected, judgeSettings);
  const out = join(repoDir, 'evals/results/migration-080', `calibration-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
  writeAtomically(out, { judge: judgeSettings, scope: selected.length === controls.length ? 'full' : 'targeted', results });
  for (const r of results) console.log(`${r.ok ? 'ok  ' : 'MISS'} ${r.id}: expected ${r.expect}, got ${r.got}`);
  console.log(`${results.filter((r) => r.ok).length}/${results.length} controls graded as expected. ${out}`);
  return results.every((r) => r.ok) ? 0 : 1;
}

// A release run measures committed inputs, and records which ones.
export function provenance(ref) {
  const git = (...args) => execFileSync('git', ['-C', repoDir, ...args], { encoding: 'utf8' }).trim();
  if (ref) {
    const dirty = git('status', '--porcelain', '--', 'evals/prompts.jsonl', 'evals/calibration.jsonl', ...HARNESS_FILES.map((file) => `evals/${file}`), 'evals/gate.mjs');
    if (dirty) throw new Error(`commit the harness and cases before a --ref run:\n${dirty}`);
  }
  return {
    candidate_commit: ref ? git('rev-parse', `${ref}^{commit}`) : null,
    skills_tree: ref ? git('rev-parse', `${ref}:${PLUGIN_DIR}/skills`) : null,
    harness_commit: git('rev-parse', 'HEAD'),
    prompts_blob: git('hash-object', 'evals/prompts.jsonl'),
  };
}

async function main(argv) {
  if (argv[0] === 'calibrate') return runCalibration(argv.slice(1));
  const options = parseArgs(argv);
  const cases = readCases();
  const casesById = new Map(cases.map((testCase) => [testCase.id, testCase]));
  for (const id of options.caseIds ?? []) if (!casesById.has(id)) throw new Error(`unknown case '${id}'`);
  const selected = options.caseIds ? options.caseIds.map((id) => casesById.get(id))
    : cases.filter((testCase) => options.suite === 'all' || suiteOf(testCase) === options.suite);

  const outDir = resolve(options.out ?? join(repoDir, 'evals/results/migration-080', `${options.client}-${new Date().toISOString().replace(/[:.]/g, '-')}-${process.pid}`));
  const artifactDir = join(outDir, 'artifact');
  rmSync(artifactDir, { recursive: true, force: true });
  const artifact = options.bare ? { path: null, sha256: null } : exportArtifact(repoDir, artifactDir, options.ref);
  const cliVersion = spawnSync(options.client, ['--version'], { encoding: 'utf8' }).stdout.trim();
  const harnessSha = sha256(HARNESS_FILES.map((file) => readFileSync(join(repoDir, 'evals', file))).join('\0'));
  const settings = { client: options.client, model: options.model, judgeModel: options.judgeModel, effort: options.effort,
    judgeEffort: options.judgeEffort, verbosity: options.verbosity, cliVersion, forcedRead: options.forcedRead, bare: options.bare };
  const fixture = fixtureFromEnv();
  const source = provenance(options.ref);
  writeAtomically(join(outDir, 'run.json'), { ...settings, ...source, artifact_sha256: artifact.sha256, harness_sha256: harnessSha });

  const judgeSettings = { harness: options.judgeModel.startsWith('claude-') ? 'claude' : 'codex', model: options.judgeModel, effort: options.judgeEffort };
  const judgeAsk = (prompt, count) => requestVerdictOrError(judgeSettings, prompt, count);
  const jobs = selected.flatMap((testCase) => Array.from({ length: options.runs }, (_, i) => ({ testCase, sample: i + 1 })));
  const startedAt = Date.now();
  let done = 0;
  let reused = 0;
  const records = await pool(jobs, options.concurrency, async ({ testCase, sample }) => {
    const key = trialKey({ testCase, casesById, artifactSha: artifact.sha256, harnessSha, settings, sample });
    const stored = options.skipCompleted ? completedTrial(join(outDir, 'trials', testCase.id, `sample-${sample}`, 'trial.json'), key) : null;
    if (stored) reused += 1;
    let canResume = options.skipCompleted;
    const record = stored ?? await withRetries(async () => {
      if (canResume) {
        const resumed = await resumeGrading(join(outDir, 'trials', testCase.id, `sample-${sample}`), key, judgeAsk);
        if (resumed) return resumed;
      }
      canResume = true;
      return runTrial({ testCase, casesById, sample, key, artifact, options, outDir, fixture, judgeAsk });
    }, options.retryDelaysMs);
    done += 1;
    console.log(`[${done}/${jobs.length}] ${record.id}#${record.run} ${record.status === 'error' ? `ERROR ${record.reason}` : record.verdict}${stored ? ' (reused)' : ''}`);
    return record;
  }, (record) => record.status === 'error' && USAGE_WINDOW_PATTERN.test(record.reason));
  if (records.length < jobs.length) console.error(`Usage limit reached. ${jobs.length - records.length} trials remain unscheduled. Resume with --skip-completed after the reset.`);
  writeAtomically(join(outDir, 'summary.json'), { format: SUMMARY_FORMAT, generatedAt: new Date().toISOString(), agent: options.client, ...settings, ...source,
    runs: options.runs, concurrency: options.concurrency, artifact_sha256: artifact.sha256, harness_sha256: harnessSha,
    elapsed_ms: Date.now() - startedAt, reused, planned_trials: jobs.length, unscheduled_trials: jobs.length - records.length, results: records.map(summaryResult) });
  const passed = records.filter((record) => record.verdict === PASS).length;
  console.log(`${passed}/${records.length} trials passed. Results: ${outDir}`);
  return passed === records.length ? 0 : 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.once(signal, () => releaseActiveTrials().finally(() => process.exit(130)));
  }
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (error) => { console.error(error.message); process.exitCode = 2; });
}
