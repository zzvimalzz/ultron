---
name: kiss
description: Keeps code, logic and features simple. Use whenever planning, writing or changing code, including bug fixes, and before finishing, to prevent over-engineering, over-coding, duplication and leftovers.
---

# KISS: keep it simple

Build what was asked, in the least code that does it well. Every extra line has to be read, tested and fixed later. The repository's own conventions (AGENTS.md, CLAUDE.md, a project skill) come first.

## Before writing

1. State the request in one sentence. That is the scope. Mention other ideas to the user instead of building them.
2. Look for what already exists: a helper or pattern in this repository, then the language or platform, then an installed dependency.
3. Choose the smallest design that works. If a few changed lines solve it, change those lines.

## While writing

- **Solve today's case.** An option, flag, setting, base class, factory or plugin point needs a caller that exists now.
- **Share code on its second real use.** Inline a function that only forwards, and a one-use helper that explains nothing.
- **Handle failures that can happen.** Validate where data enters (user input, files, network) and trust it inside. Let unexpected errors surface: a catch that hides one, or a fallback that fakes a result, turns a bug into a mystery.
- **Replace, don't pile up.** Update the callers and delete the old path. Keep compatibility code only when something outside the repository depends on it.
- **Plain over clever.** Straight-line code, early returns, and a data table instead of branches that differ only in values.
- **Fix the cause.** Make the code right for every valid input, not only for the test. If a test or requirement is wrong, say so.

## Example

Request: "Add a button that copies the invoice number."

- Enough: a click handler that writes the number to the clipboard and shows the existing toast.
- Too much: a clipboard service with formats and retries, a new notification component and a setting to hide the button.

## Before finishing

Read the whole diff, new files included, as a reviewer who wants it shorter:

- [ ] Every change traces back to the request.
- [ ] Nothing is unused: imports, parameters, variables, functions, styles, files.
- [ ] Nothing is duplicated: repeated blocks are merged, or use the helper that exists.
- [ ] Nothing is left over: debug output, commented-out code, scratch scripts, placeholder text.
- [ ] No dependency, layer, file or document was added that the task didn't need.
- [ ] Tests and build pass.

Fix what fails and read the diff again. Never buy brevity with input validation, security, data safety or accessibility. If simplifying would change behaviour, keep the behaviour and say why.

<!-- Installed by Ultron -->
