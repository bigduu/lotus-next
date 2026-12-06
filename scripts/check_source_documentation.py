#!/usr/bin/env python3
"""Check prose admission and agent instructions in the tested Git tree."""

import argparse
import os
from pathlib import PurePosixPath
import re
import subprocess
import sys


PROSE_SUFFIXES = frozenset({
    ".adoc", ".asciidoc", ".doc", ".docx", ".markdown", ".md", ".mdown",
    ".mdwn", ".mdx", ".mdc", ".mkd", ".mkdn", ".odt", ".org", ".pdf", ".rst",
    ".rtf", ".text", ".txt", ".wiki",
})
PROSE_NAMES = frozenset({
    "adr", "audit", "design", "plan", "proposal", "readme", "report",
    "rfc", "roadmap", "todo",
})
DOCUMENT_DIRECTORIES = frozenset({
    "audits", "design", "doc", "docs", "documentation", "plans", "reports",
})
LEGAL_NAMES = frozenset({
    "COPYING", "COPYRIGHT", "LICENCE", "LICENSE", "LICENSE-APACHE", "LICENSE-MIT",
    "NOTICE", "THIRD_PARTY_NOTICES",
})
ROOT_CONTROLS = frozenset({
    "CHANGELOG.md", "CODE_OF_CONDUCT.md", "CONTRIBUTING.md", "README",
    "README.md", "README.zh-CN.md", "SECURITY.md", "SUPPORT.md",
    ".github/CODE_OF_CONDUCT.md", ".github/CONTRIBUTING.md",
    ".github/pull_request_template.md", ".github/SECURITY.md", ".github/SUPPORT.md",
})
GITHUB_TEMPLATE = re.compile(r"\.github/(?:ISSUE_TEMPLATE|PULL_REQUEST_TEMPLATE)/[^/]+\.md")
# These are the active delivery and verification entry points.
# npm publishes the root README with the package.
OWNED_DOCUMENTS = (
    "docs/browser-test-shards.md",
    "docs/ci-workflow-audit.md",
    "docs/delivery-workflow.md",
    "docs/delivery.md",
    "docs/demos/README.md",
    "docs/verification.md",
)
ROOT_INSTRUCTIONS = "AGENTS.md"
MAX_INSTRUCTION_BYTES = 256
AGENT_FILENAMES = frozenset({
    "agents.md", "agents.override.md", "claude.md", "gemini.md", "skill.md", ".cursorrules",
})
AGENT_DIRECTORIES = frozenset({
    (".agents", "rules"), (".agents", "skills"), (".claude", "rules"),
    (".claude", "skills"), (".codex", "rules"), (".codex", "skills"),
    (".cursor", "rules"), (".cursor", "skills"), (".github", "instructions"),
    (".github", "skills"),
})


def git(*args):
    return subprocess.check_output(["git", *args])


def is_prose(path):
    suffix = path.suffix.lower()
    return suffix in PROSE_SUFFIXES or (
        not suffix
        and (path.parts[0].lower() in DOCUMENT_DIRECTORIES or path.name.lower() in PROSE_NAMES)
    )


def is_owned_document(filename, path):
    legal_name = path.stem.upper() if path.suffix.lower() in {".md", ".txt"} else path.name.upper()
    return (
        legal_name in LEGAL_NAMES
        or filename in ROOT_CONTROLS
        or filename in OWNED_DOCUMENTS
        or GITHUB_TEMPLATE.fullmatch(filename) is not None
    )


def is_agent_context(path):
    parts = tuple(part.lower() for part in path.parts)
    return (
        parts[-1] in AGENT_FILENAMES
        or parts[0] == "skills"
        or parts[-2:] == (".github", "copilot-instructions.md")
        or any(pair in AGENT_DIRECTORIES for pair in zip(parts, parts[1:]))
    )


def root_instruction_error(base, candidate):
    changed = git(
        "diff", "--no-renames", "--no-ext-diff", "--name-only", "-z",
        base, candidate, "--", ROOT_INSTRUCTIONS,
    )
    if not changed:
        return None

    entry = git("ls-tree", "-lz", candidate, "--", ROOT_INSTRUCTIONS)
    if not entry:
        return f"Keep the root {ROOT_INSTRUCTIONS} file."

    mode, kind, oid, size = entry.split(b"\t", 1)[0].split()
    if mode != b"100644" or kind != b"blob":
        return f"{ROOT_INSTRUCTIONS} must be a regular, non-executable file."
    if int(size) > MAX_INSTRUCTION_BYTES:
        return f"{ROOT_INSTRUCTIONS} uses {int(size)} bytes. Limit it to {MAX_INSTRUCTION_BYTES} UTF-8 bytes."
    try:
        git("cat-file", "blob", oid.decode()).decode("utf-8")
    except UnicodeDecodeError:
        return f"{ROOT_INSTRUCTIONS} must contain valid UTF-8."
    return None


def rejected_additions(base, candidate):
    # Disabling rename detection checks each new destination, including copies.
    added = git(
        "diff", "--no-renames", "--no-ext-diff", "--name-only", "--diff-filter=A",
        "-z", base, candidate, "--",
    )
    rejected = []
    for entry in added.split(b"\0"):
        if entry:
            filename = os.fsdecode(entry)
            path = PurePosixPath(filename)
            if filename == ROOT_INSTRUCTIONS:
                continue
            if is_agent_context(path) or (is_prose(path) and not is_owned_document(filename, path)):
                rejected.append(filename)
    return rejected


def commit(ref):
    return git("rev-parse", "--verify", "--end-of-options", f"{ref}^{{commit}}").decode().strip()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("base")
    parser.add_argument("candidate")
    parser.add_argument("--pr-head", help="Require an actual merge of BASE and this PR head.")
    args = parser.parse_args()
    try:
        base, candidate = commit(args.base), commit(args.candidate)
        if args.pr_head:
            parents = git("show", "-s", "--format=%P", candidate).decode().split()
            if parents != [base, commit(args.pr_head)]:
                parser.error("The checkout does not match the pull request's base and head.")
        root_error = root_instruction_error(base, candidate)
        rejected = rejected_additions(base, candidate)
    except subprocess.CalledProcessError as error:
        parser.error(f"Cannot inspect the candidate Git tree (Git exit {error.returncode}).")

    if root_error or rejected:
        print("Source documentation admission rejected the candidate:", file=sys.stderr)
        if root_error:
            print(f"  {root_error}", file=sys.stderr)
        for filename in rejected:
            print(f"  {filename!r}", file=sys.stderr)
        print(
            "Put implemented behavior in code and executable tests. File one Issue in its "
            "owning repository for each independently testable capability still to implement.",
            file=sys.stderr,
        )
        return 1
    print("Source documentation admission passed.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
