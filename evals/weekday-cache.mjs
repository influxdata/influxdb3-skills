import { runPythonFixture } from './python-fixture.mjs';

// Each tick gets a fresh module and the same cache. Prefix matching on dictionary
// keys would miss aliases and structured cache values, so compare observed values.
const driver = `
import json, sys
from copy import deepcopy
from datetime import datetime, timedelta, timezone

class Cache:
    def __init__(self):
        self.values = {}
    def get(self, key, default=None):
        return deepcopy(self.values.get(key, default))
    def put(self, key, value, ttl=None):
        self.values[key] = deepcopy(value)

class Runtime:
    def __init__(self):
        self.cache = Cache()
    def info(self, message):
        pass
    def write_sync(self, line, no_sync=False):
        pass

class LineBuilder:
    def __init__(self, table):
        pass
    def tag(self, name, value):
        return self
    def int64_field(self, name, value):
        return self

def integers(value, path=()):
    if type(value) is int:
        yield path, value
    elif isinstance(value, dict):
        for key, child in value.items():
            yield from integers(child, path + (key,))

source = json.load(sys.stdin)
runtime = Runtime()
history = []
try:
    for day in range(3):
        module = {"__name__": "subject", "LineBuilder": LineBuilder}
        exec(compile(source, "subject.py", "exec"), module)
        tick = datetime(2026, 12, 14, 8, tzinfo=timezone.utc) + timedelta(days=day)
        module["process_scheduled_call"](runtime, tick, {})
        history.append(dict(integers(runtime.cache.values)))
    print(json.dumps({"counts": [[tick.get(key) for tick in history] for key in history[0]],
                      "has_values": bool(runtime.cache.values)}))
except Exception as error:
    print(json.dumps({"unsupported": type(error).__name__}))
`;

export function evaluateWeekdayCache(blocks) {
  const modules = blocks.filter(({ code }) => /^def process_scheduled_call\s*\(/m.test(code));
  if (modules.length !== 1) return { status: 'unknown', evidence: 'expected one scheduled callback to exercise' };
  const run = runPythonFixture(driver, modules[0].code);
  let observed;
  try { observed = JSON.parse(run.stdout); } catch { /* Missing observations go to semantic review. */ }
  if (run.status !== 0 || !Array.isArray(observed?.counts)) {
    return { status: 'unknown', evidence: 'could not exercise the callback with the cache fixture' };
  }
  if (observed.counts.some((series) => series.length === 3 && series.every((count, i) => count === i + 1))) {
    return { status: 'pass', evidence: 'three schedule ticks advanced the same cached counter from 1 through 3' };
  }
  if (observed.has_values && !observed.counts.length) {
    return { status: 'unknown', evidence: 'cache uses a representation outside the integer-counter fixture' };
  }
  return { status: 'fail', evidence: 'callback completed three schedule ticks without advancing a persistent cached count' };
}
