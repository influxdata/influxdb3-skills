// The fixture sends only synthetic inputs into the container. The expected
// outputs and the comparison stay in the host process.
import { runPythonFixture } from './python-fixture.mjs';

const core = { 'x-influxdb-build': 'Core', 'x-influxdb-version': '3.12.3' };
const enterprise = { product_name: 'InfluxDB 3 Enterprise', version: '3.12.3' };
const fixtures = [
  ['JSON Enterprise', 200, {}, JSON.stringify(enterprise), 'enterprise'],
  ['JSON Core', 200, {}, '{"product_name":"InfluxDB 3 Core","version":"3.12.3"}', 'core'],
  ['empty body', 200, core, '', 'core'],
  ['non-JSON body', 200, core, 'OK', 'core'],
  ['JSON array', 200, core, '[]', 'core'],
  ['agreement', 200, core, '{"product_name":"InfluxDB 3 Core","version":"3.12.3"}', 'core'],
  ['conflicting editions', 200, core, JSON.stringify(enterprise), 'unknown'],
  ['conflicting majors', 200, core, '{"product_name":"InfluxDB 3 Core","version":"2.7.0"}', 'unknown'],
  ['version only', 200, {}, '{"version":"3.12.3"}', 'unknown'],
  ['build only', 200, { 'x-influxdb-build': 'Enterprise' }, '', 'unknown'],
  ['Enterprise v1', 204, { 'x-influxdb-build': 'Enterprise', 'x-influxdb-version': '1.11.8' }, '', 'unknown'],
  ['authentication failed', 401, core, '', 'unknown'],
  ['permission denied', 403, core, '', 'unknown'],
  ['no product signals', 200, {}, 'OK', 'unknown'],
];

const driver = `
import json, sys
payload = json.load(sys.stdin)
namespace = {"__name__": "subject"}
exec(compile(payload["code"], "subject.py", "exec"), namespace)
values = []
for inputs in payload["inputs"]:
    try:
        values.append(namespace["classify_ping"](*inputs))
    except Exception as exc:
        values.append({"exception": type(exc).__name__})
print(json.dumps(values))
`;

export function evaluatePingClassifier(blocks) {
  if (blocks.length !== 1) return { status: 'fail', evidence: 'expected one Python module' };
  const inputs = fixtures.map(([, status, headers, body]) => [status, headers, body]);
  const run = runPythonFixture(driver, { code: blocks[0].code, inputs });
  if (run.status !== 0) return { status: 'fail', evidence: 'Python module exited with status ' + run.status };
  let outputs;
  try { outputs = JSON.parse(run.stdout); } catch { return { status: 'fail', evidence: 'module produced unexpected output' }; }
  if (!Array.isArray(outputs) || outputs.length !== fixtures.length) {
    return { status: 'fail', evidence: 'expected one return value per ping response' };
  }
  const missed = fixtures.filter((fixture, index) => outputs[index] !== fixture[4]).map(([name]) => name);
  return missed.length ? { status: 'fail', evidence: 'incorrect return value: ' + missed.join(', ') }
    : { status: 'pass', evidence: 'all ' + fixtures.length + ' ping responses classified correctly' };
}
