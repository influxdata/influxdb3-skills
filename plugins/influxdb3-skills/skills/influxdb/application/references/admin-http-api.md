# Admin HTTP API — Endpoint Reference

This is a summary of the InfluxDB 3 admin endpoints. The HTTP API reference is authoritative. The admin example ([`examples/admin-python.md`](../examples/admin-python.md)) translates from this summary.

> The examples target self-hosted Core and Enterprise. On InfluxDB 3 Cloud, check the operation in the [Cloud API reference](https://docs.influxdata.com/influxdb3/cloud/api/). Use the [product guide](flavors.md) to select the API for another deployment.

## Auth

Use an admin credential from `INFLUXDB_ADMIN_TOKEN` or the operator’s secret manager for administrative changes. Send it in the `Authorization: Bearer` header. An Enterprise scoped application token can list databases visible to it. Use an administrator’s listing when checking whether a database exists on the server.

## Database operations

Core and Enterprise share the basic database routes below. For edition-specific deletion options, see [database deletion](databases.md#delete).

### List databases

```http
GET /api/v3/configure/database?format=json
Authorization: Bearer <admin-token>
```

**Response (200):** JSON array of objects.

```json
[
  {"iox::database": "my_db"},
  {"iox::database": "_internal"}
]
```

### Create database

```http
POST /api/v3/configure/database
Authorization: Bearer <admin-token>
Content-Type: application/json

{"db": "<name>"}
```

**Response:** `200`, empty body. `409` if the database already exists.

### Delete database

```http
DELETE /api/v3/configure/database?db=<name>
Authorization: Bearer <admin-token>
```

**Response:** `200`, empty body.

### Update retention period

On Core and Enterprise 3.12.3, send `PUT /api/v3/configure/database` with JSON such as `{"db":"metrics","retention_period":"30d"}`. To clear retention intentionally, set `"retention_period":null`. Omitting the field also clears retention, so always include it. The HTTP endpoint rejects the string `"none"` with 400.

The CLI accepts `none` to clear retention. For example, to set 30 days on the configured database:

```bash
influxdb3 update database --host "$INFLUXDB_HOST" --database "$INFLUXDB_DATABASE" \
  --retention-period 30d --token "$INFLUXDB_ADMIN_TOKEN"
```

## Token operations

> **Resource (scoped) tokens are Enterprise and InfluxDB 3 Cloud only.**
> Core has no resource tokens; see [`references/tokens.md` → "InfluxDB 3 Core: admin tokens only."](tokens.md#influxdb-3-core-admin-tokens-only)
> Admin-token and delete endpoints are identical across Core and Enterprise.

### Create resource (scoped) token

```http
POST /api/v3/enterprise/configure/token
Authorization: Bearer <admin-token>
Content-Type: application/json

{
  "type": "resource",
  "token_name": "<name>",
  "expiry_secs": 3600,
  "permissions": [
    {
      "resource_type": "db",
      "resource_names": ["<dbname>"],
      "actions": ["read", "write"]
    }
  ]
}
```

On Enterprise 3.12.3, token creation succeeds with or without the top-level `"type": "resource"` field. Each database grant still needs its resource type, names and actions.

`expiry_secs` is optional — omit for no expiry. The `permissions` array can have multiple entries; each entry combines `resource_type` (`"db"` or `"system"`), `resource_names` (array of strings; supports multiple names per permission), and `actions` (array of `"read"` and/or `"write"`).

**Response (201):**

```json
{
  "id": 60,
  "name": "my_token",
  "token": "apiv3_<long-secret>",
  "hash": "<hash>",
  "created_at": "2026-05-08T02:37:49.675Z",
  "expiry": "2026-05-08T03:37:49.675Z"
}
```

> **The plaintext secret value lives in the `token` field. It is shown ONCE and never retrievable again. Capture immediately and store in your secret manager.**

### Create a named admin token

Same on Core and Enterprise.
Authenticate with an existing operator or named admin token.

```http
POST /api/v3/configure/token/named_admin
Authorization: Bearer <admin-token>
Content-Type: application/json

{"token_name": "<name>", "expiry_secs": 2592000}
```

`expiry_secs` is optional; omit it for no expiry. The response (201) returns the token string once. A duplicate name returns 409.
CLI equivalent: `influxdb3 create token --admin --name <name> --token "$INFLUXDB_ADMIN_TOKEN"`, with optional `--expiry` (for example, `10d` or `1y`).

### Create the operator token

`POST /api/v3/configure/token/admin` takes no request body.
It creates the operator token (`_admin`) at server bootstrap (Core/Enterprise) — that's how you get the initial admin token in the first place.

### Regenerate the operator token

```http
POST /api/v3/configure/token/admin/regenerate
Authorization: Bearer <admin-token>
```

Regenerating deactivates the previous operator token. On self-hosted Core and Enterprise 3.12.3, a working named admin credential can also authorize the HTTP request when the operator token is lost. Capture the HTTP 201 response’s `token` directly in the secret store without logging the body. Use the replacement as the bearer credential for `GET /api/v3/configure/database?format=json` on the same host and check for HTTP 200. The named admin credential stays valid. For interactive CLI regeneration, follow the [operator-token procedure](tokens.md#create-or-regenerate-the-admin-token).

### Delete token (resource and admin tokens)

```http
DELETE /api/v3/configure/token?token_name=<name>
Authorization: Bearer <admin-token>
```

For named admin and resource tokens, success returns 200 with an empty body. An absent name returns 404. To replace the built-in operator token, use [regeneration](#regenerate-the-operator-token).

### List tokens — use SQL on `system.tokens`

Use `influxdb3 show tokens` or query `system.tokens` in the `_internal` database through the SQL endpoint:

```http
POST /api/v3/query_sql
Authorization: Bearer <admin-token>
Content-Type: application/json

{"db": "_internal", "q": "SELECT * FROM system.tokens"}
```

To filter by a specific token name, **bind the name as a parameter — never string-concatenate it into `q`.** Token names are user-chosen, so an interpolated name is a SQL-injection vector ([`references/querying.md` → "Parameterize user input"](querying.md#parameterize-user-input--always)):

```json
{"db": "_internal",
 "q": "SELECT name FROM system.tokens WHERE name = $name",
 "params": {"name": "my-app-token"}}
```

**Schema of `system.tokens` on Core and Enterprise 3.12.3.** SQL timestamp columns serialize as timestamp strings in JSON. Nullable columns can be absent from a JSON row.

| Column | SQL type | Notes |
|---|---|---|
| `token_id` | UInt64 | Numeric ID |
| `name` | Utf8View | Human-readable name |
| `hash` | Utf8View | Nine-character prefix of the creation response’s hash, useful for identification |
| `created_at` | Timestamp(ms) | Creation time |
| `description` | Utf8View | Optional |
| `created_by_token_id` | UInt64 | Optional creator token ID |
| `updated_at` | Timestamp(ms) | Optional |
| `updated_by_token_id` | UInt64 | Optional |
| `expiry` | Timestamp(ms) | Optional |
| `permissions` | Utf8View | Enterprise 3.12.3 returns a JSON-encoded array, such as `["db:gf_ha:read,write"]`. Core 3.12.3 returns the literal `*:*:*` for an admin token. |

#### Short-form vs structured permissions

The same permission has two serializations:

- **Short form** (used by `system.tokens.permissions` and the CLI `--permission` flag): `"db:<name>:<action>"`.
- **Structured form** (used in the create-token HTTP body): `{"resource_type": "db", "resource_names": ["<name>"], "actions": ["read", "write"]}`.

The structured form's `resource_type` enum is `"db"` or `"system"`; `actions` enum is `"read"` or `"write"`. Multiple `resource_names` and multiple `actions` per object combine.

## Per-flavor differences

| Operation | Core | Enterprise |
|---|---|---|
| Database CRUD | `/api/v3/configure/database` | Same |
| Resource token create | Not supported ([`references/tokens.md`](tokens.md)) | `/api/v3/enterprise/configure/token` |
| Admin token create | `/api/v3/configure/token/named_admin` | Same |
| Delete token | `/api/v3/configure/token?token_name=<name>` | Same |
| List tokens | SQL on `system.tokens` (`_internal`) | Same |

## Error codes

| Status | Meaning | Fix |
|---|---|---|
| 200 / 201 | Success | n/a |
| 400 | Bad request — invalid name, malformed body, invalid permission shape | Fix the input; the body usually names the field. Watch for using short-form permission strings in the create-token body — the body needs structured form. |
| 401 | Auth missing or invalid | Use a valid admin token. |
| 403 | Auth valid but lacks admin scope | Use the operator/admin token, not a scoped resource token. |
| 404 | Resource (DB or token name) not found, OR endpoint not found | Confirm the name. On Core, a 404 from a resource-token endpoint is expected: Core has no resource tokens ([`references/tokens.md`](tokens.md)). |
| 409 | Already exists | Inspect the existing resource. For a retention change, update the existing database in place. Choose another name when a separate resource is intended. |

## Where to fetch more

[`references/doc-urls.md` → "Enterprise HTTP API reference"](doc-urls.md) for the canonical endpoint list, which may change faster than this skill.
