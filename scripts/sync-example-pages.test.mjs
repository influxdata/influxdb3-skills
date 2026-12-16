import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { SKILL_DIR, syncPages } from './sync-example-pages.mjs';

const pages = [{ source: 'app/hello', page: 'app/examples/hello.md', files: ['hello.py'] }];

function fixture(t, files) {
  const dir = mkdtempSync(join(tmpdir(), 'example-pages-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const all = {
    'examples/plugin-pages.json': JSON.stringify({ pages }),
    'examples/app/hello/README.md': '# Hello\n\nSee [the guide](../../../plugins/influxdb3-skills/skills/influxdb/app/guide.md#top), [the file](hello.py), and [other](../other/README.md).\n',
    'examples/app/hello/hello.py': 'print("```")\n',
    ...files,
  };
  for (const [path, value] of Object.entries(all)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), value);
  }
  return dir;
}

test('a missing page is stale, and --write builds it from the README and files', (t) => {
  const dir = fixture(t, {});
  assert.deepEqual(syncPages(dir, false), [`${SKILL_DIR}/app/examples/hello.md`]);
  syncPages(dir, true);
  const page = readFileSync(join(dir, SKILL_DIR, 'app/examples/hello.md'), 'utf8');
  assert.match(page, /\[the guide\]\(\.\.\/guide\.md#top\)/);
  assert.match(page, /, the file, and other\./);
  assert.match(page, /### `hello.py`\n\n````python\nprint\("```"\)\n````\n$/);
  assert.deepEqual(syncPages(dir, false), []);
});

test('a page edited by hand, or a changed source file, is stale', (t) => {
  const dir = fixture(t, {});
  syncPages(dir, true);
  const page = join(dir, SKILL_DIR, 'app/examples/hello.md');
  writeFileSync(page, `${readFileSync(page, 'utf8')}edit\n`);
  assert.equal(syncPages(dir, false).length, 1);
  syncPages(dir, true);
  writeFileSync(join(dir, 'examples/app/hello/hello.py'), 'print(2)\n');
  assert.equal(syncPages(dir, false).length, 1);
});
