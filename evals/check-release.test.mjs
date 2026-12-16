import { codexDiscoveryNote } from './gate.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, renameSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { uncitedLiveVerified } from './changelog-claims.mjs';
import { slimRuns } from './slim-evidence.mjs';

const command = resolve('evals/check-release.mjs');

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'skills-release-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args) => {
    const r = spawnSync('git', args, { cwd: dir, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  const write = (path, value) => {
    mkdirSync(join(dir, path, '..'), { recursive: true });
    writeFileSync(join(dir, path), value);
  };
  const commit = () => { git('add', '.'); git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'fixture'); };
  const run = (...args) => spawnSync(process.execPath, [command, ...args], { cwd: dir, encoding: 'utf8' });
  git('init', '-q');
  write('plugins/influxdb3-skills/skills/influxdb/SKILL.md', '---\nmetadata:\n  docs_checked_against: "influxdb3-core 3.12.1, influxdb3-enterprise 3.12.1"\n---\nOriginal guidance\n');
  write('plugins/influxdb3-skills/plugin.json', '{"version":"0.7.2"}');
  write('CHANGELOG.md', '# Changelog\n\n## [0.7.3] — Unreleased\n\n### Live-verified behavior corrections\n\n- Fixture correction. Claim claim-20261015-0107.\n');
  write('evals/prompts.jsonl', ['adversarial', 'negative', 'connect', 'plugins'].map((category) => JSON.stringify({ id: category, category, prompt: 'Original' })).join('\n'));
  commit();
  return { dir, git, write, commit, run, base: git('rev-parse', 'HEAD') };
}

test('unlabeled skill and prompt changes trigger full verification; process docs do not', (t) => {
  const f = fixture(t);
  f.write('docs/publishing.md', 'Process correction\n');
  f.commit();
  const unchanged = f.run('plan', '--base', f.base);
  assert.equal(unchanged.status, 0, unchanged.stderr);
  assert.equal(JSON.parse(unchanged.stdout).run, false);
  f.write('plugins/influxdb3-skills/skills/influxdb/SKILL.md', 'metadata:\n  docs_checked_against: "influxdb3-core 3.12.1, influxdb3-enterprise 3.12.1"\nChanged guidance\n');
  f.commit();
  const changed = f.run('plan', '--base', f.base);
  assert.equal(changed.status, 0, changed.stderr);
  assert.equal(JSON.parse(changed.stdout).run, true);
  assert.equal(JSON.parse(f.run('plan', '--base', f.base, '--release').stdout).run, true);
  const noBump = f.run('verify', '--base', f.base);
  assert.equal(noBump.status, 1);
  assert.match(noBump.stderr, /new shared package version/);
});

test('release verification checks version, exact evidence hashes, required cases, and both agents', (t) => {
  const f = fixture(t);
  f.write('plugins/influxdb3-skills/plugin.json', '{"version":"0.7.3"}');
  f.commit();
  const prompts = ['adversarial', 'negative', 'connect', 'plugins'].map((category) => ({ id: category, category }));
  const claude = { cases: prompts.map(({ id }) => ({ name: id, arms: { with: [true, true, true].map((passed) => ({ passed })) } })) };
  const codex = { model: 'fixed-answer-model', judgeModel: 'fixed-judge', effort: 'medium', judgeEffort: 'medium', verbosity: null,
    results: prompts.flatMap(({ id }) => [1, 2, 3].map((run) => ({ id, run, pass: true }))) };
  const manifest = { release: 'v0.7.3', skills_tree: f.git('rev-parse', 'HEAD:plugins/influxdb3-skills/skills'), prompts_blob: f.git('rev-parse', 'HEAD:evals/prompts.jsonl'),
    required_cases: ['plugins'], review_record: 'docs/review.md',
  };
  f.write('docs/review.md', 'Reviewed.\n');
  for (const agent of ['claude', 'codex']) {
    manifest[agent] = [{ file: `${agent}.runs.json`, skills_tree: manifest.skills_tree, prompts_blob: manifest.prompts_blob, runs: 3,
      model: 'fixed-answer-model', judge: 'fixed-judge', effort: 'medium', judge_effort: 'medium',
      ...(agent === 'codex' ? { verbosity: null } : {}), cli_version: '1.0' }];
  }
  const save = () => {
    for (const c of claude.cases) c.arms.with.forEach((r, i) => {
      r.startedAt ??= new Date(1700000000000 + i * 1000).toISOString();
      r.tracePath ??= `/tmp/${c.name}/session-${i}/trace.jsonl`;
    });
    for (const [agent, full] of [['claude', claude], ['codex', codex]]) {
      const slim = slimRuns(agent, JSON.stringify(full));
      manifest[agent][0].source_sha256 = slim.source_sha256;
      f.write(`evals/evidence/v0.7.3/${agent}.runs.json`, JSON.stringify(slim));
    }
    f.write('evals/evidence/v0.7.3/manifest.json', JSON.stringify(manifest));
    f.commit();
    return f.run('verify', '--base', f.base);
  };
  const good = save();
  assert.equal(good.status, 0, good.stderr);
  f.write('evals/evidence/v0.7.3/codex.runs.json', JSON.stringify({ ...slimRuns('codex', JSON.stringify(codex)), source_sha256: 'f'.repeat(64) }));
  f.commit();
  assert.match(f.run('verify', '--base', f.base).stderr, /source_sha256 does not match/);
  f.write('evals/evidence/v0.7.3/claude.runs.json', JSON.stringify(claude));
  f.commit();
  assert.match(f.run('verify', '--base', f.base).stderr, /not a claude runs-v1 file/);
  manifest.review_record = 'docs/missing.md';
  assert.match(save().stderr, /review_record/);
  manifest.review_record = 'docs/review.md';
  codex.judgeModel = 'other-judge';
  assert.match(save().stderr, /result models do not match/);
  codex.judgeModel = 'fixed-judge';
  manifest.claude.push({ ...manifest.claude[0], judge: 'other-judge' });
  assert.match(save().stderr, /model or effort changed during measurement/);
  manifest.claude.pop();
  manifest.claude.push({ ...manifest.claude[0], effort: 'high' });
  assert.match(save().stderr, /model or effort changed during measurement/);
  manifest.claude.pop();
  delete manifest.claude[0].judge_effort;
  assert.match(save().stderr, /record model, judge, effort, judge effort/);
  manifest.claude[0].judge_effort = 'medium';
  codex.effort = 'low';
  assert.match(save().stderr, /result settings do not match/);
  codex.effort = 'medium';
  codex.verbosity = 'low';
  assert.match(save().stderr, /result settings do not match/);
  codex.verbosity = null;
  codex.judgeEffort = 'high';
  manifest.codex[0].judge_effort = 'high';
  assert.match(save().stderr, /same judge model and judge effort/);
  codex.judgeEffort = 'medium';
  manifest.codex[0].judge_effort = 'medium';
  assert.equal(save().status, 0);
  manifest.skills_tree = '0'.repeat(40);
  const mismatch = save();
  assert.equal(mismatch.status, 1);
  assert.match(mismatch.stderr, /skills_tree/);
  manifest.skills_tree = f.git('rev-parse', 'HEAD:plugins/influxdb3-skills/skills');
  manifest.required_cases = ['does-not-exist'];
  assert.match(save().stderr, /unknown required case/);
  manifest.required_cases = ['plugins'];
  codex.results.pop();
  const incomplete = save();
  assert.equal(incomplete.status, 1);
  assert.match(incomplete.stdout, /Incomplete evidence/);
  codex.results.push({ id: 'plugins', run: 3, pass: true });
  claude.cases.at(-1).arms.with = [{ passed: true }, { passed: false }, { passed: false }];
  assert.equal(save().status, 1, 'required plugin failure must block');
  claude.cases.at(-1).arms.with = [{ passed: true }, { passed: true }, { passed: true }];
  codex.results.forEach((r) => { if (r.id === 'adversarial' || r.id === 'plugins') r.pass = false; });
  const advisory = save();
  assert.equal(advisory.status, 0, 'Codex bar and required-case failures are advisory');
  assert.match(advisory.stdout, /Codex \(advisory\): FAIL/);
  codex.results.find((r) => r.id === 'plugins').reason = 'judge failed: no verdict';
  const harnessError = save();
  assert.equal(harnessError.status, 1, 'advisory Codex evidence still needs three runs without harness errors');
  assert.match(harnessError.stdout, /plugins: 3 runs, 1 with harness errors/);
  delete codex.results.find((r) => r.id === 'plugins').reason;
  codex.results.forEach((r) => { r.pass = true; });
  f.write('evals/prompts.jsonl', prompts.map((p) => JSON.stringify({ ...p, prompt: 'Updated' })).join('\n'));
  f.commit();
  manifest.prompts_blob = f.git('rev-parse', 'HEAD:evals/prompts.jsonl');
  for (const agent of ['claude', 'codex']) manifest[agent][0].prompts_blob = manifest.prompts_blob;
  const omitted = save();
  assert.equal(omitted.status, 1);
  assert.match(omitted.stderr, /changed prompt must be required/);
  manifest.required_cases = prompts.map((p) => p.id);
  assert.equal(save().status, 0);
  const released = f.git('rev-parse', 'HEAD');
  manifest.required_cases = ['plugins', 'admin'];
  save();
  const rewritten = f.run('verify', '--base', released);
  assert.equal(rewritten.status, 1);
  assert.match(rewritten.stderr, /immutable/);
});

test('carried evidence keeps only unchanged cases that passed every run, outside adversarial and negative', (t) => {
  const f = fixture(t);
  f.write('plugins/influxdb3-skills/plugin.json', '{"version":"0.7.3"}');
  f.write('docs/review.md', 'Reviewed.\n');
  f.commit();
  const candidate = f.git('rev-parse', 'HEAD');
  const hashes = (ref) => ({ skills_tree: f.git('rev-parse', `${ref}:plugins/influxdb3-skills/skills`), prompts_blob: f.git('rev-parse', `${ref}:evals/prompts.jsonl`) });
  const settings = { runs: 3, model: 'm', judge: 'j', effort: 'medium', judge_effort: 'medium', cli_version: '1.0' };
  const codexSettings = { model: 'm', judgeModel: 'j', effort: 'medium', judgeEffort: 'medium', verbosity: null };
  const full = (agent, results, offset) => JSON.stringify(agent === 'claude'
    ? { cases: Object.entries(results).map(([name, passes]) => ({ name, arms: { with: passes.map((passed, i) => ({ passed,
      startedAt: new Date(1700000000000 + offset + i * 1000).toISOString(), tracePath: `/tmp/${name}/${offset}-${i}/trace.jsonl` })) } })) }
    : { ...codexSettings, results: Object.entries(results).flatMap(([id, passes]) => passes.map((pass, i) => ({ id, run: i + 1, pass }))) });
  const all = [true, true, true];
  const carriedResults = { adversarial: all, negative: all, connect: all, plugins: [true, false, true] };
  f.write('plugins/influxdb3-skills/skills/influxdb/SKILL.md', '---\nmetadata:\n  docs_checked_against: "influxdb3-core 3.12.1, influxdb3-enterprise 3.12.1"\n---\nFixed guidance\n');
  f.commit();
  const save = (freshResults, carriedFrom = candidate) => {
    const manifest = { release: 'v0.7.3', ...hashes('HEAD'), required_cases: ['plugins', 'connect'], review_record: 'docs/review.md' };
    for (const agent of ['claude', 'codex']) {
      const entries = [];
      for (const [file, results, offset, extra] of [['carried', carriedResults, 0, { carried_from: carriedFrom, ...hashes(candidate) }],
        ['fresh', freshResults, 60000, hashes('HEAD')]]) {
        if (!results) continue;
        const slim = slimRuns(agent, full(agent, results, offset));
        f.write(`evals/evidence/v0.7.3/${agent}-${file}.runs.json`, JSON.stringify(slim));
        entries.push({ file: `${agent}-${file}.runs.json`, source_sha256: slim.source_sha256, ...settings,
          ...(agent === 'codex' ? { verbosity: null } : {}), ...extra });
      }
      manifest[agent] = entries;
    }
    f.write('evals/evidence/v0.7.3/manifest.json', JSON.stringify(manifest));
    f.commit();
    return f.run('verify', '--base', f.base);
  };
  const guards = { adversarial: all, negative: all };
  assert.match(save({ ...guards, plugins: all }).stderr, /git tag evidence\/v0\.7\.3-carried [0-9a-f]{40} && git push origin evidence\/v0\.7\.3-carried/);
  f.git('tag', 'evidence/v0.7.3-carried', candidate);
  assert.match(save(guards).stderr, /rerun on the final tree: plugins \(failed a carried run\)/);
  assert.match(save({ negative: all, plugins: all }).stderr, /adversarial \(adversarial\)/);
  const good = save({ ...guards, plugins: all });
  assert.equal(good.status, 0, good.stderr + good.stdout);
  assert.match(save(null).stderr, /needs evidence measured on the final tree/);
  assert.match(save({ ...guards, plugins: all }, f.git('rev-parse', 'HEAD')).stderr, /carried evidence hashes do not match/);
  assert.match(save({ ...guards, plugins: all }, '0'.repeat(40)).stderr, /carried_from must be the full hash/);
  // A squash merge leaves the tagged candidate off the release commit's history.
  const squashed = f.git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit-tree', `${f.git('rev-parse', 'HEAD^{tree}')}`, '-p', `${candidate}^`, '-m', 'Squash merge');
  f.git('reset', '--hard', squashed);
  assert.notEqual(spawnSync('git', ['merge-base', '--is-ancestor', candidate, 'HEAD'], { cwd: f.dir }).status, 0);
  const merged = save({ ...guards, plugins: all });
  assert.equal(merged.status, 0, merged.stderr + merged.stdout);
  f.write('evals/prompts.jsonl', ['adversarial', 'negative', 'connect', 'plugins'].map((category) =>
    JSON.stringify({ id: category, category, prompt: category === 'connect' ? 'Changed' : 'Original' })).join('\n'));
  f.commit();
  const changedPrompt = save({ ...guards, plugins: all });
  assert.match(changedPrompt.stderr, /connect \(changed since the carried evidence\)/);
});

test('a prompt-only change triggers verification and must be individually required', (t) => {
  const f = fixture(t);
  f.write('evals/prompts.jsonl', ['adversarial', 'negative', 'connect', 'plugins'].map((category) =>
    JSON.stringify({ id: category, category, prompt: category === 'plugins' ? 'Changed' : 'Original' })).join('\n'));
  f.commit();
  const plan = f.run('plan', '--base', f.base);
  assert.equal(plan.status, 0, plan.stderr);
  assert.equal(JSON.parse(plan.stdout).run, true);
  assert.equal(f.run('plan', '--base', 'missing-ref').status, 1, 'invalid diff bases fail closed');
});

test('moving a skill reference out of skills still triggers verification', (t) => {
  const f = fixture(t);
  f.write('plugins/influxdb3-skills/skills/influxdb/references/example.md', 'Guidance\n');
  f.commit();
  const base = f.git('rev-parse', 'HEAD');
  mkdirSync(join(f.dir, 'docs'));
  renameSync(join(f.dir, 'plugins/influxdb3-skills/skills/influxdb/references/example.md'), join(f.dir, 'docs/example.md'));
  f.commit();
  assert.equal(JSON.parse(f.run('plan', '--base', base).stdout).run, true);
});

test('an evidence-only PR cannot rewrite any released version', (t) => {
  const f = fixture(t);
  f.write('evals/evidence/v0.7.0/claude.json', '{"original":true}');
  f.commit();
  const base = f.git('rev-parse', 'HEAD');
  f.write('evals/evidence/v0.7.0/claude.json', '{"edited":true}');
  f.commit();
  const r = f.run('plan', '--base', base);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /immutable/);
});

test('released evidence can only be replaced by the exact runs recomputed from it', (t) => {
  const f = fixture(t);
  const full = JSON.stringify({ model: 'm', judgeModel: 'j', results: [1, 2, 3].map((run) => ({ id: 'plugins', run, pass: run > 1 })) });
  f.write('evals/evidence/v0.7.0/codex.json', full);
  f.write('evals/evidence/v0.7.0/manifest.json', JSON.stringify({ release: 'v0.7.0', claude: [], codex: [{ file: 'codex.json', runs: 3 }] }));
  f.commit();
  const base = f.git('rev-parse', 'HEAD');
  const slim = slimRuns('codex', full);
  f.git('rm', '-q', 'evals/evidence/v0.7.0/codex.json');
  f.write('evals/evidence/v0.7.0/codex.runs.json', JSON.stringify(slim));
  f.write('evals/evidence/v0.7.0/manifest.json', JSON.stringify({ release: 'v0.7.0', claude: [],
    codex: [{ file: 'codex.runs.json', runs: 3, source_sha256: slim.source_sha256 }] }));
  f.commit();
  const exact = f.run('plan', '--base', base);
  assert.equal(exact.status, 0, exact.stderr);
  slim.cases.plugins[0].passed = true;
  f.write('evals/evidence/v0.7.0/codex.runs.json', JSON.stringify(slim));
  f.commit();
  assert.match(f.run('plan', '--base', base).stderr, /immutable/, 'edited runs must not replace released evidence');
  slim.cases.plugins[0].passed = false;
  f.write('evals/evidence/v0.7.0/codex.runs.json', JSON.stringify(slim));
  f.write('evals/evidence/v0.7.0/manifest.json', JSON.stringify({ release: 'v0.7.0', claude: [],
    codex: [{ file: 'codex.runs.json', runs: 1, source_sha256: slim.source_sha256 }] }));
  f.commit();
  assert.match(f.run('plan', '--base', base).stderr, /immutable/, 'other manifest edits stay blocked');
});

test('release verification rejects Live-verified changelog lines without a claim ID', (t) => {
  const f = fixture(t);
  f.write('plugins/influxdb3-skills/plugin.json', '{"version":"0.7.3"}');
  f.write('CHANGELOG.md', '## [0.7.3] — Unreleased\n\n### Live-verified behavior corrections\n\n- Cited. claim-20261015-0107\n- Uncited correction.\n');
  f.commit();
  const r = f.run('verify', '--base', f.base);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /must cite a claim ID/);
  assert.match(r.stderr, /Uncited correction/);
  assert.doesNotMatch(r.stderr, /Cited\. claim/);
});

test('changelog claim check reads only the release section\'s Live-verified bullets, including wrapped lines', () => {
  const log = [
    '## [0.7.3] — Unreleased', '', '### Fixed', '- No claim needed here.', '',
    '### Live-verified behavior corrections', '- Wrapped line starts here', '  and cites claim-20261023-0001.', '- Bare.', '',
    '## [0.7.2] — 2026-09-29', '', '### Live-verified', '- Older uncited line.', '',
  ].join('\n');
  assert.deepEqual(uncitedLiveVerified(log, '0.7.3'), ['- Bare.']);
  assert.throws(() => uncitedLiveVerified(log, '0.9.9'), /no section for 0\.9\.9/);
});

test('isolated evidence retains measured settings and rejects a swapped client or forced read', () => {
  const summary = {
    format: 'eval-run-v2', client: 'claude', agent: 'claude', model: 'subject', judgeModel: 'judge',
    effort: 'medium', judgeEffort: 'medium', cliVersion: 'cli', artifact_sha256: 'a'.repeat(64),
    harness_sha256: 'b'.repeat(64), skills_tree: 'c'.repeat(40), prompts_blob: 'd'.repeat(40),
    forcedRead: false, results: [],
  };
  const slim = slimRuns('claude', JSON.stringify(summary));
  for (const key of ['skills_tree', 'prompts_blob', 'artifact_sha256', 'harness_sha256', 'model', 'effort', 'judgeModel', 'judgeEffort']) {
    assert.equal(slim[key], summary[key]);
  }
  assert.equal(slim.cli_version, summary.cliVersion);
  assert.throws(() => slimRuns('codex', JSON.stringify(summary)), /identity/);
  assert.throws(() => slimRuns('claude', JSON.stringify({ ...summary, forcedRead: true })), /discovery/);
  assert.throws(() => slimRuns('claude', JSON.stringify({ ...summary, bare: true })), /discovery/);
});

test('Codex release evidence distinguishes skipped discovery from an unobserved trial', () => {
  const summary = { format: 'eval-run-v2', agent: 'codex', client: 'codex',
    results: [true, false, 'unknown'].map((loaded, index) => ({
      id: 'target', run: index + 1, loaded, status: 'complete', verdict: 'pass',
    })) };
  const evidence = slimRuns('codex', JSON.stringify(summary));
  assert.deepEqual(evidence.cases.target.map((r) => r.loaded), [true, false, null]);
  const prompts = [{ id: 'target', skill_loaded: 'influxdb' }];
  assert.match(codexDiscoveryNote(prompts, new Map(Object.entries(evidence.cases))),
    /1 loaded, 1 skipped, 1 unobserved/);
  assert.equal(codexDiscoveryNote(prompts, new Map([['target', [{ passed: true }]]])), '');
});
