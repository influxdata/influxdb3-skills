# State and Cache

Plugins are stateless by default — each invocation starts fresh. To persist values across executions, use the in-memory `Cache` exposed via `influxdb3_local.cache`.

The `Cache` API itself is documented in [`references/runtime-api.md`](runtime-api.md). This page covers the patterns and gotchas.

## Two namespaces

| Namespace | Scope | Best for |
|---|---|---|
| **Trigger-local** *(default)* | Isolated to the current trigger; other triggers cannot read or write. | Plugin-internal state — counters, last-run timestamps, intermediate computations. |
| **Global** *(`use_global=True`)* | Shared across every trigger in the process. | Configuration, lookup tables, service handles intentionally shared. |

**Default to trigger-local.** Reach for global only when you have a deliberate reason to share state across plugins.

## Cache lifecycle

- The cache lives in process memory.
- It's **cleared on server restart**. Plugins must handle the cache-cold case (e.g., `cache.get(k, default=...)`).
- TTL is per-key, in seconds. `None` (the default) means no expiry in production caches; in `influxdb3 test ...` simulations, unset TTL defaults to 30 minutes.

## Common patterns

### Counter

Track how often the plugin has fired. Trigger-local — each trigger has its own counter.

```python
def process_scheduled_call(influxdb3_local, call_time, args=None):
    n = influxdb3_local.cache.get("count", default=0)
    n += 1
    influxdb3_local.cache.put("count", n)
    influxdb3_local.info(f"Plugin run #{n}")
```

### Cached external API response with TTL

Avoid hammering an external service when its data changes slowly.

```python
def process_scheduled_call(influxdb3_local, call_time, args=None):
    rates = influxdb3_local.cache.get("exchange_rates")
    if rates is None:
        import json
        from urllib.request import urlopen

        with urlopen("https://api.example.com/rates", timeout=5) as response:
            rates = json.load(response)
        influxdb3_local.cache.put("exchange_rates", rates, ttl=300)  # 5 min
    # ... use rates
```

### Computed lookup table

A scheduled trigger refreshes a lookup table for readers in the same server process. Until its first successful refresh, the reader below returns `unknown`. When customers have multiple observations, select the latest tier by event time.

```python
# Refresher — schedule trigger every:1h, refreshes the global lookup
def process_scheduled_call(influxdb3_local, call_time, args=None):
    rows = influxdb3_local.query("""
        SELECT customer_id, tier FROM (
            SELECT customer_id, tier,
                   ROW_NUMBER() OVER (PARTITION BY customer_id ORDER BY time DESC) AS position
            FROM customers
        ) WHERE position = 1
    """)
    table = {r["customer_id"]: r["tier"] for r in rows}
    influxdb3_local.cache.put("customer_tiers", table, use_global=True)

# Reader — WAL trigger on writes; reads the global lookup
def process_writes(influxdb3_local, table_batches, args=None):
    tiers = influxdb3_local.cache.get("customer_tiers", default={}, use_global=True)
    for batch in table_batches:
        for row in batch["rows"]:
            tier = tiers.get(row.get("customer_id"), "unknown")
            # ... use tier
```

### Last-seen timestamp

Use this timestamp shortcut only for one serial input stream with unique event times that increase across batches. Late events and distinct events sharing a timestamp can be skipped. When every event matters, track a stable event ID and make processing idempotent; a restart clears the in-memory timestamp.

```python
def process_writes(influxdb3_local, table_batches, args=None):
    last_ts = influxdb3_local.cache.get("last_processed_ns")
    new_max = last_ts
    for batch in table_batches:
        for row in batch["rows"]:
            ts = row["time"]
            if last_ts is not None and ts <= last_ts:
                continue
            # ... process row
            if new_max is None or ts > new_max:
                new_max = ts
    if new_max is not None:
        influxdb3_local.cache.put("last_processed_ns", new_max)
```

## Concurrency

If the trigger runs asynchronously (`--run-asynchronous`), multiple invocations of the same plugin can read and write the same cache key concurrently. There's no cross-invocation lock.

Two ways to handle this:
- **Tolerate lost updates.** Increment-by-1 patterns can lose updates under concurrent writes; design state so a lost update isn't catastrophic.
- **Single-writer pattern.** Use one synchronously running trigger as the only writer for that cache key. Other triggers can read a shared value. An asynchronous schedule can overlap its own previous invocation.

## When NOT to use the cache

- For data you need across server restarts → write to a database measurement instead. The `Cache` is volatile.
- For very large datasets → it lives in process memory. Watch your memory footprint when caching MB-scale objects.
- Keep credentials out of cache entries. Trigger arguments are visible in `system.processing_engine_trigger_arguments`. For an outbound call that needs a key, follow the [credential guidance](plugin-code-safety.md#3-never-read-log-or-return-secrets).

## Where to fetch more

[`references/runtime-api.md`](runtime-api.md) for the `Cache` method signatures.
[`references/doc-urls.md` → "Extend plugins"](doc-urls.md) for the upstream cache documentation.
