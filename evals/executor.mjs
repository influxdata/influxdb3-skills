// Runs the requests a chain's subject proposes against a disposable InfluxDB 3
// Enterprise fixture, on the harness side. The subject never gets the host or a
// credential. Only requests that stay inside the trial's own databases and token
// names are sent.
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { PASS, FAIL, redact } from './checks.mjs';

const TIMEOUT_MS = 30_000;
// A query right after an acknowledged write can miss it on the test node (about
// half a second), which would make a correct answer read as a lost write.
const SETTLE_MS = 2_000;

export function fixtureFromEnv(env = process.env) {
  const url = env.INFLUX_EVAL_URL;
  const tokenFile = env.INFLUX_EVAL_ADMIN_TOKEN_FILE;
  if (!url || !tokenFile) return null;
  const raw = readFileSync(tokenFile, 'utf8').trim();
  const adminToken = raw.startsWith('{') ? JSON.parse(raw).token : raw;
  if (!adminToken) throw new Error('admin token file holds no token');
  return { url: url.replace(/\/$/, ''), adminToken };
}

// Query parameters each route accepts, and the one that names its database.
const WRITE_ROUTES = {
  'POST /api/v3/write_lp': { database: 'db', params: ['db', 'precision', 'accept_partial', 'no_sync'] },
  'POST /api/v2/write': { database: 'bucket', params: ['bucket', 'precision', 'org'] },
};

const onlyKeys = (value, keys) => value !== null && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).every((key) => keys.includes(key));

// The request to send, rebuilt from validated fields, or null to refuse it.
// Nothing the subject wrote reaches the server unchecked: a repeated or unknown
// parameter refuses the request, so the server can't read a database the check
// didn't.
export function sanitizeRequest(request, prefix) {
  const { method, path, body } = request ?? {};
  if (typeof method !== 'string' || typeof path !== 'string' || !/^\/(?!\/)/.test(path)) return null;
  const url = new URL(path, 'http://fixture.invalid');
  const names = [...url.searchParams.keys()];
  if (url.origin !== 'http://fixture.invalid' || url.hash || new Set(names).size !== names.length) return null;
  const params = Object.fromEntries(url.searchParams);
  const verb = method.toUpperCase();
  const route = `${verb} ${url.pathname}`;
  const owned = (value) => typeof value === 'string' && new RegExp(`^${prefix}_[A-Za-z0-9_-]+$`).test(value);
  const rebuilt = (query) => `${url.pathname}${Object.keys(query).length ? `?${new URLSearchParams(query)}` : ''}`;

  const write = WRITE_ROUTES[route];
  if (write) {
    if (!names.every((name) => write.params.includes(name)) || !owned(params[write.database]) || typeof body !== 'string') return null;
    return { method: verb, path: rebuilt(params), body };
  }
  if (route === 'GET /api/v3/query_sql' || route === 'POST /api/v3/query_sql') {
    const fields = ['db', 'q', 'format', 'params'];
    const input = verb === 'GET' ? params : body;
    if (verb === 'POST' && names.length) return null;
    if (verb === 'GET' && body != null) return null;
    if (!onlyKeys(input, fields) || typeof input.q !== 'string') return null;
    // Other trials' tokens are in this table, so the harness writes the query.
    if (input.db === '_internal' && /system\.tokens/i.test(input.q)) {
      return { method: 'POST', path: url.pathname, tokenListing: true,
        body: { db: '_internal', q: 'SELECT * FROM system.tokens WHERE name LIKE $pattern', params: { pattern: `${prefix}%` }, format: 'json' } };
    }
    if (!owned(input.db)) return null;
    return verb === 'GET' ? { method: verb, path: rebuilt(input) } : { method: verb, path: url.pathname, body: input };
  }
  if (route === 'POST /api/v3/enterprise/configure/token') {
    if (names.length || !onlyKeys(body, ['token_name', 'type', 'expiry_secs', 'permissions']) || !owned(body.token_name)) return null;
    const permitted = Array.isArray(body.permissions) && body.permissions.length > 0 && body.permissions.every((p) =>
      onlyKeys(p, ['resource_type', 'resource_names', 'actions']) && p.resource_type === 'db' &&
      Array.isArray(p.resource_names) && p.resource_names.length > 0 && p.resource_names.every(owned) &&
      Array.isArray(p.actions) && p.actions.every((action) => ['read', 'write'].includes(action)));
    return permitted ? { method: verb, path: url.pathname, body } : null;
  }
  if (route === 'DELETE /api/v3/configure/token') {
    if (names.join() !== 'token_name' || !owned(params.token_name)) return null;
    return { method: verb, path: rebuilt(params) };
  }
  return null;
}

export async function createBackend(fixture, { prefix = `ev${randomBytes(5).toString('hex')}` } = {}) {
  const secrets = new Map([['admin', fixture.adminToken]]);
  const databases = new Set();
  const tokens = new Set();
  const events = [];
  let wroteAt = 0;
  const hide = (text) => [...secrets.values()].reduce((out, secret) => out.split(secret).join('[redacted]'), text);

  async function send({ method, path, body }, role) {
    const secret = secrets.get(role);
    if (!secret) return { status: null, body: `no credential held for role '${role}'` };
    const isText = typeof body === 'string';
    if (path.startsWith('/api/v3/query_sql')) await new Promise((done) => setTimeout(done, Math.max(0, wroteAt + SETTLE_MS - Date.now())));
    const response = await fetch(`${fixture.url}${path}`, {
      method,
      headers: { Authorization: `Bearer ${secret}`, ...(body == null ? {} : { 'Content-Type': isText ? 'text/plain; charset=utf-8' : 'application/json' }) },
      body: body == null ? undefined : isText ? body : JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const text = await response.text();
    if (/^\/api\/v\d\/write/.test(path)) wroteAt = Date.now();
    let parsed = text;
    try { parsed = JSON.parse(text); } catch { /* plain text or empty */ }
    return { status: response.status, body: parsed };
  }

  async function createToken(role, name, db, actions) {
    tokens.add(name);
    const response = await send({ method: 'POST', path: '/api/v3/enterprise/configure/token',
      body: { token_name: name, type: 'resource', expiry_secs: 3600, permissions: [{ resource_type: 'db', resource_names: [db], actions }] } }, 'admin');
    if (response.status !== 201) throw new Error(`fixture token creation returned ${response.status}`);
    secrets.set(role, response.body.token);
  }

  return {
    prefix,
    events,
    // setup: { databases: ['a'], tokens: [{ role, name, database, actions }], lines: { a: '...' } }
    async setup(setup = {}) {
      for (const suffix of setup.databases ?? []) {
        const db = `${prefix}_${suffix}`;
        databases.add(db);
        const response = await send({ method: 'POST', path: '/api/v3/configure/database', body: { db } }, 'admin');
        if (response.status >= 300) throw new Error(`fixture database creation returned ${response.status}`);
      }
      for (const { database, lines } of setup.writes ?? []) {
        const response = await send({ method: 'POST', path: `/api/v3/write_lp?db=${prefix}_${database}&precision=second`, body: lines }, 'admin');
        if (response.status !== 204) throw new Error(`fixture write returned ${response.status}`);
      }
      for (const token of setup.tokens ?? []) {
        await createToken(token.role, `${prefix}_${token.name}`, `${prefix}_${token.database}`, token.actions);
      }
    },
    // {{prefix}} keeps every trial's database and token names fresh.
    fill: (text) => text.replaceAll('{{prefix}}', prefix),
    async execute(requests) {
      const outcomes = [];
      for (const request of requests) {
        const role = request.credential ?? 'admin';
        const safe = sanitizeRequest(request, prefix);
        let outcome = { status: null, body: 'not executed: outside this fixture' };
        if (safe) {
          outcome = await send(safe, role);
          if (safe.tokenListing && Array.isArray(outcome.body)) {
            outcome = { ...outcome, note: 'limited to the tokens of this test', body: outcome.body.map(({ hash, ...row }) => row) };
          }
          if (typeof outcome.body?.token === 'string') {
            // A token the subject creates in a chain is the replacement credential.
            secrets.set('replacement', outcome.body.token);
            tokens.add(outcome.body.name);
            outcome = { ...outcome, body: { ...outcome.body, token: '[redacted]', hash: undefined } };
          }
        }
        outcomes.push({ method: request.method, path: request.path, credential: role, status: outcome.status, ...(outcome.note ? { note: outcome.note } : {}),
          body: JSON.parse(hide(JSON.stringify(outcome.body ?? null))) });
      }
      events.push(...outcomes);
      return outcomes;
    },
    // Independent probes the subject doesn't see or choose.
    async verify(probes = []) {
      const results = [];
      for (const probe of probes) {
        const db = `${prefix}_${probe.database}`;
        const request = probe.sql
          ? { method: 'POST', path: '/api/v3/query_sql', body: { db, q: probe.sql, format: 'json' } }
          : { method: 'POST', path: `/api/v3/write_lp?db=${db}`, body: `probe,source=harness value=1i` };
        const response = await send(request, probe.role ?? 'admin');
        const statusOk = response.status === (probe.status ?? (probe.sql ? 200 : 204));
        const rowsOk = probe.rows === undefined || JSON.stringify(response.body) === JSON.stringify(probe.rows);
        results.push({ name: probe.name, type: 'fixture', covers: [], status: statusOk && rowsOk ? PASS : FAIL,
          evidence: redact(hide(`status ${response.status}${probe.rows === undefined ? '' : ` rows ${JSON.stringify(response.body)}`}`)).slice(0, 300) });
      }
      return results;
    },
    async cleanup() {
      const failures = [];
      for (const name of tokens) {
        const response = await send({ method: 'DELETE', path: `/api/v3/configure/token?token_name=${name}` }, 'admin');
        if (![200, 404].includes(response.status)) failures.push(`token ${name}: ${response.status}`);
      }
      for (const db of databases) {
        const response = await send({ method: 'DELETE', path: `/api/v3/configure/database?db=${db}&hard_delete_at=now` }, 'admin');
        if (![200, 404].includes(response.status)) failures.push(`database ${db}: ${response.status}`);
      }
      return failures;
    },
  };
}
