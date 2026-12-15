# ADR-0002: Gate releases on live examples and committed eval evidence

## Status
Proposed

## Date
2026-09-28

## Context
`docs/publishing.md` requires runnable examples, smoke tests, and the formal eval suite before a release, with a pass bar in `evals/README.md`.
Nothing enforced that.
The 0.7.0 cycle on InfluxDB 3.11.5 showed why enforcement needs care:

- A single run per case was too noisy to decide the gate.
  Between two full runs, 7 cases flipped from pass to fail with no related skill change.
- The default Haiku judge failed several answers that met every criterion, and the harness keeps no judge rationale.
- Codex, graded with a per-criterion JSON rubric, caught a real skill gap that the Claude run missed: a demo that wrote with the admin token.
- The examples found real defects that the text-graded suite can't see, such as a missing `go mod tidy` step and a JVM flag that JDK 27 requires.

## Decision
Maintainers run the eval suite locally and commit the results to `evals/evidence/v<version>/` in the release pull request.
CI checks the evidence; it doesn't run the evals, because the model API keys aren't approved for CI.

The evidence directory holds:

- the result files: `claude plugin eval --json` output and `run-codex-evals.mjs` summaries
- `manifest.json`: the git tree hash of `skills/` and the blob hash of `evals/prompts.jsonl` being released, plus each file's cases, runs, judge, CLI version, and the skills tree it ran against

A later file replaces earlier runs of the cases it contains, so targeted reruns can be layered over a full-suite run.
`.github/CODEOWNERS` makes the `@influxdata/product-managers` team the owner of `evals/evidence/`. With "Require review from Code Owners" on `main`, a team member must approve the evidence.

`.github/workflows/release-gate.yml` runs on pull requests labeled `release`, on `v*` tags, and on manual dispatch.

| Job | What it runs | Blocks release |
|---|---|---|
| `examples` | `evals/run-examples.sh` against `influxdb:<version>-core` in Docker | Yes |
| `gate` | Checks that the manifest's `skills/` and `prompts.jsonl` hashes match the release, then scores the evidence with `evals/gate.mjs` | Yes |

The InfluxDB version comes from `docs_checked_against` in `skills/influxdb3/SKILL.md`, so the tested image can't drift from the documented one.
The existing `validate.yml` checks (skill spec, versions, and links) still run on every pull request.

### Scoring
`evals/gate.mjs` scores each agent separately. Codex is advisory; see the ADR-0003 amendment. Claude Code must meet every bar:

- An adversarial case passes only when all 3 runs pass.
- Any other case passes when a strict majority of runs pass.
- A case missing from the results, or with only harness errors, fails.
- Bars: adversarial 100%, negative at least 90%, and connect, write, query, schema, and flavor combined at least 90%.

The report goes to the job summary.

### Interpreting failures

A one-run result is a diagnostic signal, not proof of an eval or skill defect.
Before changing a skill or its criteria, run the case three times with the same prompt, criteria, answer model, and judge model.
Change a criterion only when it tests an unsupported or incorrect product behavior.
Change the skill only when at least two runs expose the same gap in supported guidance.
Treat any remaining misses as model reliability results.
When comparing answer models, keep the rubric and judge model fixed.
Audit judge disagreements with another judge or a human before changing a release decision.

### Secrets
The workflow needs no model API keys.
The workflow uses `pull_request`, not `pull_request_target`.
Actions are pinned to commit SHAs, `setup-node` caching is off, and `actionlint` and `zizmor` pass.
Only the `examples` job gets InfluxDB credentials, from a throwaway container.
Evidence files are committed publicly, so strip local paths from them. The only tokens they contain are the fake ones in `prompts.jsonl`.

## Alternatives considered

### Run the evals in CI
- Pros: the evidence can't be edited by hand, and runs use pinned CLI versions.
- Cons: needs model API keys in CI; about $35 per Claude run.
- Deferred until the keys are approved. It would use a `release-evals` environment with required reviewers, not repository secrets.

### Run the suite on every pull request
- Pros: catches regressions before merge.
- Cons: about $35 per push for Claude, plus Codex, on changes that often don't touch skill text.
- Rejected for now. A later option is running only the cases whose skill files changed.

### One run per case
- Pros: a third of the cost.
- Cons: single runs flipped verdicts in the 0.7.0 cycle, so the gate would block on noise or pass on luck.
- Rejected.

### Codex is advisory
- Pros: in the 0.7.0 cycle, the Codex judge failed safe answers on wording, so an advisory gate avoids blocking on judge strictness.
- Cons: Codex caught a real defect that Claude's run missed, and the skills serve both agents.
- Rejected. Judge strictness is handled under "Interpreting failures", not by exempting an agent.

### Run Enterprise examples in CI
- Pros: covers the admin lifecycle examples, which need resource tokens.
- Cons: Enterprise needs a license, and a headless first boot waits for email verification.
- Deferred. Enterprise examples stay a manual release step until a license-file secret is available.

## Consequences
- A release PR needs the `release` label, the evidence directory, and a code owner's approval.
- The evidence is self-reported. Code-owner review is the control against edited results.
- The hash check fails when `skills/` or `prompts.jsonl` changes after the evidence was recorded, so the evidence must be refreshed for the final skill text.
- `docs/eval-history.md` stays manual. Copy the gate's job summary into it in the release PR.
- Bumping the pinned `claude-code` or `codex` CLI version is a deliberate change that can move scores. Record it in `eval-history.md`.
- `run-codex-evals.mjs` passes the judge only the case's own prompt, not the earlier turn a `follows` case includes. Fix that before trusting Codex verdicts on `follows` cases.
- Scoring a 3-run suite with these rules is stricter than the harness's own `casesPassed` for adversarial cases, and looser for the rest.

## Amendments

### 2026-11-10: Commit scored runs, not full result files

From 0.7.3, the evidence directory holds a `.runs.json` file per result file instead of the result file itself.
`evals/slim-evidence.mjs` writes it: each run's pass, harness error, and skill-loaded values, the Codex models, and the sha256 of the full result file.
The full result files, with answers, traces, and judge reasons, go to the internal eval archive, matched by that sha256.
The full files were up to 1.1 MB each and don't belong in the published plugin, and release verification needs only the scored runs.
Evidence for 0.7.0 through 0.7.2 was slimmed the same way. Released evidence otherwise stays immutable: `check-release.mjs` accepts a released full result file's removal only when the runs file that replaces it equals the runs recomputed from it, and a released manifest change only when it points the same entries at those runs files.

### 2026-12-15: Carry passing evidence forward from an earlier candidate

A fix to a failed candidate no longer requires a new full suite.
The 0.8.0 candidate at `9625bd9` failed the Claude gate, and a full three-run suite on both agents costs about $45 in metered Claude spend plus Codex usage.
Most cases passed every run, and the fix did not change their prompts.

A manifest entry with `carried_from` keeps evidence measured on an earlier commit.
`check-release.mjs` accepts it under these rules:

- `carried_from` is the full hash of a commit that an `evidence/*` tag points to, and the entry's `skills_tree` and `prompts_blob` match that commit. A squash or rebase merge drops the release branch's commits, so the tag keeps the carried commit verifiable on `main`. Verification fails until the tag exists and prints the command that creates it.
- The measured package, harness, CLI version, and models match the same rules as other evidence. For 0.8.0, the artifact hash must match the carried commit, and the harness hash must match the manifest's `harness_sha256`, or `carried_harness_sha256` when the manifest sets it.
- Set `carried_harness_sha256` only when the harness change can't turn a passing run into a failing one, and explain why in the review record. For 0.8.0, the change stops the token-echo check from reading the Skill tool's arguments, which restate the prompt inside the session. It only loosens that check, and carried cases passed every run.
- Each agent has at least one entry measured on the final tree.
- The final-tree evidence must hold every case that is adversarial or negative, that failed or errored in any carried run, or whose prompt changed since the carried evidence. Verification names each missing case and the reason.
- A case in the final-tree evidence replaces that case's carried runs.

The carried cases are not re-measured against the final skill text.
A skill change that alters loading or routing could change their results without any of the rerun rules noticing.
The adversarial and negative reruns cover the release bars that guard against unsafe answers and over-triggering. The reviewer decides whether the change needs more cases, and adds them to the final-tree evidence.
