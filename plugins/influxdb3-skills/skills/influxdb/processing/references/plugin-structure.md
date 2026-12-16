# Plugin structure

A plugin is a Python module — either a single `.py` file or a directory with `__init__.py` — that defines one of the three entry-point functions (`process_writes`, `process_scheduled_call`, or `process_request`).

## Single-file plugin

The simplest shape. One `.py` file with the entry-point at module level.

```text
plugins-dir/
└── my_plugin.py    # contains process_writes / process_scheduled_call / process_request
```

When creating a trigger, `--path` is the filename:

```bash
influxdb3 create trigger \
  --trigger-spec "every:1m" \
  --path "my_plugin.py" \
  --database "$INFLUXDB_DATABASE" \
  --token "$INFLUXDB_ADMIN_TOKEN" \
  my_trigger
```

When the file lives outside the configured `--plugin-dir`, add `--upload` and pass an absolute path; the file gets uploaded to the server.

```bash
influxdb3 create trigger \
  --trigger-spec "every:1m" \
  --path "/absolute/local/path/my_plugin.py" \
  --upload \
  --database "$INFLUXDB_DATABASE" \
  --token "$INFLUXDB_ADMIN_TOKEN" \
  my_trigger
```

## Multi-file plugin

A directory with an `__init__.py` containing the entry-point. Supporting modules live alongside.

```text
plugins-dir/
└── my_alert/
    ├── __init__.py       # contains the entry-point function (process_writes / etc.)
    ├── processors.py     # supporting module
    └── config.py         # supporting module
```

`__init__.py` imports from siblings using relative imports:

```python
# my_alert/__init__.py
from .processors import process_data
from .config import get_settings

def process_writes(influxdb3_local, table_batches, args=None):
    settings = get_settings(args)
    for batch in table_batches:
        process_data(influxdb3_local, batch, settings)
```

When creating a trigger, `--path` is the directory name (when the plugin already lives in the configured plugin-dir) or the absolute directory path with `--upload` (when uploading from local).

```bash
# Already on server
influxdb3 create trigger \
  --trigger-spec "table:sensors" \
  --path "my_alert" \
  --database "$INFLUXDB_DATABASE" \
  --token "$INFLUXDB_ADMIN_TOKEN" \
  alert_trigger

# Upload from local
influxdb3 create trigger \
  --trigger-spec "table:sensors" \
  --path "/absolute/local/path/my_alert" \
  --upload \
  --database "$INFLUXDB_DATABASE" \
  --token "$INFLUXDB_ADMIN_TOKEN" \
  alert_trigger
```

## When to use which

- **Single-file** — under ~200 lines of plugin logic. Easier to upload and update; no relative-import setup. Default for hello-worlds and quick scripts.
- **Multi-file** — large plugins, plugins with reusable internal modules, or plugins that benefit from a clear separation between trigger-handler logic, processing logic, and config parsing.

## Plugin metadata docstring (informational)

The official plugin library uses a JSON metadata docstring header to declare the plugin's supported trigger types and configurable arguments — this is what the InfluxDB 3 Explorer UI reads to render plugin configuration forms.

For Explorer configuration, use the official [plugin metadata requirements](https://github.com/influxdata/influxdb3_plugins/blob/main/REQUIRED_PLUGIN_METADATA.md).

Our hello-world examples in `examples/` do **not** ship full metadata docstrings — they're minimal by design. If a developer plans to share their plugin via the official library or via Explorer's UI, they should add the metadata docstring per the canonical schema before publishing.

## Plugin configuration via TOML

Trigger arguments reach the plugin as strings (`Mapping[str, str]`).
The engine doesn't load a TOML file named by `config_file_path` or merge it into `args`.
The plugin library's convention is for the plugin to read the file itself:

1. Start the server with the `PLUGIN_DIR` environment variable set to the same directory as `--plugin-dir`.
   `--plugin-dir` tells the server where plugin files are; `PLUGIN_DIR` tells the plugin where its configuration is.
2. Put the TOML file in that directory.
3. Pass its file name with `--trigger-arguments config_file_path=<file>.toml`.
4. In the plugin, resolve the name under `PLUGIN_DIR` and parse it with `tomllib`.

Keep the path inside `PLUGIN_DIR`: reject absolute paths, `..`, and symlinks that resolve outside it.
Keep secrets out of the TOML file and the trigger arguments; trigger arguments are readable in `system.processing_engine_trigger_arguments`.
See the [plugin library's TOML configuration](https://docs.influxdata.com/influxdb3/core/plugins/library/#using-toml-configuration-files).

### Naming convention (recommended)

The InfluxData house style for the official plugin library is:

```text
<plugin_base>_config_<trigger_type>.toml
```

Examples (from `influxdata/influxdb3_plugins/influxdata/basic_transformation/`):

- `basic_transformation_config_scheduler.toml`
- `basic_transformation_config_data_writes.toml`

### Worked example

A scheduled plugin reading a threshold from TOML:

```python
import os
import tomllib

def load_config(influxdb3_local, args):
    plugin_dir = os.environ.get("PLUGIN_DIR")
    name = (args or {}).get("config_file_path")
    if not plugin_dir or not name:
        influxdb3_local.error("set PLUGIN_DIR on the server and pass config_file_path")
        return None
    base = os.path.realpath(plugin_dir)
    path = os.path.realpath(os.path.join(base, name))
    if os.path.commonpath([base, path]) != base:
        influxdb3_local.error("config_file_path must stay inside PLUGIN_DIR")
        return None
    with open(path, "rb") as f:
        return tomllib.load(f)

def process_scheduled_call(influxdb3_local, call_time, args=None):
    config = load_config(influxdb3_local, args)
    if config is None:
        return
    threshold = config["threshold"]
    label = config.get("label", "default")
    influxdb3_local.info(f"[{label}] threshold={threshold}")
```

```toml
# my_plugin_config_scheduler.toml, in PLUGIN_DIR
threshold = 75
label = "demo"
```

```bash
influxdb3 create trigger \
  --database "$INFLUXDB_DATABASE" \
  --path my_plugin.py \
  --trigger-spec "every:1m" \
  --trigger-arguments "config_file_path=my_plugin_config_scheduler.toml" \
  --token "$INFLUXDB_ADMIN_TOKEN" \
  my_plugin_trigger
```

[`examples/toml-config.md`](../examples/toml-config.md) is a runnable version with staging and verification steps.

### Parsing produces native types

An argument stays a string unless the plugin parses it:

| Source | Result | Type |
|---|---|---|
| TOML file: `threshold = 75` | `75` | `int` |
| Inline: `--trigger-arguments threshold=75` | `"75"` | `str` |

Inline numeric arguments need explicit conversion in plugin code.
For more real-world TOML configurations, see the official repo's [`influxdata/` directory](https://github.com/influxdata/influxdb3_plugins/tree/main/influxdata).

## Where to fetch more

[`references/doc-urls.md` → "Plugin library"](doc-urls.md) or the official repo on GitHub.
