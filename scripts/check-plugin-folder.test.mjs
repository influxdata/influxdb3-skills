import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { checkPluginFolder, markdownProblems, mcpProblems, PLUGIN_DIR } from './check-plugin-folder.mjs';

const manifest = { name: 'influxdb3-skills', version: '1.0.0', description: 'd', license: 'MIT' };
const readme = `${'word '.repeat(40)}\n`;

function fixture(t, files = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'plugin-folder-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const all = {
    '.claude-plugin/marketplace.json': JSON.stringify({ plugins: [{ name: 'influxdb3-skills', source: `./${PLUGIN_DIR}` }] }),
    [`${PLUGIN_DIR}/plugin.json`]: JSON.stringify(manifest),
    [`${PLUGIN_DIR}/.claude-plugin/plugin.json`]: JSON.stringify(manifest),
    [`${PLUGIN_DIR}/README.md`]: readme,
    [`${PLUGIN_DIR}/skills/a/SKILL.md`]: 'Run this:\n\n```sh\ncurl -s http://localhost\n```\n',
    ...files,
  };
  for (const [path, value] of Object.entries(all)) {
    if (value === null) continue;
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), value);
  }
  spawnSync('git', ['init', '-q'], { cwd: dir });
  return dir;
}

test('a plugin folder of Markdown, JSON and images passes', (t) => {
  assert.deepEqual(checkPluginFolder(fixture(t, { [`${PLUGIN_DIR}/.claude-plugin/icon.png`]: 'png' })), []);
});

test('code files, shebangs and code outside fences fail with their paths', (t) => {
  const failures = checkPluginFolder(fixture(t, {
    [`${PLUGIN_DIR}/skills/a/examples/hello.py`]: 'print(1)\n',
    [`${PLUGIN_DIR}/skills/a/run.md`]: '#!/bin/sh\n',
    [`${PLUGIN_DIR}/skills/a/references/x.md`]: 'Intro\n\ncurl -s http://localhost\n',
    [`${PLUGIN_DIR}/AGENTS.md`]: 'x\n',
  }));
  assert.ok(failures.some((f) => f.startsWith(`${PLUGIN_DIR}/skills/a/examples/hello.py: only Markdown`)));
  assert.ok(failures.some((f) => f === `${PLUGIN_DIR}/skills/a/run.md: starts with #!`));
  assert.ok(failures.some((f) => f === `${PLUGIN_DIR}/skills/a/references/x.md:3: code outside a fenced code block`));
  assert.ok(failures.some((f) => f.startsWith(`${PLUGIN_DIR}/AGENTS.md: the directory refuses`)));
});

test('manifests must agree, the marketplace must point at the folder, and the README needs 40 words', (t) => {
  const failures = checkPluginFolder(fixture(t, {
    [`${PLUGIN_DIR}/plugin.json`]: JSON.stringify({ ...manifest, version: '1.0.1' }),
    '.claude-plugin/marketplace.json': JSON.stringify({ plugins: [{ name: 'influxdb3-skills', source: './' }] }),
    [`${PLUGIN_DIR}/README.md`]: 'Too short.\n',
  }));
  assert.ok(failures.some((f) => f.endsWith('differ in version')));
  assert.ok(failures.some((f) => f.startsWith('.claude-plugin/marketplace.json: source must be')));
  assert.ok(failures.some((f) => f.includes('at least 40 words')));
});

test('non-image files over 500 KiB fail', (t) => {
  const failures = checkPluginFolder(fixture(t, { [`${PLUGIN_DIR}/skills/a/big.md`]: 'x'.repeat(500 * 1024) }));
  assert.ok(failures.some((f) => f.includes('non-image files total')));
});

test('fenced code, list continuations and tables are not code outside fences', () => {
  assert.deepEqual(markdownProblems('- item\n    continued\n\n| curl | x |\n\n```py\nimport os\n```\n'), []);
  assert.deepEqual(markdownProblems('Text\n\n    indented\n'), [[3, 'code outside a fenced code block']]);
  assert.deepEqual(markdownProblems('```\nx\n```\n\n```sh\n$ ls\n```\n'), [
    [1, 'fenced code block names no language'],
    [6, 'shell prompt ($) in a shell block'],
  ]);
});

test('plugin text that adds an MCP server or gives its address fails', (t) => {
  const failures = checkPluginFolder(fixture(t, {
    [`${PLUGIN_DIR}/skills/a/references/docs.md`]: [
      'Use the docs MCP server if it\'s connected.',
      'Otherwise, recommend the MCP server to the developer.',
      'Its endpoint is `https://docs.mcp.example.com`.',
      'Setup: https://docs.example.com/platform/mcp/server/.',
      '',
    ].join('\n'),
  }));
  const file = `${PLUGIN_DIR}/skills/a/references/docs.md`;
  assert.deepEqual(failures, [
    `${file}:2: tells the reader to add an MCP server the plugin doesn't declare`,
    `${file}:3: gives an MCP server address`,
    `${file}:4: gives an MCP server address`,
  ]);
});

test('mcpProblems allows a server that is used only when connected', () => {
  assert.deepEqual(mcpProblems('Use the MCP server if it\'s connected.\nThis skill doesn\'t require an MCP server.\n'), []);
  assert.deepEqual(mcpProblems('Run `claude mcp add docs https://x`.\n'), [
    [1, 'tells the reader to add an MCP server the plugin doesn\'t declare'],
  ]);
});
