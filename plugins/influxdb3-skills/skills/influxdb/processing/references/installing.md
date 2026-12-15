> **Looking for the InfluxDB 3 *server* install?** This file covers Processing Engine plugin install / deploy on a server that's already running. For installing the server itself, see [`skills/influxdb/application/references/installing.md`](../../application/references/installing.md).

# Installing & Deploying Plugins

## Activate the Processing Engine

The engine activates when the server is started with `--plugin-dir` (or `INFLUXDB3_PLUGIN_DIR` env var) pointing at a directory.

| Deployment | Default | Configuration |
|---|---|---|
| Docker images | Enabled | `INFLUXDB3_PLUGIN_DIR=/plugins` |
| DEB/RPM packages | Enabled | `plugin-dir="/var/lib/influxdb3/plugins"` |
| Binary / source | Disabled | Add `--plugin-dir <path>` at server start |

Check the running server’s startup arguments, service configuration, or environment for the plugin directory. On Core and Enterprise 3.12.3, both `influxdb3 show plugins` and `system.plugin_files` can return an empty listing even when the directory is unset. If trigger creation reports “Node not configured with plugin directory”, configure the directory on that node, restart it, and retry the intended operation.

## Three install paths

### 1. Upload from local machine (preferred for development)

Use `--upload` with `--path` pointing at a local file or directory. Best for rapid iteration.

```bash
# Single-file
influxdb3 create trigger \
  --trigger-spec "every:1m" \
  --path "/absolute/local/path/my_plugin.py" \
  --upload \
  --database my_database \
  my_trigger

# Multi-file directory
influxdb3 create trigger \
  --trigger-spec "table:sensors" \
  --path "/absolute/local/path/my_alert/" \
  --upload \
  --database my_database \
  alert_trigger
```

To create a plugin file over HTTP without creating a trigger, send JSON containing the filename and source text.
Raw octet-stream PUT is not the upload contract.

```bash
jq -n --arg name my_plugin.py --rawfile source /absolute/local/path/my_plugin.py \
  '{plugin_name: $name, content: $source}' | \
  curl --fail-with-body -X POST "$INFLUXDB_HOST/api/v3/plugins/files" \
    --header "Authorization: Bearer $INFLUXDB_ADMIN_TOKEN" \
    --header "Content-Type: application/json" \
    --data-binary @-
```

Use the [API reference](https://docs.influxdata.com/influxdb3/enterprise/api/) for the complete create/update contracts.

### 2. Server-side placement (preferred for production)

Copy the plugin file or directory into the server's `--plugin-dir` via your deploy tooling (rsync, file sync, a container image or a volume for the plugin directory itself). Copy a shared file in; don't mount its directory inside `--plugin-dir`, because the file stays where it lives and anyone who can write there changes the code the plugin runs. Then create the trigger with the relative path:

```bash
influxdb3 create trigger \
  --trigger-spec "every:1m" \
  --path "my_plugin.py" \
  --database my_database \
  my_trigger
```

### 3. Reference an upstream plugin via `gh:` prefix

Reference plugins from the official `influxdata/influxdb3_plugins` repo without downloading them:

```bash
influxdb3 create trigger \
  --trigger-spec "every:1m" \
  --path "gh:influxdata/system_metrics/system_metrics.py" \
  --database my_database \
  system_metrics_trigger
```

To use a custom plugin repo (private mirror, internal staging), start the server with `--plugin-repo <url>`:

```bash
influxdb3 serve \
  --node-id node0 \
  --object-store file \
  --data-dir ~/.influxdb3 \
  --plugin-dir ~/.plugins \
  --plugin-repo "https://internal.company.com/influxdb-plugins/"
```

Then `--path "gh:myorg/custom_plugin.py"` resolves against that custom URL.

> **Trust boundary: `gh:` and `--plugin-repo` fetch code that then runs unsandboxed.** The server retrieves the referenced file over the network and executes it with full server privileges (see [`references/plugin-code-safety.md`](plugin-code-safety.md)) — there is **no signature, checksum, or version pin**, so whoever controls the repo (or `--plugin-repo` URL, or a MITM on a non-HTTPS fetch) controls what runs. Pin to a repo you trust, use HTTPS, and **read third-party plugin code before deploying it**. Whoever can set `--plugin-repo` at server start chooses the code source for every later `gh:` reference.

## Updating a plugin in place

Use `influxdb3 update trigger` with `--path` pointing at the local file containing the new code. The CLI reads and sends that file without `--upload`, and the update command rejects that flag. Trigger configuration (spec, arguments, error-behavior) is preserved.

```bash
influxdb3 update trigger \
  --database my_database \
  --trigger-name my_trigger \
  --path "/absolute/local/path/my_plugin.py"
```

## Listing installed plugins

CLI:

```bash
influxdb3 show plugins --token "$INFLUXDB_ADMIN_TOKEN"
influxdb3 show plugins --format json --token "$INFLUXDB_ADMIN_TOKEN"
```

SQL (against the `_internal` database):

```bash
influxdb3 query \
  -d _internal \
  "SELECT plugin_name, file_name, size_bytes, last_modified FROM system.plugin_files ORDER BY plugin_name" \
  --token "$INFLUXDB_ADMIN_TOKEN"
```

Schema columns: `plugin_name` (str), `file_name` (str), `file_path` (str), `size_bytes` (int64), `last_modified` (int64 milliseconds since epoch).

On Enterprise 3.12.3, a running trigger can have an empty CLI and SQL file listing. Check its definition in the trigger database and verify its output using the [trigger inspection procedure](triggers-cli.md#listing-triggers).

## Security

Plugin upload, update, and trigger creation **require an admin token**. For application code that *talks to* InfluxDB, use a database-scoped token on Enterprise or a separate named admin token on Core; use the admin token only for plugin lifecycle operations.

The server enforces:
- **Path traversal protection** — for `create trigger` without `--upload`, `--path` is relative to `--plugin-dir`, and the server rejects paths that contain `..` or start with `/`. With `--upload`, `--path` names a local file or directory; the CLI uploads it and the server chooses where it lands inside `--plugin-dir`. For `update trigger`, `--path` identifies local code to send.
- **Symlink escape protection** — symlinks that resolve outside `--plugin-dir` are rejected.
- **Admin-only deploys** — non-admin tokens cannot upload, update, or create triggers.

**Never inline a token in generated commands or scripts.** Admin commands read `INFLUXDB_ADMIN_TOKEN`, and application code reads `INFLUXDB_TOKEN` (application guide → [`references/connecting.md`](../../application/references/connecting.md)).
Trigger arguments are stored in the catalog and readable in `system.processing_engine_trigger_arguments`, so anyone who can query system tables can read a secret passed as a trigger argument.

**What the server does *not* protect against** (admin-token-gated, but code-execution-equivalent once reached — an admin token on InfluxDB is effectively arbitrary code in the server process):
- **`gh:` / `--plugin-repo`** fetch and run remote code with no integrity check (above).
- **`influxdb3 install package`** installs from public PyPI with no typosquat protection, and extra arguments reach `pip` verbatim (e.g. a redirected `--index-url`) — see [`references/dependencies.md`](dependencies.md).
- **A deployed plugin is unsandboxed** — [`references/plugin-code-safety.md`](plugin-code-safety.md).

**Plugin hardening flags** (3.10.0+):
- `--plugin-dir-only` — disables `gh:` fetches and `--upload`, restricting plugins to files already placed in `--plugin-dir` (server-side placement, path 2). **Enterprise only** — not available on Core, where the admin token is the entire boundary for plugin sourcing.
- `--restrict-plugin-triggers-to` — limits which trigger types may be created (`[possible values: wal, schedule, request]`). **Available on both Core and Enterprise.**

For deployments where a compromised or hostile plugin is in scope, the control that holds even against fully-unsandboxed plugin code is **restricting outbound network access from the server host**.

## Where to fetch more

[`references/doc-urls.md` → "Processing engine and Python plugins"](doc-urls.md) → setup, upload, security sections.
