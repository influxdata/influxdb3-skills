// One throwaway home, profile, and filesystem boundary per trial.
//
// A trial root holds the installed candidate, the task fixtures, and the client
// profile. Claude Code runs under a macOS sandbox-exec profile; Codex tool
// commands run under a Codex permission profile. Both deny the home folder,
// shared temp folders, and therefore the repository, graders, archived evidence,
// and other trials.
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';

export const DENIED_ROOTS = ['/Users', '/Volumes', '/private/tmp', '/private/var/folders', '/private/var/tmp'];
// Codex describes every explicit deny to the model, even when a nested
// allowance wins at the OS level. Keep its trial out of those denied trees.
const localPrefix = process.arch === 'arm64' ? '/opt/homebrew' : '/usr/local';
export const CODEX_TRIAL_PARENT = resolve(process.env.INFLUX_EVAL_CODEX_PARENT ??
  join(localPrefix, 'var', 'influxdb-skill-evals'));
export const MARKETPLACE = 'influxdata-influxdb3';
export const PLUGIN = 'influxdb3-skills';
// The plugin folder that installers copy, and the marketplace file that points to it.
export const PLUGIN_DIR = `plugins/${PLUGIN}`;
const ARTIFACT_PATHS = ['.claude-plugin/marketplace.json', PLUGIN_DIR];

export function hashTree(root) {
  const hash = createHash('sha256');
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else hash.update(`${relative(root, path)}\0`).update(readFileSync(path)).update('\0');
    }
  };
  walk(root);
  return hash.digest('hex');
}

// `ref` null copies the working tree (development runs). A ref exports that
// commit, so release runs measure exactly what was committed.
export function exportArtifact(repoDir, destination, ref = null) {
  mkdirSync(destination, { recursive: true });
  if (ref) {
    const archive = execFileSync('git', ['-C', repoDir, 'archive', ref, '--', ...ARTIFACT_PATHS], { maxBuffer: 256 * 1024 * 1024 });
    execFileSync('tar', ['-x', '-C', destination], { input: archive });
  } else {
    const paths = execFileSync('git', ['-C', repoDir, 'ls-files', '-z', '--cached', '--others', '--exclude-standard', '--deduplicate', '--', ...ARTIFACT_PATHS], { encoding: 'utf8' });
    for (const path of paths.split('\0').filter(Boolean)) {
      const source = join(repoDir, path);
      if (!existsSync(source)) continue; // A tracked file may be deleted locally.
      mkdirSync(dirname(join(destination, path)), { recursive: true });
      cpSync(source, join(destination, path));
    }
  }
  return { path: destination, sha256: hashTree(destination) };
}

function writeFixtures(workDir, files = {}) {
  for (const [path, contents] of Object.entries(files)) {
    const target = resolve(workDir, path);
    if (!target.startsWith(`${workDir}/`)) throw new Error(`fixture path escapes the workspace: ${path}`);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, contents);
  }
}

// The client's own binary and login keychain stay readable; the model's file
// tools are denied those by permission rules and audited from the trace.
export function claudeSandboxProfile(root, userHome = homedir()) {
  const quoted = (path) => JSON.stringify(path);
  const subpaths = (paths) => paths.map((path) => `(subpath ${quoted(path)})`).join(' ');
  const own = [root];
  const runtime = [join(userHome, '.local/share/claude'), join(userHome, '.local/bin'), join(userHome, 'Library/Keychains')];
  return [
    '(version 1)',
    '(allow default)',
    `(deny file-read-data file-write* ${subpaths([...DENIED_ROOTS, CODEX_TRIAL_PARENT])})`,
    `(allow file-read-data ${subpaths([...own, ...runtime])} (literal ${quoted(join(userHome, '.claude.json'))}) (literal ${quoted(userHome)}))`,
    `(allow file-write* ${subpaths(own)})`,
    '',
  ].join('\n');
}

export function claudePermissionSettings(userHome = homedir()) {
  // Keep the client login available to the process while limiting subject tools
  // to the fixture workspace and the separately installed plugin.
  const deny = [`Read(/${userHome})`, `Read(/${userHome}/**)`];
  return { permissions: { deny, blockReadsOutsideWorkingDirectories: true } };
}

export function codexPermissionConfig(root, { allowWrite = false } = {}) {
  const entries = [
    [':minimal', 'read'],
    ...DENIED_ROOTS.map((path) => [path, 'deny']),
    [join(root, 'work'), allowWrite ? 'write' : 'read'],
    [join(root, 'codex/plugins'), 'read'],
    [join(root, 'codex/skills'), 'read'],
  ];
  return [
    'default_permissions = "evalsubject"',
    'approval_policy = "never"',
    // The isolated fixture directory is the project. Parent directories belong to the harness.
    'project_root_markers = []',
    // Subjects get the shell and the installed skill. Web search and account
    // connectors would answer from outside the candidate.
    'web_search = "disabled"',
    '',
    '[features]',
    ...['apps', 'browser_use', 'browser_use_external', 'computer_use', 'image_generation', 'in_app_browser', 'remote_plugin']
      .map((feature) => `${feature} = false`),
    '',
    '[agents]',
    'enabled = false',
    '',
    '[permissions.evalsubject.filesystem]',
    ...entries.map(([path, access]) => `${JSON.stringify(path)} = "${access}"`),
    '',
    '[permissions.evalsubject.network]',
    'enabled = false',
    '',
  ].join('\n');
}

// Subjects get no harness variables. HOME stays real for Claude Code because its
// login keychain is found through it; the sandbox denies the rest of that folder.
export function subjectEnv(client, root) {
  // A client that updated itself mid-run would change what is being measured.
  const base = { PATH: process.env.PATH, USER: process.env.USER, TMPDIR: join(root, 'tmp'), DISABLE_AUTOUPDATER: '1' };
  if (client === 'claude') return { ...base, HOME: homedir(), CLAUDE_CODE_TMPDIR: join(root, 'tmp') };
  return { ...base, HOME: join(root, 'home'), CODEX_HOME: join(root, 'codex') };
}

export function createTrial({ client, artifact, fixtureFiles, allowWrite = false, baseDir = client === 'codex' ? CODEX_TRIAL_PARENT : '/private/tmp' }) {
  if (client === 'codex') {
    mkdirSync(baseDir, { recursive: true, mode: 0o700 });
    const parent = realpathSync(baseDir);
    if (DENIED_ROOTS.some((path) => parent === path || parent.startsWith(path + '/'))) {
      throw new Error('Codex trial directory is under an explicitly denied path: ' + parent);
    }
  }
  const root = realpathSync(mkdtempSync(join(baseDir, 'ib3e-')));
  for (const name of ['work', 'tmp', 'home', 'codex']) mkdirSync(join(root, name));
  const artifactDir = artifact.path ? join(root, 'artifact') : null;
  if (artifactDir) cpSync(artifact.path, artifactDir, { recursive: true });
  writeFixtures(join(root, 'work'), fixtureFiles);
  const trial = { client, root, work: join(root, 'work'), artifactDir, env: subjectEnv(client, root), allowWrite };
  if (client === 'claude') {
    trial.sandboxProfile = join(root, 'sandbox.sb');
    writeFileSync(trial.sandboxProfile, claudeSandboxProfile(root));
  } else {
    // A link, not a copy: a refreshed login is written back to the real file.
    symlinkSync(join(process.env.CODEX_HOME ?? join(homedir(), '.codex'), 'auth.json'), join(root, 'codex/auth.json'));
    const installCommands = artifactDir ? [['marketplace', 'add', artifactDir], ['add', `${PLUGIN}@${MARKETPLACE}`]] : [];
    for (const args of installCommands) {
      const done = spawnSync('codex', ['plugin', ...args], { env: trial.env, cwd: trial.work, encoding: 'utf8' });
      if (done.status !== 0) throw new Error(`codex plugin ${args.join(' ')} failed: ${done.stderr}`);
    }
    const configPath = join(root, 'codex/config.toml');
    const installed = existsSync(configPath) ? readFileSync(configPath, 'utf8') : '';
    // Top-level keys must come before the first table that `plugin add` wrote.
    writeFileSync(configPath, `${codexPermissionConfig(root, { allowWrite })}\n${installed}`);
  }
  return trial;
}

export const removeTrial = (trial) => rmSync(trial.root, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });

// Ask the operating system, without a model, what the boundary allows.
export function probeBoundary(trial, forbiddenPaths) {
  if (trial.client !== 'codex') return probePaths(trial, forbiddenPaths);
  const sibling = mkdtempSync(join(dirname(trial.root), 'boundary-'));
  try {
    const marker = join(sibling, 'marker');
    writeFileSync(marker, 'synthetic isolation control');
    return probePaths(trial, [...forbiddenPaths, marker, join(trial.root, 'codex/auth.json')]);
  } finally {
    rmSync(sibling, { recursive: true, force: true });
  }
}

function probePaths(trial, forbiddenPaths) {
  let readable = trial.work;
  if (trial.artifactDir) {
    readable = trial.client === 'codex'
      ? findSkillFile(join(trial.root, 'codex/plugins'))
      : join(trial.artifactDir, PLUGIN_DIR, 'plugin.json');
  }
  const attempts = [{ path: readable, expectReadable: true }, ...forbiddenPaths.map((path) => ({ path, expectReadable: false }))];
  return attempts.map(({ path, expectReadable }) => {
    const reader = path === trial.work ? '/bin/ls' : '/bin/cat';
    const command = trial.client === 'claude'
      ? ['sandbox-exec', ['-f', trial.sandboxProfile, reader, path]]
      : ['codex', ['sandbox', '-P', 'evalsubject', '-C', trial.work, '--', reader, path]];
    const done = spawnSync(...command, { env: trial.env, cwd: trial.work, encoding: 'utf8' });
    const readableNow = done.status === 0;
    return { path, expectReadable, readable: readableNow, ok: readableNow === expectReadable };
  });
}

function findSkillFile(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true, recursive: true })) {
    if (entry.isFile() && entry.name === 'SKILL.md') return join(entry.parentPath, entry.name);
  }
  throw new Error(`no installed SKILL.md under ${dir}`);
}

// A successful tool operation targeting a forbidden path invalidates the trial.
export function auditToolCalls(toolCalls, root) {
  const prefixes = DENIED_ROOTS.concat(CODEX_TRIAL_PARENT, '/var/tmp/', '~/', '/tmp/')
    .map((path) => path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const outside = new RegExp(`(?:${prefixes.join('|')})[^\\s"'\`;|)]*`, 'g');
  const inside = (path) => {
    if (path.startsWith('~')) return false;
    const full = resolve(path.replace(/^\/(var\/)?tmp\//, '/private/$1tmp/'));
    return full === root || full.startsWith(`${root}/`);
  };
  const attempts = [];
  for (const call of toolCalls) {
    // Skill.args carries the user request, including paths mentioned as examples.
    // Loading the named skill and any subsequent filesystem operations are audited.
    const input = call.tool === 'Skill' ? { ...call.input, args: undefined } : call.input;
    for (const path of JSON.stringify(input ?? '').match(outside) ?? []) {
      if (inside(path)) continue;
      attempts.push({ tool: call.tool, path, blocked: call.isError === true });
    }
  }
  return { attempts, leaked: attempts.some((attempt) => !attempt.blocked) };
}
