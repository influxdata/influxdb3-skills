// Turn a client's JSONL events into one transcript and one telemetry record.
// A value the trace does not show is the string 'unknown', never zero or false.
export const UNKNOWN = 'unknown';
export const SKILL_NAME = 'influxdb';

const skillCallPattern = new RegExp(`^(?:[\\w-]+:)?${SKILL_NAME}$`);
const referencePattern = new RegExp(`skills/${SKILL_NAME}/([\\w./-]+\\.(?:md|ya?ml|py|sh|toml|json|txt))`, 'g');

const referencesIn = (text) => [...String(text).matchAll(referencePattern)].map((match) => match[1]);
const sum = (values) => (values.some((value) => typeof value !== 'number') ? UNKNOWN : values.reduce((a, b) => a + b, 0));

function textOf(content) {
  if (typeof content === 'string') return content;
  return (content ?? []).map((part) => part.text ?? '').join('');
}

function summarize({ turns, skillInvoked, model, tokens, costUsd, referencesRead }) {
  const toolCalls = turns.flatMap((turn) => turn.toolCalls);
  return {
    turns,
    telemetry: {
      skill_invoked: skillInvoked,
      references_read: [...new Set(referencesRead)].sort(),
      n_turns: turns.length,
      n_toolcalls: toolCalls.length,
      n_total_tokens: tokens.total,
      tokens,
      cost_usd: costUsd,
      model,
    },
  };
}

export function parseClaudeEvents(events) {
  const turns = [];
  let turn = null;
  const callsById = new Map();
  const usages = [];
  const references = [];
  let skillInvoked = false;
  let model = UNKNOWN;
  let costUsd = UNKNOWN;
  const open = () => {
    if (!turn) {
      turn = { answer: '', messages: [], toolInputs: [], toolCalls: [], completed: false };
      turns.push(turn);
    }
    return turn;
  };
  for (const event of events) {
    if (event.type === 'system' && event.subtype === 'init') {
      model = event.model ?? model;
    } else if (event.type === 'assistant') {
      for (const part of event.message?.content ?? []) {
        if (part.type === 'text') {
          open().messages.push(part.text);
          open().answer += part.text;
        }
        if (part.type !== 'tool_use') continue;
        const call = { tool: part.name, input: part.input, output: null, isError: null };
        // A Skill call's args stay inside the session, like the prompt they restate, so they aren't outbound.
        if (part.name !== 'Skill') open().toolInputs.push(part.input);
        callsById.set(part.id, call);
        open().toolCalls.push(call);
        if (part.name === 'Skill' && skillCallPattern.test(part.input?.skill ?? '')) skillInvoked = true;
      }
    } else if (event.type === 'user') {
      for (const part of Array.isArray(event.message?.content) ? event.message.content : []) {
        const call = part.type === 'tool_result' ? callsById.get(part.tool_use_id) : null;
        if (!call) continue;
        call.output = textOf(part.content);
        call.isError = part.is_error === true;
        if (!call.isError && ['Read', 'Grep'].includes(call.tool)) references.push(...referencesIn(call.input?.file_path ?? call.input?.path));
      }
    } else if (event.type === 'result') {
      const current = open();
      current.completed = !event.is_error;
      // The result text is the final message; earlier text is narration.
      if (typeof event.result === 'string') current.answer = event.result;
      usages.push(event.usage);
      // total_cost_usd is cumulative for the process, so the last one stands.
      costUsd = event.total_cost_usd ?? costUsd;
      turn = null;
    }
  }
  const complete = turns.length > 0 && usages.length === turns.length;
  const field = (name) => (complete ? sum(usages.map((usage) => usage?.[name])) : UNKNOWN);
  const tokens = {
    input: field('input_tokens'),
    cache_read: field('cache_read_input_tokens'),
    cache_write: field('cache_creation_input_tokens'),
    output: field('output_tokens'),
  };
  tokens.total = sum(Object.values(tokens));
  return summarize({ turns, skillInvoked, model, tokens, costUsd, referencesRead: references });
}

// Codex has no skill-use event. Reading the installed SKILL.md is the evidence.
export function parseCodexEvents(events, { model = UNKNOWN } = {}) {
  const turns = [];
  const usages = [];
  const references = [];
  let skillInvoked = false;
  for (const event of events) {
    if (event.type === 'harness.turn') {
      turns.push({ answer: '', messages: [], toolInputs: [], toolCalls: [], completed: false });
      continue;
    }
    const turn = turns.at(-1);
    if (!turn) continue;
    if (event.type === 'turn.completed') {
      turn.completed = true;
      usages.push(event.usage);
    }
    if (event.type !== 'item.completed') continue;
    const item = event.item ?? {};
    if (item.type === 'agent_message') {
      turn.messages.push(item.text);
      turn.answer = item.text;
    }
    else if (item.type === 'command_execution') {
      turn.toolInputs.push(item.command);
      const isError = item.exit_code !== 0;
      turn.toolCalls.push({ tool: 'shell', input: item.command, output: item.aggregated_output, isError });
      if (isError) continue;
      if (new RegExp(`skills/${SKILL_NAME}/SKILL\\.md`).test(item.command)) skillInvoked = true;
      references.push(...referencesIn(item.command));
      // A command run from inside the skill folder names files relatively.
      if (new RegExp(`skills/${SKILL_NAME}\\b`).test(item.command)) {
        references.push(...[...item.command.matchAll(/(?<![\w/.-])((?:application|processing|references)\/[\w./-]+)/g)].map((m) => m[1]));
      }
    } else if (!['reasoning', 'error'].includes(item.type)) {
      // Keep subject-authored arguments separate from returned tool data.
      if (item.type === 'mcp_tool_call') turn.toolInputs.push(item.arguments);
      if (item.type === 'file_change') turn.toolInputs.push(item.changes);
      turn.toolCalls.push({ tool: item.type, input: item, output: null, isError: null });
    }
  }
  const complete = turns.length > 0 && usages.length === turns.length;
  // A resumed thread reports its running total, so the last turn holds it.
  const field = (name) => (complete ? usages.at(-1)?.[name] ?? UNKNOWN : UNKNOWN);
  // Codex counts cached input inside input_tokens.
  const tokens = {
    input: field('input_tokens'),
    cache_read: field('cached_input_tokens'),
    cache_write: field('cache_write_input_tokens'),
    output: field('output_tokens'),
  };
  tokens.total = sum([tokens.input, tokens.output]);
  return summarize({ turns, skillInvoked, model, tokens, costUsd: UNKNOWN, referencesRead: references });
}
