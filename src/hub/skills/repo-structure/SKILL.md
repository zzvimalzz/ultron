---
name: repo-structure
description: Keeps a repository clean, organised and maintainable. Use whenever adding or moving code or files, starting a project or finishing a change, to enforce clear module boundaries, shared code instead of copies, comments only where they help and nothing private in the repository.
---

# Repo structure

Leave the repository so that someone new can find things, understand them and change them safely. The `kiss` skill decides whether code should exist; this one decides where it lives and how it reads. The repository's own conventions (AGENTS.md, CLAUDE.md, a project skill) come first, then the surrounding code.

## Place it

- Follow the layout that exists. In a new project, group code by feature, with one shared folder for what features have in common and one folder for tests.
- Give each module one responsibility. Split a file that mixes concerns, such as data access and screen rendering.
- Point dependencies one way: shared code never imports a feature, and features don't reach into each other.
- Keep configuration in one place. What differs per machine or deployment (URLs, keys, paths) stays out of the code, with a committed example file of placeholder values.
- Add a folder or layer only when several files need it. A catch-all `utils`, `helpers` or `misc` file hides what it holds, so name shared modules after what they do.

## Reuse it

- Before writing a function, search the repository for the behaviour, not only the name you would give it.
- If it exists, call it. If it is buried inside one feature, move it to the shared place and have both callers use it.
- Variants that differ only in data become one function and a table, not copies.
- Give shared code a name and signature a stranger could call correctly, and test it.

## Make it readable

- Use specific names (`parseInvoice`, `lastSyncedAt`), not `data`, `handler`, `manager` or `utils2`.
- Comment only what the code can't say: why, a platform quirk, a deliberate trade-off. When a comment would explain what the code does, make the code clearer instead.
- Remove narrating comments, section banners, commented-out code, doc comments that repeat the signature, and notes about the edit itself ("changed to", "new version", "as requested").
- Remove redundant wrappers, catch-and-rethrow, empty branches and checks for values that can't be missing.

## Keep private things out

Treat the repository as if it will be public tomorrow. Code, comments, commit messages, docs, fixtures and screenshots hold none of these:

- Secrets: keys, tokens, passwords, cookies, connection strings.
- Personal and machine details: names, emails, account IDs, home-folder paths, internal hostnames.
- Private working material: plans, roadmaps, task notes, remarks from chat or review. Keep it outside the repository or in a git-ignored folder.

Use made-up data in tests and examples.

## Before finishing

1. List what changed (`git status`, `git diff`), new files included.
2. Check each file against the sections above.
3. Check that the README and setup steps match the behaviour, and remove docs for removed code.
4. Run the tests and linters. Fix what fails and check again.

Keep unrelated reorganisation out of the change; suggest it instead.

<!-- Installed by Ultron -->
