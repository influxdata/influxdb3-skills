# InfluxDB 3 Quirks — Non-obvious Behaviors

Behaviors that surprise developers. Each entry: **What you'll see → Why it's that way → What to do.** For version-specific behavior, check the release named in the entry. Plugin-runtime behaviors live in the [Processing Engine guide](../../processing/guide.md); entry numbers here stay fixed so links keep working.

> These quirks are for InfluxDB 3 Core and Enterprise. They can differ on InfluxDB 3 Cloud.

---

## 1. `HEAD /ping` returns 404; only `GET /ping` works

**What you'll see:** Health-check tools that probe with `HEAD` (e.g., `curl -I /ping`, some monitoring agents) report the server as down.

**Why:** The `/ping` route is registered for GET only on Core and Enterprise.

**What to do:** Use `GET` for `/ping` health checks. Demo: [`examples/troubleshooting/ping_head_404/`](../examples/troubleshooting/ping_head_404/README.md).

### `/ping` also needs a token by default

By default `/ping` (like `/health`) requires authentication, so an unauthenticated `GET` returns `401`. Send `Authorization: Bearer <token>` to get `200`. A `401` establishes that an HTTP service responded. Confirm the intended host from configuration and the server product from the authenticated response.

Since 3.10 you can opt out of authorization for these routes with `--disable-authz` (env `INFLUXDB3_DISABLE_AUTHZ`). It takes a comma-separated list of `health`, `ping` and `metrics`. On such a server the token is optional. Source: the InfluxDB 3 API spec (`GetPing`) and the config options reference.

---

## 2. Silent auto-create on first write

**What you'll see:** A write to a database name that doesn't exist returns 200/204 success. The data lands in a brand-new database with that exact (possibly typo'd) name.

**What to do:** Diagnose and recover with [`references/troubleshooting.md` → "Silent auto-create misroute"](troubleshooting.md#silent-auto-create-misroute). Demo: [`examples/troubleshooting/silent_auto_create/`](../examples/troubleshooting/silent_auto_create/README.md).

---

## 4. `system.tokens.permissions` is a JSON-encoded string

**What you'll see:** Code that does `for perm in row["permissions"]:` iterates over **characters** of a string instead of objects.

**Why:** On Enterprise, the `permissions` column in `system.tokens` contains a JSON-encoded string like `"[\"db:gf_ha:read\", \"db:gf_ha:write\"]"`, not as a native array. The CLI rendering and JSON-API responses serialize it as a literal string.

**What to do:** On Core 3.12.3, an admin token returns the literal wildcard `*:*:*`. Handle that value before parsing an Enterprise JSON array. Demo: [`examples/troubleshooting/tokens_permissions_parse/`](../examples/troubleshooting/tokens_permissions_parse/README.md).

```python
import json
for row in system_tokens_rows:
    raw = row["permissions"]
    perms = [raw] if raw == "*:*:*" else json.loads(raw)
    for perm in perms:
        # perm is e.g., "db:my_db:read,write"
        ...
```

---

## 5. The `influxdb3` CLI doesn't read `INFLUXDB_TOKEN`

**What you'll see:** A script exports `INFLUXDB_TOKEN`, runs an `influxdb3` command without `--token`, and gets a 401 (`the request was not authenticated`).

**Why:** When `--token` is absent, the CLI reads only `INFLUXDB3_AUTH_TOKEN`.
`INFLUXDB_TOKEN` and `INFLUXDB_ADMIN_TOKEN` are this skill's names, and no InfluxDB tool reads them on its own.
This is the same on Core and Enterprise.

**What to do:** Pass the token each command needs with `--token`:

```sh
export INFLUXDB_ADMIN_TOKEN=...  # admin: databases, tokens, plugins
export INFLUXDB_TOKEN=...        # application: write and query
influxdb3 create database sensors --token "$INFLUXDB_ADMIN_TOKEN"
influxdb3 query --database sensors --token "$INFLUXDB_TOKEN" "SELECT 1"
```


---

## 6. Resource-token creation fails on Core

**What you'll see:** On Core, a resource-token create request returns 404, or `influxdb3 create token --permission` is rejected.

**Why:** Core has admin tokens only. See [`references/tokens.md` → "InfluxDB 3 Core: admin tokens only."](tokens.md#influxdb-3-core-admin-tokens-only)

**What to do:** Detect the flavor ([`references/flavor-detection.md`](flavor-detection.md)) before generating admin code. The `examples/admin-http/` and `examples/admin-python/` scripts require Enterprise or InfluxDB 3 Cloud.

---

## 7. `delete database` uses `-y`/`--yes` to skip the prompt — there is no `--force`

**What you'll see:** Two related surprises. (a) `influxdb3 delete database <name> --force` errors with `error: unexpected argument '--force' found` — that flag doesn't exist. (b) In a script / non-interactive shell (no TTY), a bare `influxdb3 delete database <name>` prints `Are you sure you want to delete "<name>"?` and then fails with `Delete command failed: Cannot proceed without confirmation` (exit 1).

**Why:** The CLI prompts for confirmation (3.10+); the flag to skip it is `-y`/`--yes`, not `--force`. The HTTP API `DELETE /api/v3/configure/database?db=<name>` has **no** prompt and is unaffected.

**What to do:** For scripting/automation, pass `-y` (or `--yes`): `influxdb3 delete database <name> -y --token "$INFLUXDB_ADMIN_TOKEN"`. Pattern documented in [`references/databases.md`](databases.md). Or call the HTTP API, which never prompts.

---

## 8. `delete token` uses `--token-name` flag, not positional

**What you'll see:** `influxdb3 delete token <name>` returns `error: unexpected argument`.

**Why:** Unlike `delete database` (positional `<NAME>`), `delete token` requires the `--token-name <NAME>` flag. The signature differs because there's also a `--token <admin-token>` flag for authentication; positional would be ambiguous.

**What to do:** Use `influxdb3 delete token --token-name <name> -y --token "$INFLUXDB_ADMIN_TOKEN"`. Like `delete database`, it prompts for confirmation, and a script without a TTY fails with `Cannot proceed without confirmation` unless you pass `-y`/`--yes`. No `--force` here either.

---

## 11. A 400 from `/api/v3/write_lp` can still write most of the batch

**What you'll see:** A batch with one bad line returns `400 Bad Request`, but the other lines are stored.

**What to do:** Resend only the lines listed in the response `data` array. Details, including the compatibility endpoints: [`references/writing.md` → "A 400 can mean a partial write"](writing.md#a-400-can-mean-a-partial-write).

---

## 12. Permission strings: short-form (CLI / system.tokens) vs structured (HTTP body)

**What you'll see:** A POST to `/api/v3/enterprise/configure/token` with `"permissions": ["db:my_db:read,write"]` returns `400 serde json error: invalid type: string ..., expected struct PermissionDetailsApi`.

**Why:** Same permission, two encodings:
- **Short form** — `"db:<name>:<actions>"`. Used by the CLI's `--permission` flag and stored in `system.tokens.permissions`.
- **Structured form** — `{"resource_type": "db", "resource_names": ["<name>"], "actions": ["read", "write"]}`. Required by the create-token HTTP body.

**What to do:** Use the right encoding for the surface. Reference: [`references/admin-http-api.md` → "Short-form vs structured permissions"](admin-http-api.md#short-form-vs-structured-permissions).

```json
{
  "type": "resource",
  "token_name": "my_token",
  "permissions": [
    {
      "resource_type": "db",
      "resource_names": ["my_db"],
      "actions": ["read", "write"]
    }
  ]
}
```

---

## 13. Overwriting a point isn't deterministic

**What you'll see:** After you write a point again with the same table, tag set, and timestamp, a query returns the old value, the new value, or two rows.

**Why:** A point's identity is its table, tag set, and timestamp.
InfluxDB merges the field sets of duplicate writes, but it doesn't guarantee which value it keeps when they set the same field.
The result depends on write rate, buffer and snapshot timing, and compaction, so waiting between writes doesn't make it reliable.

**What to do:**

- Write each change as a new point with its real event timestamp, and query for the most recent point.
- Don't add a field such as `version` to make points unique. Fields aren't part of a point's identity.
- After a partial write, resend only the rejected lines. Don't treat resending a point as a safe way to deduplicate.

See [Overwrites are not deterministic](https://docs.influxdata.com/influxdb3/enterprise/reference/line-protocol/#overwrites-are-not-deterministic).

## Where to fetch more

- App-side troubleshooting: [`references/troubleshooting.md`](troubleshooting.md)
- Plugin-side behaviors and troubleshooting: the Processing Engine guide → [`references/troubleshooting.md`](../../processing/references/troubleshooting.md)
- [Diagnostic toolkit](../examples/diagnose/README.md)
