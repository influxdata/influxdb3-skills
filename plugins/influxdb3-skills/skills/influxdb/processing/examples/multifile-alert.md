<!-- Built by scripts/sync-example-pages.mjs from examples/processing/multifile_alert. Edit those files, not this page. -->

# Multi-file alert plugin — directory-upload example

`multifile_alert/` is a multi-file plugin. The entry point lives in `__init__.py`; threshold logic lives in `processors.py`; argument parsing lives in `config.py`. Demonstrates:
- directory layout for a multi-file plugin
- relative imports between sibling modules
- the `--upload` flow for an entire directory
- argument parsing with `args` and casting strings to typed values

The plugin watches `sensors_demo` (configurable via `args`) and emits an `alert` measurement when any row's `temp` field exceeds `threshold` (default 75.0).

## Wire it up

```bash
# Assumes INFLUXDB_HOST, INFLUXDB_ADMIN_TOKEN, INFLUXDB_TOKEN, INFLUXDB_DATABASE are set.
# IMPORTANT: --path is the DIRECTORY (the parent containing __init__.py)
influxdb3 create trigger --host "$INFLUXDB_HOST" \
  --database "$INFLUXDB_DATABASE" \
  --token "$INFLUXDB_ADMIN_TOKEN" \
  --trigger-spec "table:sensors_demo" \
  --path "$(pwd)" \
  --upload \
  --trigger-arguments table=sensors_demo,field=temp,threshold=75.0 \
  multifile_alert
```

> The `--path` is the directory containing `__init__.py`; the upload includes all sibling `.py` files.

## Cause it to fire

```bash
NOW=$(date +%s)
# Below threshold — should NOT alert
curl -sS -X POST \
  "$INFLUXDB_HOST/api/v3/write_lp?db=$INFLUXDB_DATABASE&precision=second" \
  -H "Authorization: Bearer $INFLUXDB_TOKEN" \
  --data-binary "sensors_demo,host=server01 temp=70.0 $NOW"
sleep 2
# Above threshold — SHOULD alert
curl -sS -X POST \
  "$INFLUXDB_HOST/api/v3/write_lp?db=$INFLUXDB_DATABASE&precision=second" \
  -H "Authorization: Bearer $INFLUXDB_TOKEN" \
  --data-binary "sensors_demo,host=server01 temp=82.5 $((NOW+1))"
sleep 3
```

Check the logs:

```bash
influxdb3 query --host "$INFLUXDB_HOST" \
  -d "$INFLUXDB_DATABASE" --token "$INFLUXDB_TOKEN" \
  "SELECT event_time, log_level, log_text FROM system.processing_engine_logs WHERE trigger_name='multifile_alert' ORDER BY event_time DESC LIMIT 5"
```

Expected: a `config` line, then an `emitted 1 alert(s) from sensors_demo` line.

```bash
influxdb3 query --host "$INFLUXDB_HOST" \
  -d "$INFLUXDB_DATABASE" --token "$INFLUXDB_TOKEN" \
  "SELECT * FROM alert ORDER BY time DESC LIMIT 5"
```

Expected: at least one alert row with `host=server01`, `field=temp`, `value=82.5`, `threshold=75.0`.

## Cleanup

```bash
influxdb3 delete trigger --host "$INFLUXDB_HOST" \
  --database "$INFLUXDB_DATABASE" \
  --token "$INFLUXDB_ADMIN_TOKEN" \
  --force \
  multifile_alert
```

## Files

Save each block under its file name.

### `__init__.py`

```python
"""Multi-file alert plugin for InfluxDB 3 Processing Engine.

Trigger spec: table:sensors_demo

Watches the sensors_demo table and emits an `alert` measurement when a
configurable temperature threshold is crossed. Demonstrates:
- the multi-file plugin layout (directory with __init__.py)
- relative imports between sibling modules
- args parsing with sane defaults
- table_batches dict access (batch["table_name"], batch["rows"])
- LineBuilder as a runtime global (no import in __init__.py; supporting
  modules likewise rely on the runtime injection)
"""
from .config import AlertConfig
from .processors import emit_alerts


def process_writes(influxdb3_local, table_batches, args=None):
    cfg = AlertConfig.from_args(args)
    influxdb3_local.info(f"alert config: threshold={cfg.threshold} field={cfg.field} table={cfg.table}")

    for batch in table_batches:
        # batch is a dict; access via key, NOT attribute
        if batch["table_name"] != cfg.table:
            continue
        emit_alerts(influxdb3_local, batch, cfg)
```

### `config.py`

```python
"""Argument parsing for the multifile_alert plugin."""
from dataclasses import dataclass


@dataclass(frozen=True)
class AlertConfig:
    table: str
    field: str
    threshold: float

    @classmethod
    def from_args(cls, args):
        """Parse trigger arguments with sane defaults.

        Trigger arguments are always Mapping[str, str]. Cast to the right type here.
        """
        args = args or {}
        return cls(
            table=args.get("table", "sensors_demo"),
            field=args.get("field", "temp"),
            threshold=float(args.get("threshold", "75.0")),
        )
```

### `processors.py`

```python
"""Threshold-checking and alert emission for the multifile_alert plugin.

Note: LineBuilder is a runtime-injected global; it is available without import
when the plugin runs inside the InfluxDB 3 Processing Engine.
"""


def emit_alerts(influxdb3_local, batch, cfg):
    """Walk batch['rows']; emit an alert measurement for each row that crosses cfg.threshold."""
    n_alerts = 0
    table_name = batch["table_name"]
    for row in batch["rows"]:
        value = row.get(cfg.field)
        if value is None:
            continue
        try:
            value_f = float(value)
        except (TypeError, ValueError):
            continue
        if value_f < cfg.threshold:
            continue

        host = row.get("host", "unknown")
        line = (LineBuilder("alert")
                .tag("source_table", table_name)
                .tag("host", str(host))
                .tag("field", cfg.field)
                .float64_field("value", value_f)
                .float64_field("threshold", cfg.threshold))
        influxdb3_local.write_sync(line, no_sync=True)
        n_alerts += 1

    if n_alerts:
        influxdb3_local.info(f"emitted {n_alerts} alert(s) from {table_name}")
```
