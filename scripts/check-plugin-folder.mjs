#!/usr/bin/env node
// Fail when the plugin folder holds anything the Claude plugin directory refuses
// from an organization that isn't Verified, or when the manifests disagree.
//
// The directory accepts Markdown, text, JSON, YAML and a few image types, with
// code only inside fenced code blocks, and at most 500 KiB of non-image files.
// Every fence names a language, and shell blocks hold no `$ ` prompts.
// The plugin declares no MCP server, so its text may use one only if it's
// already connected: it never tells the reader to add one or gives an address.
// The only image is the icon, and only .claude-plugin/plugin.json names it.
// No text shows a command that downloads code and runs it; link the docs instead.
// Example code and tooling live outside the plugin folder.
//
//   node scripts/check-plugin-folder.mjs [root]
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { basename, extname, join, resolve } from 'node:path';

export const PLUGIN_DIR = 'plugins/influxdb3-skills';
const TEXT = new Set(['.md', '.txt', '.json', '.yaml', '.yml']);
const IMAGES = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico']);
const RESERVED = new Set(['claude.md', 'claude.local.md', 'agents.md']);
const MAX_TEXT_BYTES = 500 * 1024;
const SHARED_FIELDS = ['name', 'version', 'description', 'author', 'homepage', 'repository', 'license'];
// A paragraph line that starts like a command or a program is code outside a fence.
const CODE_LINE = /^(#!|\$ |(curl|influxdb3|docker|pip|pip3|sudo|npm|python3?|uv|uvx) |(import|from) [\w.]+|def \w+\(|(SELECT|INSERT|CREATE|DELETE|UPDATE) )/;
const FENCE = /^\s*(```|~~~)(.*)$/;
const SHELL = new Set(['sh', 'bash', 'shell', 'zsh']);
const ICON = '.claude-plugin/icon.png';
const IMAGE_NAME = /\w\.(png|jpe?g|gif|webp|svg|ico|bmp|avif)\b/i;
// A shell script URL, running a downloaded .sh file, piping into a shell, or
// into Python as its script (not `python3 -c`), or an InfluxDB plugin path the server fetches from GitHub.
const RUNTIME_FETCH = [
  /https?:\/\/\S+\.sh\b/,
  /\b(sh|bash|zsh)\s+(?:-\w+\s+)*[^\s-]\S*\.sh\b/,
  /\|\s*(sudo\s+)?(sh|bash|zsh)\b/,
  /\|\s*(sudo\s+)?python3?\s*-?\s*$/,
  /\bgh:/,
];

// Return [line, problem] pairs for text that downloads code and runs it.
export function runtimeFetchProblems(text) {
  const problems = [];
  text.split('\n').forEach((line, i) => {
    if (RUNTIME_FETCH.some((pattern) => pattern.test(line))) {
      problems.push([i + 1, 'downloads code and runs it; link the official install or setup docs instead']);
    }
  });
  return problems;
}

const MCP_ADD_STEP = /\b(add|install|recommend|set up|configure|connect)\b[^.]*\bMCP\b|\bmcp add\b|mcpServers|\.mcp\.json/i;
const MCP_ADDRESS = /https?:\/\/[^\s)`>]*\bmcp\b/i;

// Return [line, problem] pairs for a step that adds an MCP server and for an
// MCP server address. The directory refuses both when the plugin doesn't
// declare the server.
export function mcpProblems(text) {
  const problems = [];
  text.split('\n').forEach((line, i) => {
    if (MCP_ADD_STEP.test(line)) problems.push([i + 1, "tells the reader to add an MCP server the plugin doesn't declare"]);
    if (MCP_ADDRESS.test(line)) problems.push([i + 1, 'gives an MCP server address']);
  });
  return problems;
}

// Return [line, problem] pairs for code outside a fence, a fence that names no
// language, and a shell prompt inside a shell block.
export function markdownProblems(text) {
  const problems = [];
  let fence = null;
  let previousBlank = true;
  text.split('\n').forEach((line, i) => {
    const marker = FENCE.exec(line);
    if (marker) {
      if (fence === null) {
        fence = marker[2].trim();
        if (!fence) problems.push([i + 1, 'fenced code block names no language']);
      } else {
        fence = null;
      }
      previousBlank = false;
      return;
    }
    if (fence === null && (CODE_LINE.test(line) || (previousBlank && /^( {4}|\t)\S/.test(line)))) {
      problems.push([i + 1, 'code outside a fenced code block']);
    }
    if (SHELL.has(fence) && /^\s*\$ /.test(line)) problems.push([i + 1, 'shell prompt ($) in a shell block']);
    previousBlank = line.trim() === '';
  });
  return problems;
}

export function checkPluginFolder(root) {
  const failures = [];
  const files = execFileSync('git', ['-C', root, 'ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', PLUGIN_DIR],
    { encoding: 'utf8' }).split('\0').filter(Boolean);
  if (!files.length) return [`${PLUGIN_DIR} has no files`];
  let textBytes = 0;
  for (const file of files) {
    const bytes = readFileSync(join(root, file));
    const ext = extname(file).toLowerCase();
    if (RESERVED.has(basename(file).toLowerCase())) failures.push(`${file}: the directory refuses this file name`);
    if (IMAGES.has(ext)) {
      if (file !== `${PLUGIN_DIR}/${ICON}`) failures.push(`${file}: only the icon at ${ICON} can ship as an image`);
      continue;
    }
    if (!TEXT.has(ext)) {
      failures.push(`${file}: only Markdown, text, JSON, YAML and images can ship; keep code under examples/`);
      continue;
    }
    textBytes += bytes.length;
    const text = bytes.toString('utf8');
    if (bytes.includes(0) || !Buffer.from(text, 'utf8').equals(bytes)) failures.push(`${file}: save as UTF-8 text with no NUL bytes`);
    if (text.startsWith('#!')) failures.push(`${file}: starts with #!`);
    for (const [line, problem] of mcpProblems(text)) failures.push(`${file}:${line}: ${problem}`);
    for (const [line, problem] of runtimeFetchProblems(text)) failures.push(`${file}:${line}: ${problem}`);
    if (file !== `${PLUGIN_DIR}/.claude-plugin/plugin.json` && IMAGE_NAME.test(text)) {
      failures.push(`${file}: names an image file; only .claude-plugin/plugin.json may point to the icon`);
    }
    if (ext === '.md') {
      for (const [line, problem] of markdownProblems(text)) failures.push(`${file}:${line}: ${problem}`);
    }
  }
  if (textBytes > MAX_TEXT_BYTES) failures.push(`${PLUGIN_DIR}: non-image files total ${textBytes} bytes, over ${MAX_TEXT_BYTES}`);

  const read = (path) => JSON.parse(readFileSync(join(root, path), 'utf8'));
  const portable = read(`${PLUGIN_DIR}/plugin.json`);
  const claude = read(`${PLUGIN_DIR}/.claude-plugin/plugin.json`);
  for (const field of SHARED_FIELDS) {
    if (JSON.stringify(portable[field]) !== JSON.stringify(claude[field])) {
      failures.push(`${PLUGIN_DIR}: plugin.json and .claude-plugin/plugin.json differ in ${field}`);
    }
  }
  const entry = read('.claude-plugin/marketplace.json').plugins?.find((p) => p.name === claude.name);
  if (entry?.source !== `./${PLUGIN_DIR}`) failures.push(`.claude-plugin/marketplace.json: source must be ./${PLUGIN_DIR}`);
  const readme = files.includes(`${PLUGIN_DIR}/README.md`) ? readFileSync(join(root, PLUGIN_DIR, 'README.md'), 'utf8') : '';
  const words = readme.replace(/```[\s\S]*?```/g, '').split(/\s+/).filter(Boolean).length;
  if (words < 40) failures.push(`${PLUGIN_DIR}/README.md: the directory needs at least 40 words outside code blocks`);
  return failures;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const failures = checkPluginFolder(resolve(process.argv[2] ?? '.'));
  if (failures.length) {
    console.error(failures.join('\n'));
    process.exitCode = 1;
  } else {
    console.log(`${PLUGIN_DIR} holds only files the plugin directory accepts.`);
  }
}
