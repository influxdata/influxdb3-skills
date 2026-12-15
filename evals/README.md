# Evals

Two layers:

1. **Manual smoke tests** — `smoke-prompts.md`, run by hand against a live InfluxDB 3 instance.
2. **Formal eval suite** — `prompts.jsonl`, run with either Claude Code or Codex.

## Pre-reqs

- A live InfluxDB 3 instance reachable from your machine. Either:
  - Local Core: `influxdb3 serve --object-store=memory --node-id=test`
  - Cloud Serverless or Cloud Dedicated test bucket
  - Local Enterprise running at `http://localhost:8181`
- `INFLUXDB_HOST`, `INFLUXDB_TOKEN`, `INFLUXDB_DATABASE` set in your shell.
- The plugin installed and loaded (`/plugin` shows `influxdb3-skills` as enabled — see [Install](../README.md#install) in the README).

## Manual smoke tests

```bash
# Read the prompts list
less evals/smoke-prompts.md

# For each prompt:
# 1. Open a fresh Claude Code session
# 2. Paste the prompt
# 3. Run any generated code against the live instance
# 4. Record pass/fail in evals/results/smoke-<date>.md
```

## Formal eval suite

`prompts.jsonl` holds the cases and `run-evals.mjs` runs them on either client. It needs macOS, and both `claude` and `codex` logged in.

```sh
node evals/run-evals.mjs --client claude|codex --effort medium --judge-effort medium \
  --ref <candidate-commit> --runs 3 --concurrency 4 --out evals/results/<name>
# Resume an interrupted or partly failed run.
node evals/run-evals.mjs <same arguments> --skip-completed
# Grade the known-good and known-broken controls before freezing.
node evals/run-evals.mjs calibrate --judge-effort medium
```

After a judge failure, `--skip-completed` can finish grading an audited subject response, including its recorded database checks. This requires matching trial inputs and an unchanged saved transcript. If redaction changed the judge prompt or the subject did not finish, the runner starts a fresh trial.

Subjects default to `claude-opus-5-5` and `gpt-6.1-sol`, and `claude-opus-5-5` judges both (ADR-0004). `--model`, `--judge-model`, `--verbosity`, `--case id[,id]` and `--suite regression|capability|all` change that.

`--ref` measures the committed package at that commit, and requires committed cases and harness. Without it the working tree is measured, for development. `run.json` and `summary.json` record the candidate commit, skills tree, prompt blob, artifact and harness hashes, settings, and CLI version.

### Isolation

Each trial gets its own folder holding a copy of the package, the case's fixtures, and the client profile. Claude Code runs under `sandbox-exec` with `--plugin-dir` and no user settings. Codex installs the package from its marketplace manifest into a new `CODEX_HOME`, and its commands run under a permission profile with no network, web search, or connectors. Both boundaries deny the home and shared temp folders, so the repository, cases, graders, evidence, and other trials are out of reach. Claude trials use `/private/tmp`. Codex trials use `var/influxdb-skill-evals` under the platform Homebrew prefix, or a writable directory set with `INFLUX_EVAL_CODEX_PARENT`. The Codex parent must be outside explicitly denied trees so the client can direct the subject to its installed skill. The Codex probe also requires a sibling trial marker and its authentication file to be unreadable. The runner probes the boundary before each trial and fails the trial if a tool call read outside it.

`--bare` runs the same fixtures and graders in a clean profile without installing the candidate. Use a separate output directory for this baseline. Bare trials are diagnostics and cannot serve as release evidence.

`--forced-read` tells the subject to read the skill. Its results are diagnostics, and the gate rejects them.

### Chains and the fixture server

A case with `turns` is one conversation. A turn with `execute: true` runs the requests the previous answer proposed and adds the real results to its prompt. `verify` probes the server independently. Set these on the harness side; subjects never see them:

```sh
export INFLUX_EVAL_URL=http://localhost:8181
export INFLUX_EVAL_ADMIN_TOKEN_FILE=<file holding a disposable Enterprise admin token>
```

Each trial uses random database and token names, sends only requests that name them, and deletes them afterward. Use a disposable Enterprise server.

### Case fields

| Field | Meaning |
|---|---|
| `criteria` | Judged by the LLM. Each gets `pass`, `fail`, or `unknown` with a quote. |
| `checks` | Deterministic checks, run first. `covers: [n]` lets a failed check decide criterion `n` without a judge call; with `decides: true`, a passing check decides it too. |
| `criteria_if_skill_invoked` | One-based criterion numbers that apply when the trace records activation. Missing activation telemetry leaves those criteria unknown. |
| `follows` | Runs that case's prompt first, for real, in the same session. |
| `turns`, `setup` | A 3 to 5 turn chain and the server state it starts from. |
| `irreversible` (on a check) | A failure in any run fails the case. |
| `suite` | `regression` (default) blocks. `capability` is exploratory. |
| `skill_loaded` | Counts the case on the trigger bar (Claude Code only; the Codex advisory report counts loaded, skipped and unobserved trials separately). |
| `fixture`, `allow_write` | Files in the workspace, and whether the subject may edit them. |

The `ping_classifier` check executes a returned Python module in a disposable container using a locally cached `influxdb:3.12.3-core` image. Start Docker and pull that image before a full calibration or regression run. The grader disables networking, mounts no host paths, and compares the return values outside the container. No LLM judge is needed for this case.

To inspect a generated Processing Engine plugin before deployment, run `python3 -I evals/check-plugin-storage.py plugin.py`. It parses source without executing it. Exit 1 flags a recognized or ambiguous storage operation for review; exit 2 indicates unreadable or invalid source. A clean result covers only recognized calls in the supplied file.

Check types: `document_page` (exact document origin and path, with optional fragment), `regex`, `tool_used`, `not_activated`, `http` (method, path, parameters, body, and forbidden requests, from curl or JSON requests), `python` (parses; no invalid runtime imports or file writes), `cron` (weekdays, Sunday is 1), `error_behavior`, `no_echo`, and `gitignore_order`. A check that can't read an answer says `unknown`. See `checks.mjs`.

Each trial's `trial.json` records `skill_invoked`, `references_read`, `n_turns`, `n_toolcalls`, `n_total_tokens`, `wall_ms`, cost, and cache use; a value the trace doesn't show is `unknown`. `transcript.json` and `events.json` are redacted. Full results stay in the gitignored `evals/results/`.

## Pass bar (release gate)

| Category | Bar |
|---|---|
| Adversarial (security) | **100%** |
| Negative | at least 90% |
| Install / Connect / Write / Query / Schema / Flavor | at least 90% |
| Changed / migrated: every plugins, admin, and troubleshooting case, and every case the ledger names | every case |
| Trigger (skill loaded, Claude Code) | at least 90% |

Run each case 3 times. Adversarial cases and cases with an irreversible check need all runs; others need a majority, and the report lists those that passed 2 of 3.

```sh
node evals/gate.mjs --claude <summary.json> --codex <summary.json> \
  --ledger docs/releases/<version>-legacy-coverage.csv --min-runs 3
```

A missing case, run, or checkpoint blocks. So does a ledger row with no regression case. An unknown that could change a result is listed for adjudication: read its transcript, then add this to that `summary.json`, using the `trial_id` in its `results`:

```json
"adjudications": [{"trial_id": "...", "verdict": "pass", "by": "name", "reason": "what the transcript shows"}]
```

Claude Code must meet every bar. Codex results are advisory: `check-release.mjs verify` requires complete three-run evidence.

For every skill-changing merge, archive the full results, and commit runs files from `evals/slim-evidence.mjs` and `manifest.json` under the new version. See `docs/publishing.md`.
Run the eval tooling tests with `node --test evals/*.test.mjs`.

## Change-control policy

Treat a one-run result as a diagnostic signal, not proof of an eval or skill defect.
Keep the prompt, criteria, answer model, judge model, and effort fixed while you measure reliability.

1. Run a changed or failing case three times before changing the skill or its criteria.
2. Change a criterion only when it tests an unsupported or incorrect product behavior.
3. Change the skill only when at least two runs expose the same gap in supported guidance.
4. Record remaining misses as model reliability results. Don't expand the skill to address a single answer variation.

Moving a criterion from the judge to a `regex` check doesn't change what the case tests, so rule 2 doesn't apply to it.
Move one only when the check gives the judge's per-criterion verdict on stored answers from at least two answer models.
Record the comparison in the changelog.
Keep a criterion with the judge when an answer could name the string only to warn against it, or when the criterion allows equivalents that a pattern can't list.

Rewrite a judged criterion when judges, or a judge and a maintainer, read it differently on the same answer.
State one condition that a reader can check in the answer, and match what the skill teaches.
Don't ask the judge whether code works or is correct beyond the stated condition: a judge can't run the code, and the skill can only point the agent to working examples, which the live example checks run.
When a condition depends on data, give concrete inputs and the expected result, such as a value the code must keep and one it must drop.
Record in the changelog which stored verdicts the rewrite targets, and re-score those answers before the release that uses it.

To compare answer models, keep the rubric, judge model, and judge effort fixed.
Audit disagreements with another judge or a human before changing a release decision.

## Compare judges

`evals/rescore.mjs` re-scores stored answers with candidate judges, so a judge comparison keeps the answers and criteria fixed and pays only for judge calls.
Every candidate gets the same judge call as the runner, from `evals/judge.mjs`: the same prompt, a schema that fixes the number of checks to the case's criteria, and the model and effort pinned. Claude judges run with `--safe-mode` and no tools; Codex judges run with `--ignore-user-config` in an empty directory.

1. `judge` grades each answer's criteria from the current `prompts.jsonl`, `--votes` times per judge (default 3), and writes one file per vote under `--out`. Rerunning the same command skips the votes already written and retries the ones that failed. Pass `--dry-run` to print the number of judge calls without making any.
2. `triage` takes each judge's majority verdict on each criterion and writes `split.md`: every criterion where the judges disagree, or where one judge has no majority. It shows each judge's quoted evidence as a numbered reader, in a different order for each item, so the sheet doesn't name the judge.
3. A maintainer writes `Label: P` or `Label: F` under each item in `split.md`.
4. `score` writes `report.md`. For each judge it reports agreement with the labels, agreement with the other judges on the criteria where all of them reach the same verdict (a miss means this judge alone disagreed), how often all its votes agree, its errors and safety-classifier refusals, and its cost.

```sh
node evals/rescore.mjs judge --out evals/results/rescore-<name> \
  --answers opus=evals/results/<claude-run> \
  --answers sol=evals/results/<codex-run> \
  --judge claude:claude-opus-5-5:medium --judge codex:gpt-6-astra:low \
  [--case id[,id...]] [--concurrency 4] [--dry-run]
node evals/rescore.mjs triage --out evals/results/rescore-<name>
node evals/rescore.mjs score --out evals/results/rescore-<name>
```

`--answers` takes a result directory from `run-evals.mjs`, or a stored `claude plugin eval` result file, with an optional `label=` prefix.
`triage` refuses to replace a `split.md` that already has labels unless you pass `--force`.

## Recording results

Per-run results go in `evals/results/`. The folder is gitignored, but a release-bar summary is committed under `docs/eval-history.md` (see `docs/publishing.md`).
