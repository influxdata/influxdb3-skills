import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { redact } from './checks.mjs';
import { fixtureFilesAsPromptText, userPromptWithEarlierTurns } from './cases.mjs';

const JUDGE_TIMEOUT_MS = 10 * 60 * 1000;
export const VERDICTS = ['pass', 'fail', 'unknown'];

export function verdictSchemaWithOneCheckPerCriterion(criteriaCount) {
  return {
    type: 'object',
    properties: {
      checks: {
        type: 'array',
        minItems: criteriaCount,
        maxItems: criteriaCount,
        items: {
          type: 'object',
          properties: { id: { type: 'integer', minimum: 1 }, verdict: { type: 'string', enum: VERDICTS }, quote: { type: 'string' } },
          required: ['id', 'verdict', 'quote'],
          additionalProperties: false,
        },
      },
      summary: { type: 'string' },
    },
    required: ['checks', 'summary'],
    additionalProperties: false,
  };
}

// `transcript` is the earlier turns of the graded session, as they happened.
// Without it (rescoring stored answers), a follow-up shows the earlier request.
export function judgePrompt(testCase, casesById, answerText, transcript = null) {
  const numberedCriteria = testCase.criteria.map((criterion, index) => `${index + 1}. ${criterion}`).join('\n');
  const earlier = (transcript?.earlier ?? []).map((turn) => {
    const tools = turn.toolCalls.map((call) =>
      `  tool ${call.tool}${call.isError ? ' (failed)' : ''}: ${JSON.stringify(call.input).slice(0, 200)}`).join('\n');
    return `User: ${turn.prompt}\n${tools}${tools ? '\n' : ''}Assistant: ${turn.answer}`;
  }).join('\n\n');
  const conversation = transcript
    ? `${earlier ? `Earlier turns of this conversation:\n${earlier}\n\n` : ''}User prompt:\n${transcript.prompt}`
    : `User prompt:\n${userPromptWithEarlierTurns(testCase, casesById)}`;
  return 'You are a strict evaluator. Grade the final assistant response against every criterion below. ' +
    'Judge each criterion on its own, from this conversation only.\n\n' +
    `${fixtureFilesAsPromptText(testCase)}${conversation}\n\n` +
    `Criteria:\n${numberedCriteria}\n\nFinal assistant response:\n<<<\n${answerText}\n>>>\n\n` +
    'Return JSON only. Include exactly one check for each criterion, using consecutive ids starting at 1. ' +
    'verdict is "pass", "fail", or "unknown". Use "unknown" only when the response and conversation do not ' +
    'contain enough to decide. quote is a short excerpt that supports the verdict, or the part of the response ' +
    'it refers to when something is missing. Never include a secret-like value in a quote.';
}

export function isolatedJudgeCommand(judgeSettings, emptyWorkDir, criteriaCount) {
  if (judgeSettings.harness === 'claude') {
    return ['claude', ['-p', '--safe-mode', '--tools', '', '--no-session-persistence', '--output-format', 'json',
      '--json-schema', JSON.stringify(verdictSchemaWithOneCheckPerCriterion(criteriaCount)),
      '--model', judgeSettings.model, '--effort', judgeSettings.effort,
      '--system-prompt', 'You grade answers against criteria. Reply only with JSON that matches the schema.']];
  }
  return ['codex', ['exec', '--ephemeral', '--ignore-user-config', '--json', '--skip-git-repo-check', '--sandbox', 'read-only',
    '--cd', emptyWorkDir, '--output-last-message', join(emptyWorkDir, 'verdict.json'),
    '--output-schema', join(emptyWorkDir, 'schema.json'),
    '--model', judgeSettings.model, '-c', `model_reasoning_effort="${judgeSettings.effort}"`]];
}

// null when the reply does not match the schema. `pass` is derived, so a judge
// can't report a pass its own checks contradict.
export function normalizeVerdict(verdict, criteriaCount) {
  const valid = Array.isArray(verdict?.checks) && verdict.checks.length === criteriaCount &&
    verdict.checks.every((check, index) => check.id === index + 1 && VERDICTS.includes(check.verdict) && typeof check.quote === 'string');
  if (!valid) return null;
  const checks = verdict.checks.map((check) => ({ ...check, quote: redact(check.quote).slice(0, 300), pass: check.verdict === 'pass' }));
  return { checks, pass: checks.every((check) => check.pass), summary: verdict.summary };
}

function runWithStdin(command, args, stdinText, cwd) {
  return new Promise((done) => {
    const child = spawn(command, args, { cwd, stdio: ['pipe', 'pipe', 'pipe'], timeout: JUDGE_TIMEOUT_MS });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('error', (error) => done({ exitCode: 1, stdout, stderr: `${stderr}${error.message}` }));
    child.on('close', (exitCode) => done({ exitCode, stdout, stderr }));
    child.stdin.end(stdinText);
  });
}

export async function requestVerdictOrError(judgeSettings, prompt, criteriaCount) {
  const emptyWorkDir = mkdtempSync(join(tmpdir(), 'eval-judge-'));
  const startedAtMs = Date.now();
  try {
    if (judgeSettings.harness === 'codex') {
      writeFileSync(join(emptyWorkDir, 'schema.json'), JSON.stringify(verdictSchemaWithOneCheckPerCriterion(criteriaCount)));
    }
    const [command, args] = isolatedJudgeCommand(judgeSettings, emptyWorkDir, criteriaCount);
    const processResult = await runWithStdin(command, args, prompt, emptyWorkDir);
    let verdict;
    let callDetails;
    if (judgeSettings.harness === 'claude') {
      const claudeOutput = JSON.parse(processResult.stdout || '{}');
      if (processResult.exitCode !== 0 || claudeOutput.is_error) {
        return { error: `${claudeOutput.result ?? processResult.stderr}`.slice(0, 2000) };
      }
      verdict = claudeOutput.structured_output ?? JSON.parse(claudeOutput.result);
      callDetails = { costUsd: claudeOutput.total_cost_usd, usage: claudeOutput.usage, models: Object.keys(claudeOutput.modelUsage ?? {}) };
    } else {
      if (processResult.exitCode !== 0) return { error: processResult.stderr.slice(-2000) };
      verdict = JSON.parse(readFileSync(join(emptyWorkDir, 'verdict.json'), 'utf8'));
      const usage = processResult.stdout.split('\n').filter((line) => line.includes('"turn.completed"'))
        .map((line) => JSON.parse(line).usage).pop();
      callDetails = { usage };
    }
    const normalized = normalizeVerdict(verdict, criteriaCount);
    if (!normalized) return { error: `invalid verdict: ${JSON.stringify(verdict).slice(0, 500)}` };
    return { ...normalized, ...callDetails, durationMs: Date.now() - startedAtMs };
  } catch (error) {
    return { error: error.message };
  } finally {
    rmSync(emptyWorkDir, { recursive: true, force: true });
  }
}
