# Plugin Python Dependencies

## The embedded venv rule (most important)

When the InfluxDB 3 server is started with `--plugin-dir`, it creates a Python virtual environment at `<PLUGIN_DIR>/.venv` using the **bundled Python interpreter** that ships with the `influxdb3` binary. Plugins run inside *that* venv.

Packages installed with the host's `pip`, or into any other venv, aren't visible to plugins: the plugin raises `ImportError` even though `pip install <pkg>` succeeded on the host.
Install into the embedded venv with `influxdb3 install package` (below).

Don't point plugins at a venv built from your system Python. The bundled Python and your system Python may differ in version and ABI, and the runtime will fail with cryptic import errors.

For a custom environment, create it from the bundled interpreter. With server-managed packages, select it at startup using `--virtual-env-location <new-venv>`:

```bash
<PLUGIN_DIR>/.venv/bin/python -m venv <new-venv>
```

With package management disabled on 3.12.3, set `VIRTUAL_ENV` in the server process to the prepared environment’s path. Verify the dependency by importing it from a trigger. The CLI flag alone left the dependency unavailable in this mode.

## Install a Python package into the plugin venv

CLI (preferred):

```bash
influxdb3 install package --host "$INFLUXDB_HOST" pandas --token "$INFLUXDB_ADMIN_TOKEN"
influxdb3 install package --host "$INFLUXDB_HOST" requests numpy --token "$INFLUXDB_ADMIN_TOKEN"  # multiple at once
```

The package lands in `<PLUGIN_DIR>/.venv`, the venv the plugins run in. Don't create a separate venv with system Python (`python -m venv`) for plugins.

From inside Docker, use a server address reachable from that container:

```bash
docker exec -it <container_name> influxdb3 install package --host "$CONTAINER_INFLUXDB_HOST" pandas --token "$INFLUXDB_ADMIN_TOKEN"
```

HTTP API:

```bash
curl -X POST "$INFLUXDB_HOST/api/v3/configure/plugin_environment/install_packages" \
  --header "Authorization: Bearer $INFLUXDB_ADMIN_TOKEN" \
  --header "Content-Type: application/json" \
  --data '{"packages": ["pandas", "requests", "numpy"]}'
```

The HTTP variant requires an admin token.

Do not treat a successful HTTP status alone as proof that a package installed.
Check the installation output and verify that the plugin can import the dependency.

> **`install package` is a supply-chain trust boundary.** Package names go to `pip` against public PyPI with **no typosquat protection** — a misspelled or look-alike name (`reqeusts`, `panndas`) installs and then becomes importable by unsandboxed plugin code ([`references/plugin-code-safety.md`](plugin-code-safety.md)). Extra arguments are passed to `pip` verbatim, so a stray `--index-url http://example.com/…` or `--extra-index-url` redirects where packages come from. Install only names you've verified, pin versions (`pandas==2.2.2`), and prefer a vetted internal index; in locked-down deployments, block installation with the flag for your server version (below).

## When the plugin imports a package

In plugin code, `import` works just like in any Python script:

```python
import pandas as pd
import requests

def process_scheduled_call(influxdb3_local, call_time, args=None):
    rows = influxdb3_local.query("SELECT * FROM sensors WHERE time > now() - INTERVAL '1 hour'")
    df = pd.DataFrame(rows)
    influxdb3_local.info(f"DataFrame shape: {df.shape}")
```

The package must already be installed in the plugin venv before the trigger fires. If not, the plugin will raise `ImportError` and (depending on `--error-behavior`) be logged, retried, or disabled.

## Air-gapped / locked-down environments

This skill doesn't cover full air-gapped setup: offline mirrors, custom plugin repos, or offline `pip` installs.
Say so first, and link https://docs.influxdata.com/influxdb3/core/plugins/ → "Disable package installation for secure environments" (use `enterprise` in the path for InfluxDB 3 Enterprise).
Then give only the flag table below and the pre-install rule.
Don't write virtual-environment, wheelhouse, or offline `pip` steps.

The flag that blocks runtime package installation depends on the server version.
Check that the user's binary accepts the flag (`influxdb3 serve --help` lists it) before you generate a start command.

| Server version | Flag | Behavior |
|---|---|---|
| 3.11.0+ | `--disable-package-management` (env `INFLUXDB3_DISABLE_PACKAGE_MANAGEMENT`) | The server never creates or changes a virtual environment and never runs `pip`. Package-install API calls are rejected. You manage the virtual environment yourself and point the server at it with `VIRTUAL_ENV`. Takes precedence over `--package-manager`. |
| 3.10.x | `--package-manager disabled` | `--package-manager` is deprecated (3.10+), and the server prints a deprecation warning. `disabled` still blocks package-install API calls. |
| Earlier than 3.10 | `--package-manager disabled` | Blocks package-install API calls. |

The 3.11.0 release notes add `--disable-package-management`, but the reference docs don't describe it yet.
The behavior in the first row comes from the 3.11.5 `--help` text.

```bash
influxdb3 serve \
  --node-id node0 \
  --object-store file \
  --data-dir ~/.influxdb3 \
  --plugin-dir ~/.plugins \
  --disable-package-management
```

`pip` is always the package installer, and `uv` isn't used (3.10+).

When package installation is blocked:
- Existing pre-installed packages still work.
- The Processing Engine still runs triggers normally.
- New `influxdb3 install package` calls and the HTTP install endpoint are rejected.

**Pre-install everything you need before you block installation.** This pattern is for compliance environments that prohibit runtime package installation.

## Where to fetch more

[`references/doc-urls.md` → "Processing engine and Python plugins"](doc-urls.md) → "Manage plugin dependencies" section.
