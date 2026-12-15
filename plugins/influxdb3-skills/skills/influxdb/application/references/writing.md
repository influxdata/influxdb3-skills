# Writing data to InfluxDB 3

## Line protocol

Line protocol is a plain-text format: one line per point. Format:

```text
<measurement>,<tag_key>=<tag_value>[,…] <field_key>=<field_value>[,…] [<timestamp>]
```

Example with Unix-second precision (`precision=second` on the v3 HTTP endpoint):

```text
sensor,host=server01,region=us-west temperature=72.4,humidity=45.1 1714400000
```

Spaces separate the three sections. Commas separate tags within section 1 and fields within section 2. The timestamp is optional. Without it, the server assigns the time it received the point, not the time the event happened.

Quoting: string field values are wrapped in double quotes (`status="ok"`), tag values are not. Escape commas, equals, and spaces in tag/field keys and tag values with `\`; escape double quotes and backslashes inside string field values with `\`.

Full spec: see [`references/doc-urls.md` → "Line protocol"](doc-urls.md).

## Batching rule

**Batch up to 10,000 lines or 10 MB per request**, whichever comes first; the docs name this as the optimal batch size. For live streams, also flush on a timer (for example, every second) so points don't wait for a full batch. Avoid one-write-per-point loops; they add a request per point and can exhaust HTTP connections.

For real-time streams in Python, use the client's batching mode ([`references/clients/python.md` → "Automatic batching"](clients/python.md#automatic-batching)). For other clients, build fixed-size batches unless the client's docs describe a batching helper. For bulk loads, split on either threshold. For variable-width records, count the UTF-8 bytes of the serialized lines and their separators. A count-based SDK batch can exceed the byte target even with fewer than 10,000 points.

## Error handling

| Status | Meaning | Retriable? |
|---|---|---|
| 200 / 204 | Success | n/a |
| 400 | Line protocol parse error or schema-type conflict | **No** — fix the rejected lines and resend (see below for which lines) |
| 401 | Auth failed | **No** — fix the token |
| 403 | Token is valid but lacks write permission for the database | **No** — use a token with `write` on that database |
| 404 | Resource not found | **No** — check the endpoint and database name. With default settings, a write to a misspelled database creates it instead of returning 404; see [`references/troubleshooting.md` → "Silent auto-create misroute"](troubleshooting.md#silent-auto-create-misroute) |
| 413 | Payload too large | **No** — reduce batch size |
| 429 | Rate limited | Retry with bounded exponential backoff and jitter |
| 5xx or connection lost after sending | The server may have stored the write | Check the intended database for the submitted events before replay. Resend only events you can identify as missing, using their original timestamps. If delivery is still uncertain, report it and reconcile before retrying. |
| Connection refused before sending | This attempt sent no data | Back off and retry on an ingest node in the same target cluster. |

Before Core and Enterprise 3.10.0, `/api/v2/write` returned 401, not 403, for a valid token that lacks permission.
Handle both codes as "fix the token."

### A 400 can mean a partial write

| Endpoint | One invalid line in a batch |
|---|---|
| `/api/v3/write_lp` (default `accept_partial=true`) | 400; valid lines stored; the body's `data` array lists each rejected line with its `line_number` |
| `/api/v3/write_lp?accept_partial=false` | 400; nothing stored |
| `/api/v2/write`, `/write` | 400; nothing stored |

The v1 compatibility route is `/write`, not `/api/v1/write`.
The 400 message text differs between the docs and some releases.

### Official clients write through `/api/v2/write` by default

| Client | V2 default starting in | Write through `/api/v3/write_lp` instead |
|---|---|---|
| `influxdb3-python` | 0.20.0 | `write_use_v2_api=False` (or `WriteOptions(use_v2_api=False)`) |
| `@influxdata/influxdb3-client` (JavaScript) | 2.3.0 | `useV2Api: false` in `writeOptions` or per-write options |
| `influxdb3-go` | 2.15.0 (2.14.0 defaulted to the V3 endpoint) | `UseV2Api` write option set to `false` |
| `influxdb3-java` | 1.10.0 | `useV2Api` write option set to `false` |
| `InfluxDB3.Client` (C#) | 1.9.0 | `UseV2Api` write option set to `false` |

Python 0.21.0 reads `INFLUX_WRITE_USE_V2_API` with `InfluxDBClient3.from_env()`. JavaScript 2.4.0 reads it with `new InfluxDBClient()`. When constructing either client with explicit connection options, set the write option in the table above.
`no_sync` (`noSync`, `NoSync`) requires the V3 endpoint in every client.
Check the client's README for the exact option syntax in the version the user runs.

### Duplicate tag keys

A point that repeats a tag key, such as `m,t=a,t=a f=1i`, returns 400.
Core and Enterprise reject it in 3.9.8 and later 3.9.x releases, 3.10.3 and later 3.10.x releases, and 3.11.0 and later.
3.10.0 through 3.10.2 still accept it.
Earlier releases accepted the point, and the node then crash-looped on WAL replay.
If the user runs an earlier version, validate tag keys client-side before writing.

### `influxdb3 write` in scripts

`influxdb3 write` prints a throughput report on success (3.10.0+); earlier releases print `success`.
Use the command’s exit status in scripts. On Core and Enterprise 3.12.3, `--quiet` (`-q`) suppresses the success report on stderr. Errors still go to stderr and return a nonzero exit status. A file can span multiple requests: if a later request fails, earlier points may already be stored. Check readback before replaying the file.

For symptom-by-symptom diagnosis, see [`references/troubleshooting.md` → "Write failures"](troubleshooting.md#write-failures).

## Type stickiness

Once a field is a float, you cannot write a string to that same field name later — the schema infers types per-field on first write. To recover, either pick a different field name (`temperature_f` instead of `temperature`) or drop and recreate the table.

Tags are always strings; mixing types into a tag silently coerces to string.

In an existing Enterprise explicit-schema database, undeclared tables and columns are rejected rather than inferred from writes.
Check the schema before retrying a schema-related 400.
Route declaration or schema-mode administration to the [Enterprise database docs](https://docs.influxdata.com/influxdb3/enterprise/admin/databases/) instead of creating declarations in the application's write path or disabling enforcement.

## Maximum timestamp

The [3.12.1 notes](https://docs.influxdata.com/influxdb3/enterprise/release-notes/#v3121) document rejection of timestamps after `2262-04-11T23:39:59.999999999Z`.
Use that upper bound when the application must write to both editions. Core 3.12.3 rejected a timestamp one nanosecond above it. An Enterprise 3.12.3 fixture accepted and returned that point; its upper limit was not established.

## When to use raw HTTP vs the client

The official clients build and escape line protocol and support parameterized queries. Use raw HTTP only when:

- You're in a language without a first-class client.
- You need to integrate with an existing HTTP request pipeline.
- You're benchmarking the wire path.

See [`references/clients/http.md`](clients/http.md).
