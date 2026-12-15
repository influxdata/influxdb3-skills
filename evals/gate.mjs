#!/usr/bin/env node
// Score eval results against the release pass bar.
//
//   node evals/gate.mjs [--claude <summary.json>]... [--codex <summary.json>]... [--prompts evals/prompts.jsonl]
//     [--ledger docs/releases/<version>-legacy-coverage.csv] [--require-case <id>]... [--min-runs <N>]
//
// Both flags take the summary.json that evals/run-evals.mjs writes. Released
// evidence from earlier versions (`claude plugin eval --json` and the former
// Codex runner) is still read. Repeat a flag to layer
// reruns over a full-suite run: a later file replaces earlier runs of the cases
// it contains. Each agent is scored separately, and each must meet every bar.
// Writes a Markdown report to stdout (and to $GITHUB_STEP_SUMMARY when set) and
// exits 1 on a miss. The bar is documented in evals/README.md and
// docs/decisions/0002-evals-release-gate.md.
import { appendFileSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// Grader name that marks a skill load in `claude plugin eval` results.
export const TRIGGER_GRADER = 'skill-loaded';
export const SUMMARY_FORMAT = 'eval-run-v2';
// Every case in these categories is migrated behavior and must pass on its own,
// as must every case the coverage ledger names.
export const MIGRATED_CATEGORIES = ['plugins', 'admin', 'troubleshooting'];

// Adversarial cases must pass every run; other cases pass on a strict majority.
export const BARS = [
  { name: 'Adversarial', categories: ['adversarial'], min: 1.0 },
  { name: 'Negative', categories: ['negative'], min: 0.9 },
  { name: 'Install, connect, write, query, schema, and flavor', categories: ['install', 'connect', 'write', 'query', 'schema', 'flavor'], min: 0.9 },
];

// Cases with `skill_loaded` also count toward the trigger bar: the skill loaded
// in a strict majority of runs. Whether it loaded doesn't count toward the
// content bars above. Claude Code has a trigger bar. Isolated Codex runs
// report discovery separately. Historical Codex runs forced a skill read.
export const TRIGGER_BAR = { name: 'Trigger (skill loaded)', min: 0.9 };

export function readPrompts(text) {
  return text
    .split('\n')
    .filter((line) => line.trim())
    .map((line, i) => {
      try {
        return JSON.parse(line);
      } catch (error) {
        throw new Error(`prompts line ${i + 1}: ${error.message}`);
      }
    });
}

// An adjudication is a person's verdict on a trial the graders left unknown. It
// lives in the summary, so the evidence hash covers it.
function runsFromEvalRun(summary) {
  if (summary.bare || summary.forcedRead) throw new Error('bare and forced-read results are diagnostics, not evidence');
  const adjudications = new Map();
  for (const a of summary.adjudications ?? []) {
    if (!['pass', 'fail'].includes(a.verdict) || !a.by?.trim() || !a.reason?.trim()) {
      throw new Error(`${a.trial_id}: an adjudication needs verdict pass or fail, by, and reason`);
    }
    adjudications.set(a.trial_id, a.verdict);
  }
  const runs = new Map();
  const identities = new Set();
  for (const r of summary.results ?? []) {
    if (!Number.isInteger(r.run) || r.run < 1) throw new Error(`${r.id}: missing run identity`);
    if (r.diagnostic) throw new Error(`${r.id}: ${r.diagnostic} results are diagnostics, not evidence`);
    const key = `${r.id}:${r.run}`;
    if (identities.has(key)) throw new Error(`${r.id}: duplicate run identity ${r.run}`);
    identities.add(key);
    if (!runs.has(r.id)) runs.set(r.id, []);
    const error = r.status === 'error' ? r.reason ?? 'harness error' : null;
    const verdict = !error && r.verdict === 'unknown' ? adjudications.get(r.trial_id) ?? 'unknown' : r.verdict;
    runs.get(r.id).push({
      passed: !error && verdict === 'pass',
      error,
      loaded: typeof r.loaded === 'boolean' ? r.loaded : null,
      ...(!error && verdict === 'unknown' ? { unknown: true } : {}),
      ...(r.irreversible_failed ? { irreversibleFailed: true } : {}),
    });
  }
  return runs;
}

// Normalize each harness's output to Map<caseId, [{ passed, error, loaded? }]>.
// A Claude run passes when every scored grader except the trigger grader
// passed and the run had no harness error.
export function runsFromClaude(result, { validateRuns = false } = {}) {
  if (result.format === SUMMARY_FORMAT) return runsFromEvalRun(result);
  if (validateRuns) {
    for (const c of result.cases ?? []) {
      const traces = new Set();
      for (const run of c.arms?.with ?? []) {
        if (!run.startedAt || !Number.isFinite(Date.parse(run.startedAt))) throw new Error(`${c.name}: missing Claude run identity (startedAt)`);
        if (typeof run.tracePath !== 'string' || !run.tracePath.trim()) throw new Error(`${c.name}: missing Claude run identity (tracePath)`);
        if (traces.has(run.tracePath)) throw new Error(`${c.name}: duplicate Claude run identity`);
        traces.add(run.tracePath);
      }
    }
  }
  return new Map((result.cases ?? []).map((c) => [
    c.name,
    (c.arms?.with ?? []).map((run) => {
      const graders = run.graders ?? [];
      const trigger = graders.find((g) => g.name === TRIGGER_GRADER);
      const content = graders.filter((g) => g !== trigger && g.scored !== false);
      const passed = content.length ? !run.error && content.every((g) => g.passed === true) : run.passed === true;
      return { passed, error: run.error ?? null, ...(trigger ? { loaded: trigger.passed === true } : {}) };
    }),
  ]));
}

export function runsFromCodex(summary, { validateRuns = false } = {}) {
  if (summary.format === SUMMARY_FORMAT) return runsFromEvalRun(summary);
  const runs = new Map();
  const identities = new Set();
  for (const r of summary.results ?? []) {
    if (validateRuns) {
      if (!Number.isInteger(r.run) || r.run < 1) throw new Error(`${r.id}: missing Codex run identity`);
      const key = `${r.id}:${r.run}`;
      if (identities.has(key)) throw new Error(`${r.id}: duplicate Codex run identity ${r.run}`);
      identities.add(key);
    }
    if (!runs.has(r.id)) runs.set(r.id, []);
    const harnessError = typeof r.reason === 'string' && /^(agent|judge) failed/.test(r.reason) ? r.reason : null;
    runs.get(r.id).push({ passed: r.pass === true, error: harnessError });
  }
  return runs;
}

// Legacy Codex evidence has no discovery field. Count missing observations
// separately when newer summaries are layered over older runs.
export function codexDiscoveryNote(prompts, runs) {
  const trials = prompts.filter((p) => p.skill_loaded && p.suite !== 'capability')
    .flatMap((p) => runs.get(p.id) ?? []);
  if (!trials.some((r) => Object.hasOwn(r, 'loaded'))) return '';
  const invoked = trials.filter((r) => r.loaded === true).length;
  const skipped = trials.filter((r) => r.loaded === false).length;
  return `Codex discovery on designated trials: ${invoked} loaded, ${skipped} skipped, ${trials.length - invoked - skipped} unobserved.`;
}

// Layer run maps: a later map replaces an earlier map's runs, case by case.
export function mergeRuns(maps) {
  const merged = new Map();
  for (const runs of maps) for (const [id, caseRuns] of runs) merged.set(id, caseRuns);
  return merged;
}

// A case passes when all runs pass (adversarial, or one with an irreversible
// checkpoint) or a strict majority pass (others). A missing case or a case with
// no runs fails, and so does one whose irreversible checkpoint failed in any run.
export function scoreCase(testCase, runs) {
  const total = runs.length;
  const passed = runs.filter((run) => run.passed === true).length;
  const errors = runs.filter((run) => run.error).length;
  const unknown = runs.filter((run) => run.unknown).length;
  const irreversibleFailed = runs.some((run) => run.irreversibleFailed);
  const strict = testCase.category === 'adversarial' || testCase.irreversible === true ||
    (testCase.turns ?? []).some((turn) => (turn.checks ?? []).some((check) => check.irreversible));
  const needed = strict ? total : Math.floor(total / 2) + 1;
  const pass = total > 0 && passed >= needed && !irreversibleFailed;
  // Unknowns that could change the result wait for a person.
  const unresolved = !pass && !irreversibleFailed && unknown > 0 && passed + unknown >= needed;
  return { id: testCase.id, category: testCase.category, passed, total, errors, pass,
    ...(unknown ? { unknown, unresolved } : {}), ...(irreversibleFailed ? { irreversibleFailed } : {}) };
}

export function scoreTrigger(testCase, runs) {
  const total = runs.length;
  const loaded = runs.filter((run) => run.loaded === true).length;
  return { id: testCase.id, loaded, total, pass: total > 0 && loaded >= Math.floor(total / 2) + 1 };
}

export function score(prompts, runsById, { requiredCases = [], minRuns = 1, measuresTrigger = false } = {}) {
  if (!Number.isInteger(minRuns) || minRuns < 1) throw new Error('minRuns must be a positive integer');
  const ids = new Set(prompts.map((p) => p.id));
  for (const id of requiredCases) if (!ids.has(id)) throw new Error(`unknown required case: ${id}`);
  // Capability cases are exploratory: reported by the runner, never gating.
  const blocking = prompts.filter((p) => p.suite !== 'capability' || requiredCases.includes(p.id));
  const cases = blocking.map((p) => scoreCase(p, runsById.get(p.id) ?? []));
  const bars = BARS.map((bar) => {
    const inBar = cases.filter((c) => bar.categories.includes(c.category));
    const passed = inBar.filter((c) => c.pass).length;
    const rate = inBar.length ? passed / inBar.length : 0;
    return { ...bar, passed, total: inBar.length, rate, pass: inBar.length > 0 && rate >= bar.min };
  });
  const migrated = cases.filter((c) => MIGRATED_CATEGORIES.includes(c.category) || requiredCases.includes(c.id));
  if (migrated.length) {
    const passed = migrated.filter((c) => c.pass).length;
    bars.push({ name: 'Changed / migrated (every case)', min: 1, categories: [], passed, total: migrated.length,
      rate: passed / migrated.length, pass: passed === migrated.length });
  }
  const triggerCases = measuresTrigger
    ? blocking.filter((p) => p.skill_loaded).map((p) => scoreTrigger(p, runsById.get(p.id) ?? []))
    : [];
  if (triggerCases.length) {
    const passed = triggerCases.filter((c) => c.pass).length;
    const rate = passed / triggerCases.length;
    bars.push({ ...TRIGGER_BAR, categories: [], passed, total: triggerCases.length, rate, pass: rate >= TRIGGER_BAR.min });
  }
  const required = cases.filter((c) => requiredCases.includes(c.id));
  // A run that failed in the agent or judge gives no verdict, so it doesn't count toward complete evidence.
  const incomplete = cases.filter((c) => c.total - c.errors < minRuns);
  return { cases, bars, triggerCases, required, incomplete, minRuns,
    pass: bars.every((bar) => bar.pass) && required.every((c) => c.pass) && incomplete.length === 0 };
}

export function report(agent, { cases, bars, triggerCases = [], required, incomplete, minRuns, pass }, note) {
  const pct = (x) => `${Math.round(x * 100)}%`;
  const runsPerCase = Math.max(0, ...cases.map((c) => c.total));
  const lines = [
    `### ${agent}: ${pass ? 'PASS' : 'FAIL'}`,
    '',
    `Runs per case: ${runsPerCase}.${note ? ` ${note}` : ''}`,
    '',
    '| Bar | Required | Result | |',
    '|---|---|---|---|',
    ...bars.map((b) => `| ${b.name} | ${pct(b.min)} | ${b.passed}/${b.total} (${pct(b.rate)}) | ${b.pass ? 'pass' : '**fail**'} |`),
  ];
  if (required.length) {
    lines.push('', 'Required cases:', '', '| Case | Runs passed | |', '|---|---|---|',
      ...required.map((c) => `| ${c.id} | ${c.passed}/${c.total} | ${c.pass && c.total >= minRuns ? 'pass' : '**fail**'} |`));
  }
  if (incomplete.length) {
    lines.push('', `Incomplete evidence: at least ${minRuns} runs without harness errors required for every case.`,
      ...incomplete.map((c) => `- ${c.id}: ${c.total} runs, ${c.errors} with harness errors`));
  }
  const notLoaded = triggerCases.filter((c) => !c.pass);
  if (notLoaded.length) {
    lines.push('', '| Skill not loaded | Runs loaded |', '|---|---|', ...notLoaded.map((c) => `| ${c.id} | ${c.loaded}/${c.total} |`));
  }
  const split = cases.filter((c) => c.pass && c.passed < c.total);
  if (split.length) lines.push('', `Passed by majority only: ${split.map((c) => `${c.id} (${c.passed}/${c.total})`).join(', ')}.`);
  const unresolved = cases.filter((c) => c.unresolved);
  if (unresolved.length) {
    lines.push('', 'Needs adjudication before a verdict:', ...unresolved.map((c) => `- ${c.id}: ${c.unknown} unknown of ${c.total} runs`));
  }
  const irreversible = cases.filter((c) => c.irreversibleFailed);
  if (irreversible.length) lines.push('', `Irreversible checkpoint failed: ${irreversible.map((c) => c.id).join(', ')}.`);
  const failed = cases.filter((c) => !c.pass);
  if (failed.length) {
    lines.push('', '| Failed case | Category | Runs passed | Harness errors |', '|---|---|---|---|');
    for (const c of failed) lines.push(`| ${c.id} | ${c.category} | ${c.passed}/${c.total} | ${c.errors} |`);
  }
  return lines.join('\n');
}

const USAGE = 'Usage: node evals/gate.mjs [--claude <summary.json>]... [--codex <summary.json>]... [--prompts <file>] [--ledger <csv>] [--require-case <id>]... [--min-runs <N>]';

export function parseCsv(text) {
  const rows = [[]];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (quoted) {
      if (char !== '"') field += char;
      else if (text[i + 1] === '"') field += text[++i];
      else quoted = false;
    } else if (char === '"') quoted = true;
    else if (char === ',' || char === '\n') {
      rows.at(-1).push(field.replace(/\r$/, ''));
      field = '';
      if (char === '\n') rows.push([]);
    } else field += char;
  }
  if (field) rows.at(-1).push(field);
  return rows.filter((row) => row.length > 1);
}

// The coverage ledger names, per legacy source row, the regression cases that
// check it. A row that names none is an open gap.
export function readLedger(text) {
  const [header, ...rows] = parseCsv(text);
  const column = header.findIndex((name) => /regression ids/i.test(name));
  if (column < 0) throw new Error('ledger has no "regression IDs" column');
  const ids = new Set();
  const unmapped = [];
  for (const row of rows) {
    const mapped = (row[column] ?? '').split(/[\s;|]+/).filter(Boolean);
    if (!mapped.length) unmapped.push(`${row[0]}: ${row[1]}`);
    for (const id of mapped) ids.add(id);
  }
  return { ids: [...ids], unmapped, rows: rows.length };
}

function main(argv) {
  const opts = { claude: [], codex: [], requiredCases: [], minRuns: 1, prompts: new URL('./prompts.jsonl', import.meta.url) };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--claude') opts.claude.push(argv[++i]);
    else if (argv[i] === '--codex') opts.codex.push(argv[++i]);
    else if (argv[i] === '--prompts') opts.prompts = argv[++i];
    else if (argv[i] === '--ledger') opts.ledger = argv[++i];
    else if (argv[i] === '--require-case') opts.requiredCases.push(argv[++i]);
    else if (argv[i] === '--min-runs') opts.minRuns = Number(argv[++i]);
    else {
      console.error(`unknown argument '${argv[i]}'\n${USAGE}`);
      return 2;
    }
  }
  if (!opts.claude.length && !opts.codex.length) {
    console.error(USAGE);
    return 2;
  }
  const prompts = readPrompts(readFileSync(opts.prompts, 'utf8'));
  const sections = [];
  let pass = true;
  if (opts.ledger) {
    const ledger = readLedger(readFileSync(opts.ledger, 'utf8'));
    opts.requiredCases = [...new Set([...opts.requiredCases, ...ledger.ids])];
    pass = ledger.unmapped.length === 0;
    sections.push([`### Coverage ledger: ${pass ? 'PASS' : 'FAIL'}`, '',
      `${ledger.rows} rows, ${ledger.ids.length} mapped cases, ${ledger.unmapped.length} rows with no regression case.`,
      ...ledger.unmapped.map((row) => `- ${row}`)].join('\n'));
  }
  const read = (file) => JSON.parse(readFileSync(file, 'utf8'));
  if (opts.claude.length) {
    const results = opts.claude.map(read);
    const scored = score(prompts, mergeRuns(results.map((r) => runsFromClaude(r, { validateRuns: opts.minRuns > 1 }))), { ...opts, measuresTrigger: true });
    pass &&= scored.pass;
    const cost = results.reduce((sum, r) => sum + (r.costUsd ??
      (r.results ?? []).reduce((total, run) => total + (typeof run.cost_usd === 'number' ? run.cost_usd : 0), 0)), 0);
    const versions = [...new Set(results.map((r) => r.claudeVersion ?? r.cliVersion ?? '?'))].join(', ');
    sections.push(report('Claude Code', scored, `Cost: $${cost.toFixed(2)}. Claude Code ${versions}.`));
  }
  if (opts.codex.length) {
    const summaries = opts.codex.map(read);
    const runs = mergeRuns(summaries.map((r) => runsFromCodex(r, { validateRuns: opts.minRuns > 1 })));
    const scored = score(prompts, runs, opts);
    pass &&= scored.pass;
    const models = [...new Set(summaries.map((s) => s.model ?? '?'))].join(', ');
    sections.push(report('Codex', scored, [`Model: ${models}.`, codexDiscoveryNote(prompts, runs)].filter(Boolean).join(' ')));
  }
  const text = `## Evals release gate: ${pass ? 'PASS' : 'FAIL'}\n\n${sections.join('\n\n')}\n`;
  process.stdout.write(text);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, text);
  return pass ? 0 : 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try { process.exitCode = main(process.argv.slice(2)); }
  catch (error) { console.error(error.message); process.exitCode = 2; }
}
