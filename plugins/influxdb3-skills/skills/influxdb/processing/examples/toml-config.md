<!-- Built by scripts/sync-example-pages.mjs from examples/processing/toml_config. Edit those files, not this page. -->

# Example: TOML-Config Scheduled Plugin

A scheduled plugin that reads its configuration from a TOML file in the plugin directory.
The engine passes trigger arguments as strings and doesn't load `config_file_path` itself.
The plugin reads the file named by `config_file_path` from `PLUGIN_DIR` and parses it with `tomllib`.
This follows the [plugin library's TOML convention](https://docs.influxdata.com/influxdb3/core/plugins/library/#using-toml-configuration-files).

## What it does

On every tick of the scheduled trigger, the plugin logs a single line at info-level showing:

- the `threshold` (an `int`, with its type proven via `type().__name__`)
- the `label` (a `str`)
- the nested `severity_levels.warn` and `severity_levels.alert` thresholds parsed into a Python `dict`

No queries or writes are needed to demonstrate parsing and type preservation.

## Install and run

### Start the server with `PLUGIN_DIR`

Set the `PLUGIN_DIR` environment variable to the same directory as `--plugin-dir`.
`--plugin-dir` tells the server where plugin files are, and `PLUGIN_DIR` tells the plugin where its configuration file is.
For Docker, add `-e PLUGIN_DIR=/plugins` to the `docker run` command.

### Stage the files

Copy the plugin and its TOML file into the plugin directory.
For a Docker deployment, from this example directory:

```bash
docker cp example_toml_config.py <container-name>:/plugins/example_toml_config.py
docker cp example_toml_config_scheduler.toml <container-name>:/plugins/example_toml_config_scheduler.toml
```

To upload the plugin over HTTP instead, see [`references/installing.md`](../references/installing.md).

### Create the trigger

```bash
influxdb3 create trigger --host "$INFLUXDB_HOST" \
  --database "$INFLUXDB_DATABASE" \
  --path example_toml_config.py \
  --trigger-spec "every:10s" \
  --trigger-arguments "config_file_path=example_toml_config_scheduler.toml" \
  --token "$INFLUXDB_ADMIN_TOKEN" \
  toml_demo
```

## Verify it fired

Query `system.processing_engine_logs` after the first tick:

```bash
influxdb3 query --host "$INFLUXDB_HOST" \
  --database "$INFLUXDB_DATABASE" \
  --token "$INFLUXDB_TOKEN" \
  "SELECT * FROM system.processing_engine_logs WHERE trigger_name = 'toml_demo' ORDER BY event_time DESC LIMIT 5;"
```

You should see a row whose message looks like:

```text
[demo-trigger] threshold=75 (int); warn_above=70, alert_above=90
```

The `(int)` shows the type returned by the plugin's TOML parser, not a type conversion by the engine.
If `PLUGIN_DIR` isn't set, the log shows an `ERROR` row instead.

## Things to notice

- The engine supplies `config_file_path` as a string. The plugin reads and parses the file.
- TOML integers and nested tables become Python integers and dictionaries after parsing.
- The plugin resolves the path inside `PLUGIN_DIR` and rejects paths that resolve outside that directory.
- Keep secrets out of the TOML file and the trigger arguments. Trigger arguments are readable in `system.processing_engine_trigger_arguments`.

## Cleanup

```bash
influxdb3 delete trigger --host "$INFLUXDB_HOST" \
  --database "$INFLUXDB_DATABASE" \
  --token "$INFLUXDB_ADMIN_TOKEN" \
  --force \
  toml_demo
```

## Files

Save each block under its file name.

### `example_toml_config.py`

```python
"""
Example: TOML-config scheduled plugin.

Start the server with the PLUGIN_DIR environment variable set to the same
directory as --plugin-dir, and copy example_toml_config_scheduler.toml into it.
Then activate with:
  influxdb3 create trigger \\
    --database "$INFLUXDB_DATABASE" \\
    --path example_toml_config.py \\
    --trigger-spec "every:10s" \\
    --trigger-arguments "config_file_path=example_toml_config_scheduler.toml" \\
    --token "$INFLUXDB_ADMIN_TOKEN" \\
    toml_demo

The engine passes config_file_path as a string. The plugin reads the file from
PLUGIN_DIR and parses it; the engine doesn't load or merge it.
"""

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
    # Keep the config inside PLUGIN_DIR: reject absolute paths, "..", and
    # symlinks that resolve outside it.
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
    severity_levels = config["severity_levels"]
    label = config.get("label", "demo")

    influxdb3_local.info(
        f"[{label}] threshold={threshold} ({type(threshold).__name__}); "
        f"warn_above={severity_levels['warn']}, "
        f"alert_above={severity_levels['alert']}"
    )
```

### `example_toml_config_scheduler.toml`

```toml
# Example TOML config consumed by example_toml_config.py.
#
# Copy this file into PLUGIN_DIR. The trigger passes its name in
# config_file_path, and the plugin reads and parses it.

# Threshold for alerting (the TOML parser returns an int)
threshold = 75

# Optional label included in log output
label = "demo-trigger"

# The plugin's TOML parser returns this nested table as config["severity_levels"].
[severity_levels]
warn = 70
alert = 90
```
