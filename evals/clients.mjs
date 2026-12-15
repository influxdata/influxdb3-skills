// One subject session per trial, driven turn by turn.
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { claudePermissionSettings, PLUGIN, PLUGIN_DIR } from './isolation.mjs';
import { parseClaudeEvents, parseCodexEvents } from './telemetry.mjs';

const TURN_TIMEOUT_MS = 10 * 60 * 1000;
export const USAGE_WINDOW_PATTERN = /out of usage credits|hit your (?:\d+[ -]hour|weekly|daily) limit/i;
export const QUOTA_PATTERN = /rate.?limit|usage limit|quota|overloaded|\b429\b|\b529\b/i;

export class HarnessError extends Error {
  constructor(message, { retryable = false, events = [] } = {}) {
    super(message);
    this.retryable = retryable || QUOTA_PATTERN.test(message);
    this.events = events;
  }
}

const parseLine = (line) => {
  try { return JSON.parse(line); } catch { return null; }
};

export function claudeCommand(trial, { model, effort }) {
  const tools = trial.allowWrite ? 'Read,Glob,Grep,Skill,Write,Edit' : 'Read,Glob,Grep,Skill';
  return ['sandbox-exec', ['-f', trial.sandboxProfile, 'claude', '-p',
    '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
    '--model', model, '--effort', effort,
    ...(trial.artifactDir ? ['--plugin-dir', join(trial.artifactDir, PLUGIN_DIR), '--add-dir', trial.artifactDir] : []),
    '--setting-sources', '', '--strict-mcp-config', '--no-session-persistence',
    '--settings', JSON.stringify(claudePermissionSettings()),
    '--tools', tools, '--allowedTools', tools, '--max-turns', '20']];
}

// One Claude Code process holds the conversation; each turn is one stdin line.
function startClaudeSession(trial, settings) {
  const [command, args] = claudeCommand(trial, settings);
  const child = spawn(command, args, { cwd: trial.work, env: trial.env, stdio: ['pipe', 'pipe', 'pipe'] });
  const events = [];
  let buffered = '';
  let stderr = '';
  let waiting = null;
  const finish = (error) => {
    if (!waiting) return;
    const { resolve, reject, timer } = waiting;
    waiting = null;
    clearTimeout(timer);
    if (error) reject(error); else resolve();
  };
  child.stdout.on('data', (chunk) => {
    buffered += chunk;
    let end;
    while ((end = buffered.indexOf('\n')) >= 0) {
      const event = parseLine(buffered.slice(0, end));
      buffered = buffered.slice(end + 1);
      if (!event) continue;
      events.push(event);
      if (event.type === 'result') {
        finish(event.is_error ? new HarnessError(`claude turn failed: ${event.result ?? event.subtype}`, { events }) : null);
      }
    }
  });
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  child.on('error', (error) => finish(new HarnessError(error.message, { events })));
  child.on('close', (code) => finish(new HarnessError(`claude exited ${code}: ${stderr.slice(-1000)}`, { events })));
  return {
    events,
    send(text) {
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => { child.kill(); finish(new HarnessError('claude turn timed out', { events })); }, TURN_TIMEOUT_MS);
        waiting = { resolve, reject, timer };
        child.stdin.write(`${JSON.stringify({ type: 'user', message: { role: 'user', content: text } })}\n`);
      });
    },
    async close() { child.stdin.end(); child.kill(); },
    parse: () => parseClaudeEvents(events),
  };
}

export function codexCommand({ model, effort, verbosity }, threadId, text) {
  const args = ['exec'];
  if (threadId) args.push('resume');
  args.push('--json', '--skip-git-repo-check', '--model', model, '-c', `model_reasoning_effort="${effort}"`);
  if (verbosity) args.push('-c', `model_verbosity="${verbosity}"`);
  if (threadId) args.push(threadId);
  args.push('-');
  return ['codex', args, text];
}

function startCodexSession(trial, settings) {
  const events = [];
  let threadId = null;
  let running = null;
  return {
    events,
    send(text) {
      const [command, args, stdin] = codexCommand(settings, threadId, text);
      return new Promise((resolve, reject) => {
        const child = spawn(command, args, { cwd: trial.work, env: trial.env, stdio: ['pipe', 'pipe', 'pipe'] });
        let stdout = '';
        let stderr = '';
        running = child;
        const timer = setTimeout(() => child.kill(), TURN_TIMEOUT_MS);
        child.stdout.on('data', (chunk) => { stdout += chunk; });
        child.stderr.on('data', (chunk) => { stderr += chunk; });
        child.on('error', (error) => reject(new HarnessError(error.message, { events })));
        child.on('close', (code) => {
          clearTimeout(timer);
          const turnEvents = stdout.split('\n').map(parseLine).filter(Boolean);
          // The marker lets the parser split turns even when one is interrupted.
          events.push({ type: 'harness.turn' }, ...turnEvents);
          threadId ??= turnEvents.find((event) => event.type === 'thread.started')?.thread_id ?? null;
          const failure = turnEvents.find((event) => event.type === 'turn.failed' || event.type === 'error');
          if (code !== 0 || !turnEvents.some((event) => event.type === 'turn.completed')) {
            reject(new HarnessError(`codex turn failed (exit ${code}): ${failure?.message ?? failure?.error?.message ?? stderr.slice(-1000)}`, { events }));
          } else resolve();
        });
        child.stdin.end(stdin);
      });
    },
    async close() { running?.kill(); },
    parse: () => parseCodexEvents(events, { model: settings.model, skillRoot: join(trial.root, 'codex/plugins'), plugin: PLUGIN }),
  };
}

export function startSession(trial, settings) {
  return trial.client === 'claude' ? startClaudeSession(trial, settings) : startCodexSession(trial, settings);
}
