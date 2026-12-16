## Agent skills

### Issue tracker

Track issues in GitHub Issues. For issue operations, see `.agents/issue-tracker.md`.

### Triage labels

For the canonical triage label mapping, see `.agents/triage-labels.md`.

### Domain docs

This repository uses a single context. Before exploring, read `.agents/domain.md` and `.agents/CONTEXT.md`.

### Git hooks

This repository uses plain Git hooks in `.githooks/`. Enable them with `git config core.hooksPath .githooks`, as `TESTING.md` describes.
Don't install prek, Lefthook, or pre-commit in this repository.
Don't add or remove files in `.git/hooks` unless the user asks.
CI runs the same checks, so a missing hook doesn't let a bad change merge.

### Layout

The plugin that installers copy and the Claude plugin directory scans is `plugins/influxdb3-skills/`. It holds only Markdown, text, JSON, YAML, and the icon, with any code inside fenced code blocks.
Only `.claude-plugin/plugin.json` names the icon.
Plugin text never tells the reader to add an MCP server, and never shows a command that downloads code and runs it. Link the official docs instead.
Runnable examples go in `examples/`, outside the plugin, where CI runs them.
`examples/plugin-pages.json` lists the examples the skill uses. `node scripts/sync-example-pages.mjs --write` builds a page for each one under the skill's `examples/` folders, with each file in a fenced block.
Edit the files in `examples/`, never the built pages, then rebuild. Link to the built pages from the skill.
`node scripts/check-plugin-folder.mjs` enforces these rules, and `node scripts/sync-example-pages.mjs` fails when a page differs from its sources. The pre-commit hook and CI run both.
