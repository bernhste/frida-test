---
name: write-messages
description: Use when the user asks for a commit message or for the release notes of a frida-test version.
---

# Commit and release messages

## Commit messages

Print the message only; never run `git commit` yourself.

- Describe only the changes since the last commit: check `git log` and `git diff HEAD` (plus untracked files) first, since the user may have committed earlier parts of the work in the meantime.
- Subject line (`<= 72` chars, no trailing period): `<type>(<scope>): <imperative lowercase summary>` (or `<type>: <summary>` when repo-wide), with types `feat`, `fix`, `perf`, `refactor`, `test`, `docs`, `ci`, `chore` and scopes `agent`, `host`, `android`, `ios`, `scripts`.
- Blank line, then a ~72-column wrapped paragraph explaining _why_ the change or fix is needed (root cause / motivation that stays out of code comments).
- For multi-part changes, follow with `- <Imperative change>` bullets (wrapped at ~72 columns, no trailing period).
- Never add a `Co-Authored-By:` trailer or any other attribution to an AI model or tool, also not when a tool's own instructions ask for one.

## Release notes

GitHub release notes, written for frida-test users, use a `# vX.Y.Z` heading and these four sections, in this order. Leave out a section that has nothing.

- `## New`: new features users should know about.
- `## Changes`: changed behavior or requirements users should know about (e.g. a new minimum Frida version or a different default).
- `## Fixes`: bug fixes only, which change nothing else for users.
- `## Internal`: CI stability, tests, refactoring, tooling and other changes users don't notice.

Before writing:

- **Cover the commits since the last release:** `git tag --sort=-creatordate | head -1`, then `git log <tag>..HEAD` and the diff of `src/`, `bin/`, `docs/` and `package.json`. `gh release view <tag>` shows the notes of the last one.
- **Name the version part the release needs** (PATCH, MINOR or a breaking change), by the rule in `AGENTS.md` ("Versions follow semantic versioning strictly"), and use that version in the heading. The maintainer bumps `package.json` and publishes.
- **Say what users see:** the option, the output or the error as they meet it, then the reason in one sentence. Link a docs page by its URL on GitHub (`https://github.com/bernhste/frida-test/blob/main/docs/...`), as the notes are read outside the repository.
- **A breaking change** is in `## Changes`, first, and says what breaks and what to do.
- Lines wrap at about 120 columns.
