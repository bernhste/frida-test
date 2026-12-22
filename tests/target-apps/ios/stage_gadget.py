#!/usr/bin/env python3
"""Downloads the Frida Gadget for the iOS Simulator of the frida version in package-lock.json and prints its path.

Usage: stage_gadget.py <out_dir> [<frida_version>]

The download is checked against the SHA-256 GitHub computed when the asset was uploaded. Set GITHUB_TOKEN where the
GitHub API is rate limited, e.g. on a CI runner.
"""

from __future__ import annotations

import hashlib
import json
import lzma
import os
import re
import sys
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
RELEASE_API = "https://api.github.com/repos/frida/frida/releases/tags/{version}"
RELEASE_URL = "https://github.com/frida/frida/releases/download/{version}/{asset}"


def locked_frida_version() -> str:
    lock = json.loads((ROOT / "package-lock.json").read_text(encoding="utf-8"))
    return lock["packages"]["node_modules/frida"]["version"]


def published_sha256(version: str, asset: str) -> str:
    request = urllib.request.Request(RELEASE_API.format(version=version), headers={"Accept": "application/vnd.github+json"})
    if os.environ.get("GITHUB_TOKEN"):
        request.add_header("Authorization", f"Bearer {os.environ['GITHUB_TOKEN']}")
    with urllib.request.urlopen(request, timeout=30) as response:
        release = json.load(response)
    for entry in release.get("assets", []):
        if entry.get("name") == asset and str(entry.get("digest", "")).startswith("sha256:"):
            return entry["digest"].removeprefix("sha256:")
    sys.exit(f"The release {version} of Frida has no SHA-256 of {asset}")


def main() -> None:
    if len(sys.argv) not in (2, 3):
        sys.exit(__doc__)
    out_dir = Path(sys.argv[1])
    version = sys.argv[2] if len(sys.argv) == 3 and sys.argv[2] else locked_frida_version()
    if not re.fullmatch(r"\d+\.\d+\.\d+", version):
        sys.exit(f"Invalid Frida version {version!r}, expected e.g. 17.31.1")

    asset = f"frida-gadget-{version}-ios-simulator-universal.dylib.xz"
    dylib = out_dir / asset.removesuffix(".xz")
    if not dylib.is_file():
        print(f"Downloading {asset}", file=sys.stderr, flush=True)
        with urllib.request.urlopen(RELEASE_URL.format(version=version, asset=asset), timeout=120) as response:
            compressed = response.read()
        expected = published_sha256(version, asset)
        actual = hashlib.sha256(compressed).hexdigest()
        if actual != expected:
            sys.exit(f"{asset} has SHA-256 {actual}, expected {expected}")
        out_dir.mkdir(parents=True, exist_ok=True)
        partial = dylib.with_suffix(".tmp")
        partial.write_bytes(lzma.decompress(compressed))
        partial.replace(dylib)
    print(dylib)


if __name__ == "__main__":
    main()
