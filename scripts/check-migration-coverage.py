#!/usr/bin/env python3
"""Reconcile the 0.8.0 coverage ledger with the released source inventory."""
import argparse
from collections import Counter
from functools import cache
import csv
import json
from pathlib import Path
import re
import subprocess
import sys

BASE = "2fce968"
LEDGER = Path("docs/releases/0.8.0-legacy-coverage.csv")


def source_sections(text):
    fence = None
    for line in text.splitlines():
        marker = re.match(r"^ {0,3}(`{3,}|~{3,})", line)
        if marker:
            run = marker[1]
            if fence is None:
                fence = run
            elif run.startswith(fence) and not line[marker.end():].strip():
                fence = None
        elif fence is None and (heading := re.match(r"^#{1,6}\s+(.+)", line)):
            yield heading[1]


def inventory():
    sources = subprocess.check_output(["git", "ls-tree", "-r", "--name-only", BASE, "skills"], text=True)
    expected = Counter()
    for source in sources.splitlines():
        headings = []
        if source.endswith(".md"):
            text = subprocess.check_output(["git", "show", f"{BASE}:{source}"], text=True)
            headings = list(source_sections(text))
        expected.update((source, heading) for heading in headings or ["Entire asset"])
    return expected


@cache
def identical_file(source, destination):
    released = subprocess.run(
        ["git", "show", f"{BASE}:{source}"], capture_output=True, check=False
    )
    path = Path(destination)
    return released.returncode == 0 and path.is_file() and path.read_bytes() == released.stdout


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--require-closed", action="store_true", help="enforce the marketplace submission gate")
    args = parser.parse_args()
    cases = {json.loads(line)["id"] for line in Path("evals/prompts.jsonl").read_text().splitlines()}
    expected = inventory()
    actual = Counter()
    problems = []
    pending = 0
    advisory = 0
    with LEDGER.open(newline="") as stream:
        for index, row in enumerate(csv.DictReader(stream), 2):
            actual[row["0.7.4 source"], row["source heading or asset"]] += 1
            destinations = row["candidate destination"].split(" | ")
            for dst in destinations:
                if not Path(dst).is_file() or not dst.startswith("skills/influxdb/"):
                    problems.append(f"row {index}: missing destination {dst}")
            if row["source comparison"] == "Identical bytes" and not any(
                identical_file(row["0.7.4 source"], dst) for dst in destinations
            ):
                problems.append(f"row {index}: identical-file claim differs from released bytes")
            ids = row["related regression IDs (file scope)"].split()
            if not ids or set(ids) - cases:
                problems.append(f"row {index}: missing or unknown related regression ID")
            outcome = row["verification"]
            if outcome.startswith("Open:"):
                pending += 1
            elif outcome == "Migrated — known advisory limitation":
                advisory += 1
                evidence, _, anchor = row["evidence"].partition("#")
                if ("plugins-adversarial-fs-write" not in ids
                        or anchor != "portable-package-and-sol-storage-blocker"
                        or not Path(evidence).is_file()
                        or "## Portable package and Sol storage blocker" not in Path(evidence).read_text()):
                    problems.append(f"row {index}: missing storage regression or advisory evidence")
            elif not (outcome.startswith("Executed:") or outcome in {"Migrated and verified", "Proven unnecessary"}):
                problems.append(f"row {index}: unrecognized verification status")
            else:
                evidence = row["evidence"].split("#")[0]
                if not Path(evidence).is_file():
                    problems.append(f"row {index}: missing evidence")
    if expected != actual:
        problems.append(f"unaccounted source sections: {sum((expected-actual).values())}; unexpected: {sum((actual-expected).values())}")
    print(f"{sum(actual.values())} entries; {advisory} advisory; {pending} pending verification")
    if args.require_closed and pending:
        problems.append("marketplace submission requires zero open migration rows")
    for problem in problems:
        print(problem, file=sys.stderr)
    return bool(problems)


if __name__ == "__main__":
    sys.exit(main())
