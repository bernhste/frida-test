# Skills for Users of frida-test

Instructions for a coding agent that writes, runs and debugs tests with `frida-test` in your project, in the [Agent Skills](https://agentskills.io) format.

| File                                                                                 | Contents                                                            |
| ------------------------------------------------------------------------------------ | ------------------------------------------------------------------- |
| [`frida-test/SKILL.md`](./frida-test/SKILL.md)                                       | What frida-test is, the workflow, a test skeleton, the rules        |
| [`frida-test/references/writing-tests.md`](./frida-test/references/writing-tests.md) | Suites, hooks, matchers, mocks and spies, timeouts                  |
| [`frida-test/references/running-tests.md`](./frida-test/references/running-tests.md) | Devices and targets, the options, isolating files, the two runtimes |
| [`frida-test/references/results.md`](./frida-test/references/results.md)             | Reporters, the JSON report, how failures, crashes and timeouts look |

## Installation

Copy the folder `frida-test/` into the skills folder your agent reads, for example `.agents/skills/` of your project:

```sh
git clone --depth 1 https://github.com/bernhste/frida-test /tmp/frida-test
mkdir -p .agents/skills && cp -r /tmp/frida-test/skills/frida-test .agents/skills/
```

The skill needs no access to this repository: it links to the [documentation](../README.md#documentation) by URL. Copy it again after an update of `frida-test`, as it describes the version it came with.

The skills for work on `frida-test` itself are in [`.agents/skills/`](../.agents/skills/).
