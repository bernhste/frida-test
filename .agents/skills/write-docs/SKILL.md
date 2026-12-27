---
name: write-docs
description: Use when adding or changing documentation of frida-test, meaning the README or anything in docs/, also when a code change makes a page wrong. Says where each topic belongs, how a page is structured, which style and formatting it has, and how to check it.
---

# Write documentation

Readers are technical: developers who test their Frida agents, and tools that read frida-test's reports. They look for one answer. Put it in the first lines, and keep everything correct.

## Where a topic belongs

Each fact has **one** home. Everywhere else, link to it.

| Topic                                                                                                      | Page                    |
| ---------------------------------------------------------------------------------------------------------- | ----------------------- |
| What frida-test is, installation, a first test, the commands for the common cases, the index of the docs   | `README.md`             |
| Suites and tests, Java code on Android, hooks, skipping and focusing, filtering by name, timeouts, crashes | `docs/writing-tests.md` |
| Matchers, `.not`/`.resolves`/`.rejects`, how values are compared, failure diffs                            | `docs/matchers.md`      |
| Mock functions and spies, `fridaTest.resume()`                                                             | `docs/mocking.md`       |
| Options, environment variables, watch mode, `--isolate`, runtimes, bundling, exit codes, the compiler      | `docs/cli.md`           |
| Reporters, the JSON report, NDJSON records                                                                 | `docs/reports.md`       |
| What a test file can do, what frida-test protects against                                                  | `docs/security.md`      |
| A short form of the user docs for a coding agent in a user's project (update it with the docs)             | `skills/frida-test/`    |
| How to report a vulnerability                                                                              | `SECURITY.md`           |
| Building, testing, CI, conventions (for contributors and tools)                                            | `AGENTS.md`, the skills |

Don't add a page for "more" or "additional" things. A new page needs a topic of its own and a row in the Documentation table of the README.

## The README

It is the first page that people read, so review every change to it carefully. Don't add details there: add a link, or replace something. Every command in it must work as it is written.

## Structure of a page

1. **The title, then `[← Back to README](../README.md)`.**
2. **One or two sentences** that say what the page covers.
3. **The common case first**, with a short example. Then a table of the options, then details, limits and pitfalls.

Say what to do before why.

## Style

- **Short:** one idea per sentence. Split or cut a paragraph or bullet of more than about 60 words. If you add a paragraph, look for one to remove.
- **Table** for things with the same attributes, **list** for independent facts with the key point in bold first, **text** for an argument.
- **Neutral and technical:** state what frida-test does, in plain English. Not allowed:
  - Marketing and praise, of frida-test or of Frida: "powerful", "simply", "easily", "seamless", or numbers of tests and features to impress.
  - Slogans, aphorisms and contrasts for effect.
  - Sentences that only introduce the next one. Delete a sentence if no fact is lost.
  - Idioms and rhetorical questions. "You" is fine.
  - Blaming other tools. Describe the situation, not whose fault it is.
- **Correct:** check each statement against the code or a run, and describe only the current behavior. Say it if something isn't tested. Copy output from a real run.
- **No duplicates of changing facts:** versions, limits and defaults have one home. A page that depends on them links there.

## Formatting

| What        | Convention                                                                                                                                                                  |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Name        | `frida-test` in code formatting for the command and the tool                                                                                                                |
| Callouts    | `> [!NOTE]`, `> [!TIP]`, `> [!WARNING]`, rarely. None in a row                                                                                                              |
| Code blocks | Always with a language: `sh` for commands, `text` for output and logs, `typescript`, `json`                                                                                 |
| Tables      | Prettier aligns them, so a cell that is wider than the others rewrites every row: keep the first column short (`--reporter <name>`) and put the values into the description |
| Links       | Relative, starting with `./` or `../`. In release notes the full URL on GitHub                                                                                              |
| Dashes      | No em dashes                                                                                                                                                                |

## After a change

1. **Renamed or moved a heading or page?** Search the whole repository for the old name, not only `docs/`: `git grep -n "<page>\|<anchor>"`. The README, the skills, `--help` and release notes refer to the docs.
2. **New or changed option or environment variable?** Update the usage text in `src/host/cli-frida-test.ts`, the tables in `docs/cli.md`, and the page of its topic.
3. **New or changed global, matcher, modifier, hook or mock?** Keep `globals.ts`, `globals.d.ts` and the docs in step (`AGENTS.md`, "Public API Synchronization").
4. **Check:**

   ```sh
   npm run format                            # or: npx prettier --write <changed files>
   npm run check -- prettier conventions     # formatting and em dashes
   ```
