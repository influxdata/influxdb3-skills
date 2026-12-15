#!/usr/bin/env node
// Build the plugin's example pages from the runnable examples in examples/.
//
// The plugin can't ship code files, so each example an agent needs ships as one
// Markdown page: the example's README, then each file in a fenced code block.
// The files in examples/ stay the source, because CI runs them. A page that
// differs from its sources fails the check, so shipped code can't drift from
// tested code.
//
//   node scripts/sync-example-pages.mjs [root]          fail when a page is stale
//   node scripts/sync-example-pages.mjs [root] --write  rebuild every page
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, relative, resolve, sep } from 'node:path';

export const SKILL_DIR = 'plugins/influxdb3-skills/skills/influxdb';
const LANGUAGES = { '.py': 'python', '.sh': 'bash', '.toml': 'toml' };
const LINK = /(!?)\[([^\]]*)\]\(([^)\s#]*)(#[^)\s]*)?\)/g;

const language = (file) => LANGUAGES[extname(file)] ?? 'text';
const posix = (path) => path.split(sep).join('/');

function fence(text) {
  let marks = '```';
  while (text.includes(marks)) marks += '`';
  return marks;
}

// Point each README link into the skill at the same target from the page's
// folder. Any other relative link, such as one to a file of the example, becomes
// its plain text, because only the skill ships.
function relink(readme, sourceDir, pageDir, skillDir) {
  return readme.replace(LINK, (match, bang, text, target, fragment = '') => {
    if (bang || !target || /^[a-z][a-z0-9+.-]*:/i.test(target)) return match;
    const resolved = resolve(sourceDir, target);
    if (!resolved.startsWith(skillDir + sep)) return text;
    return `[${text}](${posix(relative(pageDir, resolved))}${fragment})`;
  });
}

export function buildPage(root, entry) {
  const sourceDir = join(root, 'examples', entry.source);
  const pagePath = join(root, SKILL_DIR, entry.page);
  const readmePath = join(sourceDir, 'README.md');
  let body = existsSync(readmePath) ? readFileSync(readmePath, 'utf8').trimEnd() : `# ${entry.title}`;
  body = relink(body, sourceDir, dirname(pagePath), join(root, SKILL_DIR));
  const parts = [
    `<!-- Built by scripts/sync-example-pages.mjs from examples/${entry.source}. Edit those files, not this page. -->`,
    '',
    body,
    '',
    '## Files',
    '',
    'Save each block under its file name.',
  ];
  for (const file of entry.files) {
    const code = readFileSync(join(sourceDir, file), 'utf8').replace(/\n$/, '');
    const marks = fence(code);
    parts.push('', `### \`${file}\``, '', `${marks}${language(file)}`, code, marks);
  }
  return { path: pagePath, text: `${parts.join('\n')}\n` };
}

export function syncPages(root, write) {
  const config = JSON.parse(readFileSync(join(root, 'examples/plugin-pages.json'), 'utf8'));
  const stale = [];
  for (const entry of config.pages) {
    const { path, text } = buildPage(root, entry);
    const current = existsSync(path) ? readFileSync(path, 'utf8') : null;
    if (current === text) continue;
    if (write) {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, text);
    }
    stale.push(posix(relative(root, path)));
  }
  return stale;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const write = args.includes('--write');
  const root = resolve(args.find((arg) => arg !== '--write') ?? '.');
  const stale = syncPages(root, write);
  if (write) {
    console.log(stale.length ? `Rebuilt:\n${stale.join('\n')}` : 'Example pages are current.');
  } else if (stale.length) {
    console.error(`Example pages differ from examples/. Run: node scripts/sync-example-pages.mjs --write\n${stale.join('\n')}`);
    process.exitCode = 1;
  } else {
    console.log('Example pages match examples/.');
  }
}
