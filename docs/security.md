# Security

What `frida-test` protects against, and what it can't. Read this before you run test files you did not write: from a pull request, a cloned repository, a colleague's archive.

## A Test File Is Code With the Target's Privileges

A test file is a Frida agent. It runs inside the target process, with every Frida API: it can read and write the process's memory, call any native function (`system()` included), and open files and sockets. That is what makes it useful for testing, and it can't be restricted.

So what an untrusted test file can reach depends on where its target runs:

| Target                                                                      | What the test file can do                                                                                                                     |
| --------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| A process on your machine (`-D local`, the default, also the iOS Simulator) | Anything your user account can: run commands, read your files and keys. **Running an untrusted test file locally is running untrusted code.** |
| An app on a USB or remote device (`-U`, `-H`, `-D <id>`)                    | Anything the target process can on that device, with frida-server's privileges (usually root).                                                |

Run test files you have not reviewed only against a device you are prepared to lose, such as a throwaway emulator, and never against the local device.

## What `frida-test` Protects

When the target runs on another device, a test file must not be able to reach the machine that runs `frida-test`. To that end:

- **Bundling runs no code of the project.** The agent is compiled with the frida-compile that `frida-test` itself depends on, run with Node.js directly, without a shell and without `npx`. A project can't substitute its own (for example a committed `node_modules/.bin/frida-compile`).
- **Nothing is cached.** Every run compiles the test files afresh, in a new temporary directory under the project's `.frida-test-cache/`, which is removed afterwards (kept with `-k`). A repository therefore can't ship a prebuilt bundle that differs from the test files you reviewed. Files from outside the project, its workspace and `node_modules` are not copied into the agent: a test file that imports one, such as a configuration file with a token in your home folder, stops the run (see [Agent Bundling](./cli.md#agent-bundling)). Run `frida-test` in the folder of the project: in a folder that belongs to no project, everything below it counts as the project.
- **No writes through symbolic links.** `frida-test` refuses to work in a `.frida-test-cache` that is a symbolic link, and writes neither the report or bundle of `-o` nor the declarations of a `.hexpat` file through a link of the project that leads outside. A repository therefore can't make it overwrite files outside the project.
- **What the agent sends is checked.** The host acts only on messages of the expected shape, and only on a run summary of the expected shape. It ignores (with a warning) or rejects anything else, and no message makes it read or write a file.
- **Terminal escape sequences are escaped.** Test and suite names, error messages and stacks, what tests log, crash reports, the compiler's messages and a spawned program's output (`--stdio pipe`) can all carry escape sequences. Without escaping, these could rewrite the terminal (fake a PASS, clear failures), set its title, or write to the clipboard. Control characters (except tab and line feed), DEL, the C1 controls and Unicode bidirectional overrides are shown as `\uXXXX` instead, in the console output and in the JSON and NDJSON reports.

## Results Are Reported by the Agent

Test results, counts and therefore the exit code come from the agent. A malicious test file can report every test as passed. A green run proves nothing about test files you have not reviewed.

## Running Test Files From Pull Requests in CI

A pull request that changes test files changes the code CI runs. On GitHub Actions:

- Run them on `pull_request`, never on `pull_request_target`, which runs with the base repository's secrets and a token that can write.
- Give the workflow `permissions: contents: read` and no secrets, and check out with `persist-credentials: false`.
- Run them against an emulator or simulator of the runner, not a device on your network or the runner itself (`-D local`), unless the runner is disposable (as GitHub's hosted runners are).
- Don't let such a run write a cache that a run of your default branch or a release restores.

## Remote Devices

`--token` without `--certificate` sends the token in the clear; `frida-test` warns when you do. Prefer `--certificate` for frida-servers on other machines. Pass the token in `FRIDA_TOKEN` rather than `--token`, which other users can see in the process list and which ends up in your shell history.
