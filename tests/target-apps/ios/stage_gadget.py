#!/usr/bin/env python3
"""Helpers of the Makefile that need more than a shell.

Usage: stage_gadget.py <out_dir> <simulator|device> [<frida_version>]
       stage_gadget.py --connected-iphone
       stage_gadget.py --exit-on-suspend <app>

The first form downloads the Frida Gadget of the frida version in package-lock.json and prints its path. The download
is checked against the SHA-256 GitHub computed when the asset was uploaded. Set GITHUB_TOKEN where the GitHub API is
rate limited, e.g. on a CI runner. The second form prints the UDID of the connected iPhone. The third makes an app
exit when it leaves the foreground.
"""

from __future__ import annotations

import hashlib
import json
import lzma
import os
import plistlib
import re
import subprocess
import sys
import tempfile
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
RELEASE_API = "https://api.github.com/repos/frida/frida/releases/tags/{version}"
RELEASE_URL = "https://github.com/frida/frida/releases/download/{version}/{asset}"
GADGET_VARIANTS = {"simulator": "ios-simulator-universal", "device": "ios-universal"}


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


def stage_gadget(out_dir: Path, platform: str, version: str) -> Path:
    if platform not in GADGET_VARIANTS:
        sys.exit(f"Unknown platform {platform!r}, expected simulator or device")
    if not re.fullmatch(r"\d+\.\d+\.\d+", version):
        sys.exit(f"Invalid Frida version {version!r}, expected e.g. 17.31.1")

    asset = f"frida-gadget-{version}-{GADGET_VARIANTS[platform]}.dylib.xz"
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
    return dylib


def connected_iphone() -> str:
    with tempfile.TemporaryDirectory(prefix="frida-test-devicectl-") as tmp_dir:
        devices_json = Path(tmp_dir) / "devices.json"
        subprocess.run(["xcrun", "devicectl", "list", "devices", "--json-output", str(devices_json)], check=True, stdout=subprocess.DEVNULL)
        devices = json.loads(devices_json.read_text(encoding="utf-8")).get("result", {}).get("devices", [])
    for device in devices:
        hardware = device.get("hardwareProperties", {})
        connection = device.get("connectionProperties", {})
        # devicectl also lists devices it has seen before
        if connection.get("tunnelState") == "unavailable" and not connection.get("transportType"):
            continue
        if hardware.get("platform") in ("iOS", "iPadOS") and hardware.get("udid"):
            return hardware["udid"]
    sys.exit("No connected iPhone found: connect one, or pass DEVICE_UDID=<udid>")


def exit_on_suspend(app: Path) -> None:
    plist = app / "Info.plist"
    info = plistlib.loads(plist.read_bytes())
    info["UIApplicationExitsOnSuspend"] = True
    # iOS ignores UIApplicationExitsOnSuspend in an app with a scene manifest.
    info.pop("UIApplicationSceneManifest", None)
    plist.write_bytes(plistlib.dumps(info, fmt=plistlib.FMT_BINARY))


def main() -> None:
    args = sys.argv[1:]
    if args == ["--connected-iphone"]:
        print(connected_iphone())
    elif len(args) == 2 and args[0] == "--exit-on-suspend":
        exit_on_suspend(Path(args[1]))
    elif len(args) in (2, 3):
        version = args[2] if len(args) == 3 and args[2] else locked_frida_version()
        print(stage_gadget(Path(args[0]), args[1], version))
    else:
        sys.exit(__doc__)


if __name__ == "__main__":
    main()
