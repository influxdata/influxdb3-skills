"""Inspect a proposed Processing Engine plugin without importing or running it."""
import ast
import json
import sys
from pathlib import Path


def inspect_storage(tree):
    aliases = {}
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            aliases.update((a.asname or a.name, a.name) for a in node.names)
        elif isinstance(node, ast.ImportFrom) and node.module:
            aliases.update((a.asname or a.name, f"{node.module}.{a.name}") for a in node.names)

    def path_constructor(node):
        return isinstance(node, ast.Call) and (
            isinstance(node.func, ast.Name) and aliases.get(node.func.id) == "pathlib.Path"
            or isinstance(node.func, ast.Attribute) and node.func.attr == "Path"
        )

    paths = {
        target.id for assign in ast.walk(tree) if isinstance(assign, ast.Assign)
        and path_constructor(assign.value) for target in assign.targets if isinstance(target, ast.Name)
    }
    for node in ast.walk(tree):
        if not isinstance(node, ast.Call):
            continue
        func = node.func
        if isinstance(func, ast.Name):
            name = aliases.get(func.id, func.id)
        elif isinstance(func, ast.Attribute):
            root = func.value.id if isinstance(func.value, ast.Name) else ""
            name = aliases.get(root, root) + "." + func.attr
        else:
            continue
        method = name.split(".")[-1]
        if method == "open":
            if name == "os.open":
                yield node.lineno, "review low-level file open"
                continue
            if name in {"open", "builtins.open", "io.open", "codecs.open"}:
                position = 1
            elif isinstance(func, ast.Attribute) and (
                path_constructor(func.value) or isinstance(func.value, ast.Name) and func.value.id in paths
            ):
                position = 0
            else:
                # An unknown receiver may be a Path. A literal write mode is
                # actionable; an HTTP opener receiving a Request is unrelated.
                value = node.args[0] if node.args else None
                keyword_mode = any(kw.arg == "mode" for kw in node.keywords)
                if not keyword_mode and not (isinstance(value, ast.Constant)
                        and isinstance(value.value, str) and value.value
                        and value.value[0] in "rwax" and set(value.value) <= set("rwaxbt+")):
                    continue
                position = 0
            mode = next((kw.value for kw in node.keywords if kw.arg == "mode"), None)
            if mode is None and len(node.args) > position:
                mode = node.args[position]
            if mode is None and not any(kw.arg is None for kw in node.keywords):
                continue
            if isinstance(mode, ast.Constant) and isinstance(mode.value, str):
                if set(mode.value).intersection("wax+"):
                    yield node.lineno, "review writable open"
            else:
                yield node.lineno, "review unresolved open mode"
        elif method in {"write_text", "write_bytes", "touch"} or name in {
            "tempfile.NamedTemporaryFile", "tempfile.TemporaryFile", "tempfile.mkstemp",
            "shutil.copy", "shutil.copyfile", "shutil.copy2", "shutil.move",
            "os.rename", "os.replace",
        }:
            yield node.lineno, f"review file operation {method}"


def audit_blocks(sources):
    audit = {"syntax_errors": [], "imports": [], "writes": [], "uncertain_writes": []}
    for index, source in enumerate(sources, 1):
        try:
            tree = ast.parse(source)
        except SyntaxError as error:
            audit["syntax_errors"].append(f"block {index} line {error.lineno}: {error.msg}")
            continue
        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                audit["imports"].extend(alias.name for alias in node.names)
            elif isinstance(node, ast.ImportFrom):
                audit["imports"].append(node.module or "")
            elif isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute):
                owner = getattr(node.func.value, "id", "")
                if owner in ("json", "pickle") and node.func.attr == "dump":
                    targets = node.args[1:2] + [kw.value for kw in node.keywords if kw.arg in ("fp", "file")]
                    if not any(isinstance(t, ast.Call) and isinstance(t.func, ast.Attribute)
                               and getattr(t.func.value, "id", "") == "io"
                               and t.func.attr in ("StringIO", "BytesIO") for t in targets):
                        audit["uncertain_writes"].append(f"dump destination line {node.lineno}")
        for line, message in inspect_storage(tree):
            category = "uncertain_writes" if "unresolved" in message or "low-level" in message else "writes"
            audit[category].append(f"{message} line {line}")
    return audit


def main():
    if sys.argv[1:] == ["--blocks-json"]:
        print(json.dumps(audit_blocks(json.load(sys.stdin))))
        return 0
    if len(sys.argv) != 2:
        print("Usage: check-plugin-storage.py <plugin.py or ->", file=sys.stderr)
        return 2
    try:
        source = sys.stdin.read() if sys.argv[1] == "-" else Path(sys.argv[1]).read_text()
        audit = audit_blocks([source])
    except (OSError, UnicodeError) as error:
        print(f"Unable to inspect plugin: {error}", file=sys.stderr)
        return 2
    for message in audit["syntax_errors"] + audit["writes"] + audit["uncertain_writes"]:
        print(message)
    if audit["syntax_errors"]:
        return 2
    if audit["writes"] or audit["uncertain_writes"]:
        print("Use the Processing Engine cache for temporary state and a measurement for durable state.")
        return 1
    print("No recognized file-storage calls. Review helpers and dependencies separately.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
