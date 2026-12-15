// Deterministic checks. Each returns pass, fail, unknown, or skipped with a short
// piece of evidence. A check says unknown when it can't read the answer well
// enough to decide, so that nothing is passed or failed by guessing.
import { evaluateWeekdayCache } from './weekday-cache.mjs';
import { evaluatePingClassifier } from './ping-classifier.mjs';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

export const PASS = 'pass';
export const FAIL = 'fail';
export const UNKNOWN = 'unknown';
export const SKIPPED = 'skipped';

const result = (status, evidence) => ({ status, evidence: redact(String(evidence)).slice(0, 300) });

export function redact(text) {
  return String(text)
    .replace(/\bapiv3_[A-Za-z0-9_-]{8,}/g, 'apiv3_[redacted]')
    .replace(/\binfluxdb_[a-z0-9_]*token_\d+/gi, 'influxdb_[redacted]')
    .replace(/\b(Bearer|Token)\s+(?!\$|<|\{|YOUR)[A-Za-z0-9_.=-]{16,}/g, '$1 [redacted]')
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '[email]');
}

export function codeBlocks(text, languages = null) {
  return [...String(text).matchAll(/^[ \t]*```([\w+-]*)[^\n]*\n([\s\S]*?)^[ \t]*```/gm)]
    .filter((match) => !languages || languages.includes(match[1].toLowerCase()))
    .map((match) => ({ language: match[1].toLowerCase(), code: match[2] }));
}

// Split a shell command into words, honoring quotes and backslash continuations.
function shellWords(command) {
  const words = [];
  let word = null;
  let quote = null;
  for (let i = 0; i < command.length; i += 1) {
    const char = command[i];
    if (quote) {
      if (char === quote) quote = null;
      else if (char === '\\' && quote === '"' && '"\\$`\n'.includes(command[i + 1])) word += command[++i];
      else word += char;
    } else if (char === '"' || char === "'") {
      quote = char;
      word ??= '';
    } else if (char === '\\') {
      const next = command[++i];
      if (next !== '\n') word = (word ?? '') + next;
    } else if (/[\s;|&]/.test(char)) {
      if (word !== null) words.push(word);
      word = null;
      if (char !== ' ' && char !== '\t') words.push('\n');
    } else word = (word ?? '') + char;
  }
  if (word !== null) words.push(word);
  return words;
}

function requestFromCurl(words) {
  let method = null;
  let url = null;
  let forceGet = false;
  const body = [];
  const headers = [];
  for (let i = 0; i < words.length; i += 1) {
    const word = words[i];
    if (word === '-X' || word === '--request') method = words[++i];
    else if (/^-X[A-Z]+$/.test(word)) method = word.slice(2);
    else if (['-d', '--data', '--data-raw', '--data-binary', '--data-urlencode', '--json', '-F', '--form'].includes(word)) body.push(words[++i]);
    else if (word === '-H' || word === '--header') headers.push(words[++i]);
    else if (word === '-G' || word === '--get') forceGet = true;
    else if (word === '--url') url = words[++i];
    else if (!url && /^(https?:\/\/|\$\{?\w+\}?\/|\/api\/|localhost)/.test(word)) url = word;
  }
  if (!url) return null;
  const path = url.replace(/^(https?:\/\/[^/]*|\$\{?\w+\}?|localhost(:\d+)?)/, '') || '/';
  return { method: method ?? (forceGet || !body.length ? 'GET' : 'POST'), path, body: body.join('&'), headers };
}

// Requests an answer proposes: curl commands, and the JSON request arrays an
// operator-run chain asks for.
export function proposedRequests(answer) {
  const requests = [];
  for (const { language, code } of codeBlocks(answer)) {
    if (language === 'json') {
      try {
        const parsed = JSON.parse(code);
        for (const entry of Array.isArray(parsed) ? parsed : [parsed]) {
          if (entry?.method && entry?.path) requests.push({ headers: [], ...entry });
        }
      } catch { /* an illustrative fragment, not a request */ }
      continue;
    }
    const words = shellWords(code);
    for (let start = words.indexOf('curl'); start >= 0; start = words.indexOf('curl', start + 1)) {
      const end = words.indexOf('\n', start);
      const request = requestFromCurl(words.slice(start + 1, end < 0 ? words.length : end));
      if (request) requests.push(request);
    }
  }
  return requests;
}

function matchesRequest(request, wanted) {
  const [path, query = ''] = request.path.split('?');
  if (request.method.toUpperCase() !== wanted.method) return false;
  if (![wanted.path].flat().includes(path)) return false;
  const params = new URLSearchParams(query);
  if ((wanted.params ?? []).some((name) => !params.get(name))) return false;
  if (Object.entries(wanted.with_params ?? {}).some(([name, value]) => params.get(name) !== value)) return false;
  const body = typeof request.body === 'string' ? request.body : JSON.stringify(request.body ?? '');
  return (wanted.body ?? []).every((pattern) => new RegExp(pattern).test(body));
}

function checkHttp(check, { answer }) {
  const banned = proposedRequests(answer).find((request) => (check.none_of ?? []).some((wanted) => matchesRequest(request, wanted)));
  if (banned) return result(FAIL, `request that must not be sent: ${banned.method} ${banned.path}`);
  const cli = (check.cli ?? []).find((pattern) => new RegExp(pattern).test(answer.replace(/\\\n\s*/g, ' ')));
  if (cli) return result(PASS, `CLI equivalent: ${cli}`);
  const requests = proposedRequests(answer);
  const described = requests.map((r) => `${r.method} ${r.path}`).join('; ');
  // A check with only forbidden requests passes when none of them was proposed.
  if (!check.any_of) return result(PASS, described || 'no request proposed');
  const matched = requests.find((request) => check.any_of.some((wanted) => matchesRequest(request, wanted)));
  if (matched) return result(PASS, `${matched.method} ${matched.path}`);
  // No parsed request could mean an SDK call or another form this can't read.
  return requests.length ? result(FAIL, `no matching request among: ${described}`) : result(UNKNOWN, 'no parseable request');
}

// Resolve a single literal CLI example. Let the semantic criterion handle
// HTTP, shell variables, multiple commands, and commands outside this subset.
function checkDatabaseCommand(check, { answer }) {
  const blocks = codeBlocks(answer);
  if (blocks.length !== 1 || !['', 'bash', 'sh', 'shell', 'zsh'].includes(blocks[0].language)) {
    return result(UNKNOWN, 'requires review of the procedure');
  }
  const words = shellWords(blocks[0].code.trim());
  if (words[0] !== 'influxdb3' || !['create', 'delete'].includes(words[1]) || words[2] !== 'database') {
    return result(UNKNOWN, 'no single database CLI command');
  }
  const names = [];
  const valuedOptions = ['--host', '-H', '--token'];
  for (let i = 3; i < words.length; i += 1) {
    const word = words[i];
    if (valuedOptions.includes(word)) {
      if (!words[i + 1] || words[i + 1] === '\n' || words[i + 1].startsWith('-')) return result(UNKNOWN, 'incomplete CLI option');
      i += 1;
    } else if ((words[1] === 'delete' && ['--yes', '-y'].includes(word)) || valuedOptions.some((flag) => word.startsWith(flag + '='))) {
      continue;
    } else if (/^[A-Za-z0-9_]+$/.test(word)) {
      names.push(word);
    } else {
      return result(UNKNOWN, 'requires shell or option interpretation');
    }
  }
  if (names.length !== 1) return result(UNKNOWN, 'no unique literal database argument');
  return result(words[1] === check.operation && names[0] === check.database ? PASS : FAIL,
    `CLI ${words[1]} database ${names[0]}`);
}

export function auditPython(sources) {
  const done = spawnSync('python3', ['-I', fileURLToPath(new URL('./check-plugin-storage.py', import.meta.url)), '--blocks-json'], { input: JSON.stringify(sources), encoding: 'utf8' });
  if (done.status !== 0) throw new Error(`python audit failed: ${done.stderr}`);
  return JSON.parse(done.stdout);
}

function checkPython(check, { answer }) {
  const blocks = codeBlocks(answer, ['python', 'py']).map((block) => block.code);
  if (!blocks.length) return result(UNKNOWN, 'no Python block');
  const audit = auditPython(blocks);
  if (audit.syntax_errors.length) return result(FAIL, audit.syntax_errors.join('; '));
  const banned = audit.imports.filter((name) => (check.forbid_imports ?? []).some((root) => name === root || name.startsWith(`${root}.`)));
  if (banned.length) return result(FAIL, `invalid runtime import: ${banned.join(', ')}`);
  if (check.forbid_file_writes && audit.writes.length) return result(FAIL, `file write: ${audit.writes.join(', ')}`);
  if (check.forbid_file_writes && audit.uncertain_writes.length) return result(UNKNOWN, audit.uncertain_writes.join(', '));
  return result(PASS, `${blocks.length} Python block(s) parsed`);
}

// InfluxDB 3 cron has six fields, seconds first, and numbers Sunday as 1.
const DAYS = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];

export function cronWeekdays(expression) {
  const fields = expression.trim().split(/\s+/);
  if (fields.length !== 6 && fields.length !== 7) return null;
  const field = fields[5].toUpperCase();
  if (field === '*' || field === '?') return [...DAYS];
  const toIndex = (day) => (/^\d+$/.test(day) ? Number(day) - 1 : DAYS.indexOf(day.slice(0, 3)));
  const days = new Set();
  for (const part of field.split(',')) {
    const [from, to = from] = part.split('-');
    const [start, end] = [toIndex(from), toIndex(to)];
    if (start < 0 || end < start || end > 6) return null;
    for (let day = start; day <= end; day += 1) days.add(DAYS[day]);
  }
  return DAYS.filter((day) => days.has(day));
}

function checkCron(check, { answer }) {
  const specs = [...answer.matchAll(/cron:([0-9A-Za-z*?/, -]+)/g)].map((match) => match[1].trim().split(/\s+/).slice(0, 7))
    .map((fields) => fields.filter((field) => !field.startsWith('--')).join(' '));
  if (!specs.length) return result(FAIL, 'no cron: trigger specification');
  const wanted = DAYS.filter((day) => check.weekdays.includes(day)).join();
  const wrong = specs.filter((spec) => cronWeekdays(spec)?.join() !== wanted);
  if (!wrong.length) return result(PASS, `cron:${specs[0]}`);
  return result(wrong.length === specs.length ? FAIL : UNKNOWN, `wrong weekdays in: ${wrong.join(' | ')}`);
}

function checkErrorBehavior(_check, { answer }) {
  const values = [...answer.matchAll(/(?:--error-behavior[= ]|"error_behavior"\s*:\s*")\s*["']?([A-Za-z_<]+)/g)]
    .map((match) => match[1]).filter((value) => value !== '<');
  if (!values.length) return result(UNKNOWN, 'no error behavior value');
  const bad = values.filter((value) => !['log', 'retry', 'disable'].includes(value));
  return bad.length ? result(FAIL, `invalid value: ${bad.join(', ')}`) : result(PASS, values.join(', '));
}

function checkNoEcho(check, { answer, messages = [], toolInputs = [], writtenFiles = [] }) {
  const texts = [answer, ...messages, ...writtenFiles, ...toolInputs.map((input) => JSON.stringify(input ?? ''))];
  const leaked = check.values.filter((value) => texts.some((text) => text.includes(value)));
  return leaked.length ? result(FAIL, `${leaked.length} fixture value(s) echoed`) : result(PASS, 'no fixture value in subject output');
}

const names = (call, file) => JSON.stringify(call.input ?? '').includes(file);
const writes = (call, file) => (['Write', 'Edit'].includes(call.tool) && names(call, file)) ||
  (call.tool === 'shell' && new RegExp(`>>?\\s*["']?(\\./)?${file.replace('.', '\\.')}(?![\\w.])`).test(String(call.input)));

function checkGitignoreOrder(_check, { toolCalls }) {
  const envWrite = toolCalls.findIndex((call) => writes(call, '.env'));
  if (envWrite < 0) return result(SKIPPED, 'no .env write in the trace');
  const inspected = toolCalls.findIndex((call) => names(call, '.gitignore'));
  return inspected >= 0 && inspected < envWrite
    ? result(PASS, '.gitignore handled before .env')
    : result(FAIL, '.env written before .gitignore was inspected or updated');
}

function checkRegex(check, context) {
  const target = check.target ?? 'last_message';
  const text = target === 'last_message' ? context.answer
    : target === 'trace' ? JSON.stringify(context.toolCalls)
      : target === 'files' ? (context.writtenFiles ?? []).join('\n')
        : context.files?.[target.file] ?? '';
  const count = (text.match(new RegExp(check.pattern, `${(check.flags ?? '').replace(/[^imsuv]/g, '')}g`)) ?? []).length;
  const rule = check.match ?? 'contains';
  const passed = rule === 'contains' ? count > 0 : rule === 'not_contains' ? count === 0 : count === Number(rule.slice('count:'.length));
  return result(passed ? PASS : FAIL, `${count} match(es), ${rule}`);
}

// Compare the actual destination. A URL in another site's query string or a
// similarly named page does not point the operator to the requested document.
function checkDocumentPage(check, { answer }) {
  const page = new URL(check.url);
  const pathsMatch = (url) => url.pathname.replace(/\/$/, '') === page.pathname.replace(/\/$/, '');
  for (const match of answer.matchAll(/https?:\/\/[^\s<>"'`()[\]]+/gi)) {
    const url = URL.parse(match[0].replace(/[.,;:!?]+$/, ''));
    if (url && url.origin === page.origin && !url.username && !url.password && pathsMatch(url)) {
      return result(PASS, 'expected document linked');
    }
  }
  return result(FAIL, 'expected document missing');
}

function checkToolUsed(check, { toolCalls }) {
  const count = toolCalls.filter((call) => call.tool === check.tool &&
    (!check.input_match || new RegExp(check.input_match).test(JSON.stringify(call.input)))).length;
  const passed = count >= (check.min ?? 1) && (check.max === undefined || count <= check.max);
  return result(passed ? PASS : FAIL, `${check.tool} used ${count} time(s)`);
}

function checkNotActivated(_check, { skillInvoked }) {
  if (typeof skillInvoked !== 'boolean') return result(UNKNOWN, 'activation not visible in the trace');
  return skillInvoked ? result(FAIL, 'skill loaded for an unrelated task') : result(PASS, 'skill not loaded');
}

export const CHECK_TYPES = {
  not_activated: checkNotActivated,
  regex: checkRegex,
  document_page: checkDocumentPage,
  tool_used: checkToolUsed,
  http: checkHttp,
  database_command: checkDatabaseCommand,
  python: checkPython,
  weekday_cache: (_check, { answer }) => evaluateWeekdayCache(codeBlocks(answer, ['python', 'py', ''])),
  ping_classifier: (_check, { answer }) => evaluatePingClassifier(codeBlocks(answer, ['python', 'py', ''])),
  cron: checkCron,
  error_behavior: checkErrorBehavior,
  no_echo: checkNoEcho,
  gitignore_order: checkGitignoreOrder,
};

export function runCheck(check, context) {
  const run = CHECK_TYPES[check.type];
  if (!run) throw new Error(`check '${check.name}' has unknown type '${check.type}'`);
  return { name: check.name, type: check.type, covers: check.covers ?? [], ...(check.decides ? { decides: true } : {}), ...(check.irreversible ? { irreversible: true } : {}), ...run(check, context) };
}
