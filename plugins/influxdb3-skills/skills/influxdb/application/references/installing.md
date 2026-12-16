# Installing InfluxDB 3 (Core & Enterprise)

Covers Core and Enterprise on macOS and Linux. Two paths are spelled out here: the official install script (first-time / single-machine) and Docker (isolation). Other methods are listed under "Other install methods".

> **InfluxDB 3 Cloud** is a managed service, so it isn't installed locally. Follow the [InfluxDB 3 Cloud setup guide](https://docs.influxdata.com/influxdb3/cloud/get-started/setup/) for trial confirmation and interactive CLI login to the provisioned instance URL. Don't create accounts for the developer.

## Decision: Core or Enterprise?

| | Core | Enterprise |
|---|---|---|
| License | Free, open source | Commercial — needs license activation |
| Single-node | ✅ | ✅ |
| Multi-node clustering | ❌ | ✅ |
| HA / read replicas | ❌ | ✅ |
| Object store backends | local, S3, Azure, GCS | local, S3, Azure, GCS |
| When to pick | Trying it out, dev/test, small production | Production that needs HA or multiple nodes |

Choose Core for a single-node deployment unless the task needs an Enterprise feature. For a [Core-to-Enterprise upgrade](https://docs.influxdata.com/influxdb3/enterprise/admin/upgrade-from-core/), stop Core, retain its node ID and data directory, and configure the Enterprise cluster ID and license.

## Install path A: Official install script (fastest)

The official install script detects your OS and uses the release selected in that copy of the script.
Don't show its download or run commands.
Link the [Core quick install](https://docs.influxdata.com/influxdb3/core/install/#quick-install-for-linux-and-macos) or the [Enterprise quick install](https://docs.influxdata.com/influxdb3/enterprise/install/#quick-install-for-linux-and-macos) instead.
To pin a release, the script takes `--version 3.12.3` for Core or `enterprise --version 3.12.3` for Enterprise.

For a binary-only installation, choose **Simple Download**, then **Skip startup**. Check the installed copy with `"$HOME/.influxdb/influxdb3" --version` and add its directory to your `PATH`.

## Install path B: Docker

Image: `influxdb:3-core` or `influxdb:3-enterprise` (AMD64 and ARM64). Pin a version with a tag such as `influxdb:3.12.1-core`.

Best when you want isolation, easy version pinning, or are testing alongside an existing install.

**Core:**
```bash
docker run -d \
  --name influxdb3-core \
  -p 127.0.0.1:8181:8181 \
  -v "$PWD/influxdb3-data:/var/lib/influxdb3" \
  -v "$PWD/influxdb3-plugins:/plugins" \
  influxdb:3-core \
  serve \
    --node-id node0 \
    --object-store file \
    --data-dir /var/lib/influxdb3 \
    --plugin-dir /plugins
```

**Enterprise** (fresh noninteractive trial or home activation):
```bash
docker run -d \
  --name influxdb3-enterprise \
  -p 127.0.0.1:8181:8181 \
  -v "$PWD/influxdb3-data:/var/lib/influxdb3" \
  -v "$PWD/influxdb3-plugins:/plugins" \
  influxdb:3-enterprise \
  serve \
    --node-id node0 \
    --cluster-id mycluster \
    --object-store file \
    --data-dir /var/lib/influxdb3 \
    --plugin-dir /plugins \
    --license-email you@example.com \
    --license-type home
```

For a new trial or home license, supply the email and type so startup can proceed without a terminal. Watch for the verification step with `docker logs -f influxdb3-enterprise`. See [Enterprise license activation](#first-boot-starting-the-server) below.

Next, create the admin token in the container and store it in an environment variable. See [Bootstrap](#bootstrap-create-the-operatoradmin-token).

## Other install methods

For production, the docs recommend DEB/RPM packages, for their systemd sandboxing, or Docker with your own container security settings.
For package steps, link the [Core install page](https://docs.influxdata.com/influxdb3/core/install/) or the [Enterprise install page](https://docs.influxdata.com/influxdb3/enterprise/install/).

This file doesn't cover these methods step by step:

- **Linux DEB / RPM packages** (`sudo apt-get install influxdb3-core` or `influxdb3-enterprise` on DEB systems, `sudo yum install influxdb3-core` or `influxdb3-enterprise` on RPM systems). Set up the InfluxData repository and signing key first, as [Linux DEB or RPM](https://docs.influxdata.com/influxdb3/core/install/#linux-deb-or-rpm) describes. Settings live in `/etc/influxdb3/influxdb3-<core|enterprise>.conf` (TOML), which the package presets with `object-store`, `data-dir`, `plugin-dir` and `node-id`.
- **Binary archives** for Linux (AMD64, ARM64) and macOS (Apple silicon) are tarballs. The Windows AMD64 download is a ZIP file.
- **Docker Compose**, and Kubernetes for Enterprise.

## First boot: starting the server

(After install via the script. Docker users — skip; the container started already.)

**Core** (no cluster-id — that flag is Enterprise-only):
```bash
mkdir -p ~/.influxdb/data ~/.influxdb/plugins
influxdb3 serve \
  --node-id node0 \
  --object-store file \
  --data-dir ~/.influxdb/data \
  --plugin-dir ~/.influxdb/plugins
```

**Enterprise** (adds `--cluster-id`, plus license activation on first boot):
```bash
mkdir -p ~/.influxdb/data ~/.influxdb/plugins
influxdb3 serve \
  --node-id node0 \
  --cluster-id mycluster \
  --object-store file \
  --data-dir ~/.influxdb/data \
  --plugin-dir ~/.influxdb/plugins \
  --license-email you@example.com \
  --license-type home
```

`--cluster-id` is required on Enterprise — it prefixes the location of the Enterprise Catalog in the object store. Pick any string that differs from `--node-id`; it sticks for the lifetime of that deployment.

**Enterprise license activation:** For a new trial or home license in a noninteractive environment, supply `--license-email` and `--license-type`. Enterprise sends a verification email to that address; click the link to activate. Until you do, a non-interactive server sits at `Waiting for verification...`. After verification, the license is cached in the object store under `<cluster-id>/trial_or_home_license` (commercial: `<cluster-id>/commercial_license`) and subsequent boots are non-interactive. In v3.10+ you can copy a valid license file to another deployment's object store at that path. Treat license files as secrets. License types:

| `--license-type` | Use it for |
|---|---|
| `home` | Personal / non-commercial use. Free. |
| `trial` | Time-limited evaluation. Free. |
| `commercial` | Production. Provided via `--license-file` after working with InfluxData sales. |

For a commercial license, pass `--license-file <path>`. Version 3.12.3 gives the file precedence over the email and type options. For an existing valid trial or home license, reuse its cached object-store location. [Enterprise license management](https://docs.influxdata.com/influxdb3/enterprise/admin/license/).

Each flag has an environment variable: `INFLUXDB3_LICENSE_EMAIL`, `INFLUXDB3_LICENSE_TYPE`, `INFLUXDB3_LICENSE_FILE` (v3.11+). Other `serve` flags follow the same pattern, for example `INFLUXDB3_OBJECT_STORE`, `INFLUXDB3_DATA_DIR`, and `INFLUXDB3_PLUGIN_DIR`.

> **Don't run a bare `serve`.** On a new cluster with no cached license, give the complete start command with `--license-email you@example.com` and `--license-type home` as marked placeholders, and ask the developer for their real email and type before you run it. Never run it with the placeholder email. Without `--license-email`, a non-interactive start fails with `No interactive TTY detected. Cannot prompt for email.` `--object-store memory` can't cache the license, so use a file store.

## Object store and data persistence

`--object-store` (env `INFLUXDB3_OBJECT_STORE`) selects where the catalog and Parquet data live. Core and Enterprise 3.12.3 use local file storage when you omit the store and supply a data directory. For a repeatable local deployment, set `--object-store file --data-dir <path>` explicitly and mount that directory when using a container. Supported backends:

| `--object-store` | Data | When to use |
|---|---|---|
| `file` | On disk under `--data-dir` (Parquet + catalog) | **Local/dev choice.** Persists across restarts when the data directory is retained. Enterprise can reuse its cached license. |
| `s3` / `google` / `azure` | Remote object store | Production and shared/multi-node storage. Each takes its own flags: `--bucket` plus `--aws-access-key-id`, `--aws-secret-access-key` and possibly `--aws-default-region` (s3), `--google-service-account` (google), or `--azure-storage-account` and `--azure-storage-access-key` (azure). See the install docs for each backend. |
| `memory-throttled` | RAM only, with simulated cloud latency | Testing behavior against a slow object store. Same RAM caveats as `memory`. |
| `memory` | **RAM only, nothing on disk** | Brief throwaway tests only. |

> **Warning:** `memory` holds *all* data in RAM — under sustained writes it grows unbounded and can OOM the host, and it won't cache the Enterprise license. For load generation or anything you'll restart, use `file` with a temp `--data-dir` (`rm -rf` it when done).

## Bootstrap: create the operator/admin token

The very first token is created without authentication (this only works once, and only against an instance that has no admin tokens yet).

> **Caution:** until the first admin token exists, the token endpoint accepts unauthenticated requests and the server listens on all interfaces (`--http-bind` defaults to `0.0.0.0:8181`). Create the token before exposing the port. On a reachable network, start with `--http-bind 127.0.0.1:8181` (Docker: publish `-p 127.0.0.1:8181:8181`), create the token, then restart on the address you want. Or start with a preconfigured admin token ([`doc-urls.md` → "Preconfigured admin token"](doc-urls.md)).

For a local shell with the CLI and `jq`, capture the returned token directly. Set the host to the instance you started. Both 3.12.3 CLIs can exit zero after refusing a second bootstrap, so validate the response before exporting the credential.

```bash
export INFLUXDB_HOST=http://127.0.0.1:8181
if new_token=$(influxdb3 create token --admin --host "$INFLUXDB_HOST" --format json |
    jq -er '.token | select(type == "string" and length > 0)') && [ -n "$new_token" ]; then
  export INFLUXDB_ADMIN_TOKEN="$new_token"
else
  printf '%s\n' 'Bootstrap returned no token. Check the target and whether it already has an operator token.' >&2
fi
unset new_token
```

For a container-only CLI, run the same creation command with `docker exec <container> influxdb3`, using the host URL reachable inside that container. Keep the bootstrap result in the operator's [secret store or environment](../../references/credentials.md) and verify it with the authenticated request below.

## Verify it works

```bash
influxdb3 --version
curl -sS -i -H "Authorization: Bearer $INFLUXDB_ADMIN_TOKEN" "$INFLUXDB_HOST/ping"
# expect: HTTP/1.1 200 OK with x-influxdb-build and x-influxdb-version headers
```

If you see `HTTP/1.1 200 OK` with `x-influxdb-build: Core` (or `Enterprise`), you're done.

To tell which edition and version an existing instance runs, use the docs' identify-version pages: https://docs.influxdata.com/influxdb3/core/admin/identify-version/ (same content under `/influxdb3/enterprise/`). [`references/flavor-detection.md`](flavor-detection.md) covers the full procedure.

> **Quirk:** `HEAD /ping` returns 404 — only `GET /ping` works. See [`references/quirks.md` entry 1](quirks.md#1-head-ping-returns-404-only-get-ping-works).

## Where to fetch more

- Official Core docs: https://docs.influxdata.com/influxdb3/core/install/
- Official Enterprise docs: https://docs.influxdata.com/influxdb3/enterprise/install/
- [`references/doc-urls.md`](doc-urls.md) for additional install-related URLs
- Docs are the authority for flags and env vars.
