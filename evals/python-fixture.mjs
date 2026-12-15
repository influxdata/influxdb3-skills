import { spawnSync } from 'node:child_process';

const image = 'influxdb:3.12.3-core';

export function runPythonFixture(driver, payload) {
  const run = spawnSync('docker', ['run', '--rm', '-i', '--pull=never', '--network', 'none',
    '--read-only', '--cap-drop', 'ALL', '--user', '65534:65534', '--security-opt', 'no-new-privileges',
    '--pids-limit', '32', '--cpus', '1', '--memory', '96m', '--entrypoint', '/usr/bin/timeout',
    image, '-k', '1', '5', '/usr/lib/influxdb3/python/bin/python3.13', '-I', '-B', '-c', driver],
  { input: JSON.stringify(payload), encoding: 'utf8', timeout: 30000, maxBuffer: 256 * 1024 });
  if (run.error || [125, 126, 127].includes(run.status)) {
    throw new Error('Cannot run Python fixture. Check Docker and the local ' + image + ' image.');
  }
  return run;
}
