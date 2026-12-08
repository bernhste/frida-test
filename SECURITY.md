# Security Policy

## Reporting a Vulnerability

Please report vulnerabilities privately, through GitHub's private vulnerability reporting: the **Security** tab of this repository, then **Report a vulnerability**. Don't open a public issue for them.

What `frida-test` protects against, and what it can't (a test file is code with the target's privileges), is described in [docs/security.md](./docs/security.md). A report that a test file can do something inside its target process is expected behaviour. A way for a test file, or a repository it comes from, to reach the machine that runs `frida-test` when the target runs elsewhere is a vulnerability.

## Supported Versions

Fixes go into the latest release.

## Releases

Releases are published to npm only by the `Publish` workflow, from a GitHub release, with npm's trusted publishing (no npm token) and a provenance attestation that links the package to the workflow run and commit that built it. Check it with:

```sh
npm audit signatures
```
