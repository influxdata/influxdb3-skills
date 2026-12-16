# Python Client (`influxdb3-python`)

## Install

```bash
pip install influxdb3-python python-dotenv
```

## Construct the client

```python
from dotenv import load_dotenv
import os
from influxdb_client_3 import InfluxDBClient3

load_dotenv()
client = InfluxDBClient3(
    host=os.environ["INFLUXDB_HOST"],
    token=os.environ["INFLUXDB_TOKEN"],
    database=os.environ["INFLUXDB_DATABASE"],
)
```

## Write a batch (line protocol)

For a historical backfill, read the timestamp units from the input and pass the matching precision to each write, for example `client.write(record=points, write_precision="s")` for Unix seconds. Send the original event timestamps in [bounded batches](../writing.md#batching-rule).

This example generates one reading per second. In an application, use each reading's recorded event time.

```python
from time import time_ns
from influxdb_client_3 import Point

first_reading_ns = time_ns() - 1000 * 1_000_000_000
points = [
    Point("sensor")
        .time(first_reading_ns + i * 1_000_000_000)
        .tag("host", "server01")
        .tag("region", "us-west")
        .field("temperature", 72.4)
        .field("humidity", 45.1)
    for i in range(1000)
]
client.write(record=points)
```

To write through `/api/v3/write_lp` (partial writes, `no_sync`), pass `write_use_v2_api=False`.

## Automatic batching

For high throughput, let the client batch in the background. Build a `WriteOptions` instance and pass it through the `write_client_options()` helper:

```python
from influxdb_client_3 import InfluxDBClient3, WriteOptions, write_client_options

write_options = WriteOptions(
    batch_size=1_000,       # write when this many points are queued
    flush_interval=1_000,   # or after this many milliseconds, whichever comes first
    max_retries=5,          # retries for retriable failures
    retry_interval=5_000,
    max_retry_delay=30_000,
    exponential_base=2,
)
wco = write_client_options(
    write_options=write_options,
    success_callback=lambda conf, data: None,
    error_callback=lambda conf, data, exc: print(f"write failed: {exc}"),
    retry_callback=lambda conf, data, exc: print(f"retrying: {exc}"),
)

with InfluxDBClient3(
    host=os.environ["INFLUXDB_HOST"],
    token=os.environ["INFLUXDB_TOKEN"],
    database=os.environ["INFLUXDB_DATABASE"],
    write_client_options=wco,
) as client:
    client.write(record=points)
```

- `WriteOptions()` defaults to batching mode with `batch_size=1_000` and `flush_interval=1_000`.
- `batch_size` counts points. For wide records, size batches using the [line-protocol byte target](../writing.md#batching-rule).
- Retry settings live on `WriteOptions`; there's no separate retry API.
- In batching mode, a failed batch doesn't raise from `write()`; it goes to `error_callback`.
- Don't pass `write_options=` to `InfluxDBClient3` directly, and don't put `batch_size` in `write_client_options()`. The client ignores both, so the code doesn't batch.

## Parameterized SQL query

```python
result = client.query(
    query="SELECT host, temperature FROM sensor WHERE host = $host LIMIT 10",
    query_parameters={"host": user_supplied_host},  # never f-string user input
)
for row in result.to_pylist():
    print(row)
```

> The keyword for parameters is `query_parameters`, not `parameters`.

## Error handling

For synchronous writes, the client raises an `InfluxDBError` on an HTTP error. This example retries a rate-limited request up to twice. Other errors propagate to the caller. For a 5xx or lost response, [check which events landed](../writing.md#error-handling) before resending.

```python
import random
import time

from influxdb_client_3 import InfluxDBError

for attempt in range(3):
    try:
        client.write(record=points)
        break
    except InfluxDBError as exc:
        if getattr(exc.response, "status", None) != 429 or attempt == 2:
            raise
        time.sleep(random.uniform(0, 2**attempt))
```

## Where to fetch more

[`references/doc-urls.md` → "Python"](../doc-urls.md).
