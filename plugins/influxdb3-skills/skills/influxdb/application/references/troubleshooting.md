# Troubleshooting apps and admin tasks

When something stopped working. Symptom-keyed at the top; topic sections below. For non-obvious behaviors that aren't really "broken" (just confusingly designed), see [`references/quirks.md`](quirks.md). For plugin-runtime troubleshooting, see the Processing Engine guide → [`references/troubleshooting.md`](../../processing/references/troubleshooting.md).

## Contents

- [Token redaction rule](#token-redaction-rule)
- [Symptom → section](#symptom--section)
- [Auth failures](#auth-failures)
- [Silent auto-create misroute](#silent-auto-create-misroute)
- [Write failures](#write-failures)
- [Query failures](#query-failures)
- [Admin failures](#admin-failures)
- [Performance hints](#performance-hints)
- [Where to fetch more](#where-to-fetch-more)

## Token redaction rule

If the developer pastes something that looks like a token, anywhere in the conversation (heuristic regex, case-insensitive: `(?i)apiv3_[A-Za-z0-9+/_=-]{30,}`), or any other credential, such as a URL with an embedded secret:

1. Say that the token is exposed and recommend rotating it. Identify the product and token type before giving commands. For a named application credential, explain how to replace it, verify each consumer and revoke the exposed credential with authorization. For a self-hosted operator credential, use operator regeneration. See the [token rotation procedures](tokens.md#token-rotation-pattern).
2. Avoid repeating a pasted token in your reply, in whole or in part. Even a prefix or suffix helps an attacker match it in logs. Write `<redacted>` instead. The bare `apiv3_` prefix is fine for explanation.
3. Keep diagnosing the underlying problem.

## Symptom → section

| Symptom | Section |
|---|---|
| HTTP 401 from any operation | [Auth failures](#auth-failures) |
| HTTP 403 from any operation | [Auth failures](#auth-failures) |
| Connection refused, DNS failure, or HTTP 404 from `/ping` | [HTTP 404 — host](#http-404--host) |
| Write returns 200/204 but data isn't where I expect | [Silent auto-create misroute](#silent-auto-create-misroute) |
| Write fails with 400 (line protocol parse) | [Write failures](#write-failures) |
| Write succeeds but row count grows wrong | [Silent auto-create misroute](#silent-auto-create-misroute) |
| Write fails with 413 | [413 — payload too large](#413--payload-too-large) |
| Write fails with 429 | [429 — temporarily rejected](#429--temporarily-rejected) |
| Write fails with 5xx | [5xx — server-side](#5xx--server-side) |
| Old value, new value, or two rows after rewriting a point | [`references/quirks.md` → entry 13](quirks.md#13-overwriting-a-point-isnt-deterministic) |
| Query returns 0 rows / wrong rows | [Query failures](#query-failures) |
| Query schema mismatch (`No field named X`) | [Query failures](#query-failures) |
| Token rotation broke my CI | [Admin failures](#admin-failures) |
| Orphan databases / tokens after a script crash | [Admin failures](#admin-failures) |
| Permission-string typo rejected | [Admin failures](#admin-failures) |
| `delete token` syntax error | [`references/quirks.md` → entry 8](quirks.md#8-delete-token-uses---token-name-flag-not-positional) |
| Slow query / slow write | [Performance hints (quick triage only)](#performance-hints) |
| Plugin trigger doesn't fire | Processing Engine guide → [`references/troubleshooting.md`](../../processing/references/troubleshooting.md) |

## Auth failures

### HTTP 401 — `the request was not authenticated`

**Diagnose (in order):**

1. Is the token for this operation set?
   Admin commands (databases, tokens, plugins) use `INFLUXDB_ADMIN_TOKEN`.
   Writes and queries use `INFLUXDB_TOKEN`.
   Check without printing any token characters:
   `[ -n "${INFLUXDB_ADMIN_TOKEN:-}" ] && echo set || echo empty` (use `${INFLUXDB_TOKEN:-}` for the application credential).
2. Does the command pass the token?
   The `influxdb3` CLI doesn't read `INFLUXDB_TOKEN` or `INFLUXDB_ADMIN_TOKEN`.
   Pass `--token` explicitly. See [`quirks.md` entry 5](quirks.md#5-the-influxdb3-cli-doesnt-read-influxdb_token).
3. Is the host correct? See [HTTP 404 — host](#http-404--host).
4. Was the token recently rotated? See [Token rotation aftermath](#token-rotation-aftermath).
5. Is the token still valid? Check a permitted operation on the configured host and database. The [diagnostic toolkit](../examples/diagnose.md) describes its read-side and round-trip checks.

**Fix:** set the missing variable or pass `--token`; load `.env` if it isn't loaded; rotate the token if it's exposed.

### HTTP 403 — auth valid but lacks scope

**Diagnose:** the credential lacks access to this operation; the response does not establish database existence. Common cases:

- Application token (scoped) trying to do admin operations (create DB, create token). Use the admin token for admin work.
- A write token without `write` on the target database. `/api/v2/write` returns 403 for this case (3.10.0+); earlier releases return 401.
- Permission scoped to a different database than you're writing to. Check `system.tokens.permissions` (remember the JSON-string parsing — [`quirks.md` entry 4](quirks.md#4-systemtokenspermissions-is-a-json-encoded-string)).

A 403 doesn't tell you whether the database exists.
A scoped credential gets 403 for both a denied database and a nonexistent one, often with an empty body.
The database list shows only the databases the credential can see.
Check as an administrator to tell absent resources from hidden ones, and don't parse an empty 403 body as JSON.
If a JWT works on one node and gets 401 on another, compare the two nodes' user-auth and JWT key settings.
For user JWTs and roles on Enterprise, see the [user-authentication docs](https://docs.influxdata.com/influxdb3/enterprise/admin/security/manage-users/).

**Fix:** on Enterprise or InfluxDB 3 Cloud, create a scoped token with the right permissions; on Core, use a named admin token because Core has no scoped tokens. Reference: [`references/tokens.md`](tokens.md).

### HTTP 404 — host

**Diagnose:** `curl -sS -i "$INFLUXDB_HOST/ping"` returns 404 (or the connection times out / refuses) rather than a reachable response. A 200 or 401 establishes HTTP reachability. With default authentication on Core and Enterprise 3.12.3, a valid token gets 200 and a missing or invalid token gets 401. If ping authentication is disabled, even an anonymous request can get 200. Check the responding host against the intended target. For a 404 verify the path and method; for a timeout or refusal check the address, port and server process.

- Wrong host URL (typo, wrong port).
- Server isn't running.
- For health-check tools using `HEAD /ping`: known quirk — only GET works ([`quirks.md` entry 1](quirks.md#1-head-ping-returns-404-only-get-ping-works)).

**Fix:** correct the URL; start the server; switch the health check to GET.

## Silent auto-create misroute

A successful write followed by missing rows can mean the writer and reader targeted different hosts or databases. With automatic database creation enabled and sufficient write permissions, a misspelled name can create another database.

Compare the writer’s host and database with the reader’s. On the intended host, list database names and look for similar spellings:

```bash
influxdb3 show databases --host "$INFLUXDB_HOST" --token "$INFLUXDB_ADMIN_TOKEN"
```

The HTTP equivalent is `GET /api/v3/configure/database?format=json` on that host. The list reflects the credential’s permissions.

For example, if the list includes both `sensor_data` (intended) and `senor_data` (suspected typo), check the same table in each. Substitute the names and table from the incident.

```bash
for db in sensor_data senor_data; do
  echo "$db"
  influxdb3 query --host "$INFLUXDB_HOST" -d "$db" --token "$INFLUXDB_TOKEN" \
    'SELECT count(*) AS row_count FROM "readings"' || echo "Query failed for $db; inspect the error above." >&2
done
```

Check a known point or time range to confirm which rows were misplaced. Correct the writer’s configuration and verify the next write in the intended database. If historical rows are needed, copy them with their original timestamps, tags and field types, then verify them in the destination.

Database deletion is optional. After the operator confirms the host, exact unwanted database, and that its contents can be removed, run the following with `TYPO_DATABASE` set to that confirmed name. Review the CLI confirmation before proceeding.

```bash
influxdb3 delete database --host "$INFLUXDB_HOST" --token "$INFLUXDB_ADMIN_TOKEN" "${TYPO_DATABASE:?Set the confirmed database name}"
```

## Write failures

### 400 — line protocol parse error

**What you'll see:**

```json
{"error":"partial write of line protocol occurred","data":[{"error_message":"...","line_number":347,"original_line":"sensor,host=server01 temp 70.0 ..."}]}
```

**A 400 doesn't always mean nothing was written.** Which lines were stored depends on the endpoint and `accept_partial`; see [`references/writing.md` → "A 400 can mean a partial write"](writing.md#a-400-can-mean-a-partial-write).

**Diagnose:**

- On Core and Enterprise 3.12.3, a partial-write response lists errors in a `data` array. An atomic parse failure reports the first error in a single `data` object. Use each reported `line_number` and `error_message` to find the rejected input. Common causes: missing space between tag set and field set, missing field value (for example, `temp 70.0` should be `temp=70.0`), unquoted string in field value, integer/float type confusion (`temp=70` vs `temp=70i` vs `temp=70.0`), and a repeated tag key (rejected in 3.9.8 and later 3.9.x, 3.10.3 and later 3.10.x, and 3.11.0 and later; 3.10.0 through 3.10.2 accept it).
- Check which endpoint and `accept_partial` value the request used before you decide what to resend.
- If you split an atomically rejected batch to isolate malformed lines, track the status of each smaller request. Once a subset succeeds, leave it out of further retries.

**Fix:** correct the rejected lines and resend only those after a partial write. Resend the corrected batch if the request used `accept_partial=false` or a compatibility endpoint. Pre-validate client-side before sending in production.

### 413 — payload too large

**Diagnose:** the request body exceeds the server's limit.
On Core and Enterprise, `--max-http-request-size` sets it, and the default is `10mb`.

**Fix:** reduce batch size. Keep each request under the limit; the docs' optimal batch is up to 10,000 lines or 10 MB ([`references/writing.md` → "Batching rule"](writing.md#batching-rule)).

### 429 — temporarily rejected

**Diagnose:** the 3.12.0 release notes describe WAL-buffer pressure rejecting writes with 429 on Core and Enterprise's Parquet engine.
A 429 isn't an authentication problem.

**Fix:** retry with exponential backoff and jitter. Documented in [`references/writing.md` → "Error handling"](writing.md#error-handling).

### 5xx — server-side

**Diagnose:** the server hit an internal error or is overloaded.
On a self-hosted server, read the server log for the error first.

Check the response body and server log. For a write, [check delivery before retrying](writing.md#error-handling). On InfluxDB 3 Cloud, open a support ticket.

### Schema-type stickiness

**What you'll see:** First write set `temp` as a float (`temp=72.4`); a later write tries `temp="unknown"` (string) and gets rejected.

**Fix:** see [`references/writing.md` → "Type stickiness"](writing.md#type-stickiness).

## Query failures

Check the status before decoding the body. For status codes and error formats, see [`references/querying.md` → "Query failures"](querying.md#query-failures).

### 0 rows returned

For a successful row query, HTTP 200 with `[]` means no rows matched.

**Diagnose (in order):**

1. **Is the data in the database you're querying?** Check for a silent auto-create misroute first.
2. **Is there a `WHERE time > now() - INTERVAL '...'` filter that excludes everything?** A filter that's too narrow returns nothing. Try `SELECT count(*) FROM <table>` (no WHERE) to confirm data exists.
3. **Is the measurement name correct?** Double-quote mixed-case or reserved table names. An unresolved table can produce a planning error instead of an empty result.
4. **Are the tag/field values what you expect?** `SELECT DISTINCT host FROM <table> LIMIT 10` to see what's actually there.

**Fix:** correct the database / measurement / WHERE filter as appropriate.

### Schema mismatch (`No field named X`)

Read the error body. On Core and Enterprise 3.12.3, an unknown column can return HTTP 500 with `Schema error: No field named ...` and the available fields. Correct the query before retrying. For Processing Engine log columns, see [reading plugin logs](../../processing/references/testing.md#reading-plugin-logs).

On the target database, inspect the exact table. Substitute `iox` for application measurements or `system` for system tables:

```sql
SELECT column_name, data_type
FROM information_schema.columns
WHERE table_schema = '<schema>' AND table_name = '<measurement>';
```

## Admin failures

### Token rotation aftermath

**Symptom:** Customer rotated a token an hour ago; CI started failing with 401 around the same time.

**Diagnose (in order):**

1. **Is the new token in the secret manager / env vars?** Check what the CI is actually loading.
2. **Did consumers restart?** Long-running services may still be using the old token until reconnect.
3. **Was the old token revoked too early?** If the swap-secret step was skipped, every consumer is on the old (now-deleted) token.

**Fix:** verify the replacement can perform the intended operation on the original database. Update the secret for each stale consumer, reload it, and repeat the operation through that consumer. Keep a working, uncompromised old token available during cutover if it is still active. If it was revoked or exposed, continue with the replacement. Follow the [rotation procedure](tokens.md#token-rotation-pattern) before authorizing deletion.

### Lost admin token

First identify which credential is missing and whether a different admin credential still works.

- **Lost named admin token:** use a working admin credential to [rotate the named token](tokens.md#token-rotation-pattern), verify the replacement with each consumer, then revoke the lost token by name.
- **Lost operator token on self-hosted Core or Enterprise 3.12.3:** a working named admin token can authenticate [operator regeneration](admin-http-api.md#regenerate-the-operator-token) on the normal server endpoint. Regeneration immediately invalidates the old operator credential. Capture the replacement in the secret store and update its consumers.
- **No working admin credential on a self-hosted server you administer:** restart with the same storage and node settings and add `--admin-token-recovery-http-bind` for the local recovery listener. From a terminal on that server, run `influxdb3 create token --admin --regenerate --host http://127.0.0.1:8182` and confirm with `yes`. Secure the returned credential and verify it on the normal endpoint. The unauthenticated recovery listener binds to loopback by default and closes after successful regeneration.
- **No working admin credential or server access:** contact the deployment operator or support. InfluxData manages the operator credential for InfluxDB 3 Cloud.

### Permission-string typo rejected

On Enterprise 3.12.3, a typo such as `db:my_db:reaad,write` can produce an error message and exit status 0 without creating a token. When automating issuance, request JSON and verify that it contains a nonempty token before updating any consumer. Keep the value in the secret store or process environment.

Use `db:my_db:read,write` for read/write access to that database. System permissions use `read`, for example `system:health:read`. Core supports named admin tokens. See [permission-string syntax](tokens.md#permission-string-syntax).

### Retention period not applying

On Core and Enterprise 3.12.3, retention filters rows at query time. After a successful change from 30 days to 7 days, query the same database and table for known 2-day and 14-day readings. With seven-day retention in effect, only the 2-day reading should be visible. Physical cleanup can happen later.

If the older row is still queryable, check the target host, database, stored event timestamp and effective retention period. On Enterprise, check whether the table has its own retention period. On Enterprise with the Parquet storage engine (not the upgraded storage engine), versions before 3.12.4, and 3.11 versions before 3.11.11, can still return expired rows from a Parquet file that holds rows on both sides of the cutoff. Upgrade, or add a lower bound on `time` that matches the effective cutoff to the query. The filter doesn't delete data. See [data retention](https://docs.influxdata.com/influxdb3/enterprise/reference/internals/data-retention/).

### Orphan databases / tokens after a script crash

List candidates on the host used by the failed job. Set `RUN_PREFIX` to the job's naming prefix. This read-only check prints matching names.

```bash
(
set -eu -o pipefail
: "${RUN_PREFIX:?set the provisioning job prefix}"
matching_names() {
  python3 -c 'import json, sys
field, prefix = sys.argv[1:]
for row in json.load(sys.stdin):
    if row[field].startswith(prefix):
        print(row[field])' "$1" "$RUN_PREFIX"
}

echo "Databases"
influxdb3 show databases --host "$INFLUXDB_HOST" --format json \
  --token "$INFLUXDB_ADMIN_TOKEN" | matching_names 'iox::database'
echo "Tokens"
influxdb3 query --host "$INFLUXDB_HOST" --database _internal --format json \
  --token "$INFLUXDB_ADMIN_TOKEN" 'SELECT name FROM system.tokens' | matching_names name
)
```

Compare the names with the failed run's successful creation records or a pre-run inventory. A shared prefix can include active resources from earlier jobs. Report which resources are confirmed and which have uncertain ownership. For requested cleanup, confirm the exact resources and check for active consumers before revoking a token or deleting a database.

## Performance hints

Slow queries, slow writes, cardinality remediation, batch-size tuning — this skill covers quick triage only:

- **Slow query, no time filter** → add `WHERE time > now() - INTERVAL '...'`.
- **Slow query, unbounded `SELECT *`** → add `LIMIT <n>`. [`references/querying.md`](querying.md) covers this.
- **Slow write, large batches** → split into batches of up to 10,000 lines or 10 MB per write call.

## Where to fetch more

- [`references/quirks.md`](quirks.md) for "this is just how it is" cases
- [`references/connecting.md`](connecting.md) for the auth setup / .env / gitignore baseline
- [`references/tokens.md`](tokens.md) for the rotation pattern
- [`references/databases.md`](databases.md) for DB lifecycle
- [`references/admin-http-api.md`](admin-http-api.md) for HTTP wire format
- Sibling skill at [`skills/influxdb/processing/references/troubleshooting.md`](../../processing/references/troubleshooting.md) for plugin-runtime issues
