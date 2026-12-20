"""Build a relocatable AppKit client with local media helpers, without npm or a web distribution."""
import argparse
import base64
import ctypes
import json
import re
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
from urllib.parse import urlsplit

root = Path(__file__).resolve().parent
kit = root / "lotus-kit"


def run(*args, cwd=root):
    subprocess.run(args, check=True, cwd=cwd, timeout=1200)


def publish(bundle, output):
    """Move a verified bundle on the same volume without replacing a concurrent build."""
    rename = ctypes.CDLL(None, use_errno=True).renamex_np
    rename.argtypes = [ctypes.c_char_p, ctypes.c_char_p, ctypes.c_uint]
    rename.restype = ctypes.c_int
    if rename(os.fsencode(bundle), os.fsencode(output), 0x00000004):  # Darwin RENAME_EXCL
        error = ctypes.get_errno()
        raise OSError(error, os.strerror(error), output)


def configure(data, managed=False, *, bamboo=False, version=None, build=None, update_url=None, update_public_key=None):
    """Configure the staged client only. NSH verifies the signed feed and archive."""
    if not bamboo:
        if any(x is not None for x in (version, build, update_url, update_public_key)):
            raise ValueError("Desktop release options require --bamboo")
        if managed:
            data.update(id="com.bamboo.bodhi.native", name="Bodhi Native")
        return
    if not re.fullmatch(r"(?:0|[1-9][0-9]*)(?:\.(?:0|[1-9][0-9]*)){2}", version or ""):
        raise ValueError("--bamboo requires --version MAJOR.MINOR.PATCH")
    if not isinstance(build, int) or not 1 <= build < 2**32:
        raise ValueError("--bamboo requires a positive --build number")
    if (update_url is None) != (update_public_key is None):
        raise ValueError("Supply --update-url and --update-public-key together")
    data.update(id="com.bamboo.desktop", name="Bamboo", version=version, build=build)
    data.setdefault("window", {})["closeOnPress"] = False
    data["capabilities"]["process"]["execute"].append("asset:/@bodhi/browser-tools")
    if update_url is not None:
        source = urlsplit(update_url)
        local = source.scheme == "http" and source.hostname in ("127.0.0.1", "localhost", "::1")
        if (not source.hostname or source.username is not None or source.port == 0
                or (source.scheme != "https" and not local)
                or re.search(r"[\s\\#]", update_url) or any(ord(c) < 32 for c in update_url)):
            raise ValueError("Use an HTTPS manifest URL without credentials, or loopback HTTP for testing")
        key = update_public_key.strip()
        if len(base64.b64decode(key, validate=True)) != 32:
            raise ValueError("Expected an NSH public key (32 bytes encoded as base64)")
        data["updater"] = {"url": update_url, "publicKey": key}


def package(destination, cli, managed, **release):
    if destination.is_symlink() or destination.exists() or destination.suffix != ".app":
        raise ValueError("Choose a new .app destination")
    source_roots = [root.parent / name for name in ("src", "native/lotus", "native/lotus-kit")]
    if any(source in destination.resolve().parents for source in source_roots):
        raise ValueError("Build outside the source directories")
    data = json.loads((root / "lotus/nsh.json").read_text())
    configure(data, managed, **release)
    with tempfile.TemporaryDirectory(dir=destination.parent) as tmp:
        # Isolate the bundle graph. No dependency on the web build, node_modules or a dev server.
        stage = Path(tmp)
        app = stage / "native/lotus"
        ignore = shutil.ignore_patterns(".nsh", "target", "node_modules", ".DS_Store")
        for src in source_roots:
            shutil.copytree(src, stage / src.relative_to(root.parent), ignore=ignore)
        shutil.copy2(root / "lotus-theme.ts", stage / "native")
        (app / "nsh.json").write_text(json.dumps(data, ensure_ascii=False))
        run(cli, "check", cwd=app)
        run(cli, "package", "--target", "macos", "--sign", "-", cwd=app)
        bundle, = (app / ".nsh/out").glob("*.app")
        tools = bundle / "Contents/Resources/nsh/assets/@lotus"
        tools.mkdir(parents=True, exist_ok=True)
        run("swiftc", "-O", kit / "apple/Document.swift", "-o", tools / "pdf")
        run("cargo", "build", "--locked", "--release", "--target-dir", kit / "render/target", "--jobs", "6", cwd=kit / "render")
        shutil.copy2(kit / "render/target/release/lotus-diagram", tools / "diagram")
        for exe in ("diagram", "pdf"):
            run("codesign", "--force", "--sign", "-", tools / exe)
        run("codesign", "--force", "--sign", "-", bundle)
        run("codesign", "--verify", "--deep", "--strict", bundle)
        publish(bundle, destination)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    parser.add_argument("--nsh", default="nsh")
    parser.add_argument("--managed", action="store_true", help="Build a Bodhi development input. Complete it with the native-macos assembler in Bodhi before launch.")
    parser.add_argument("--bamboo", action="store_true", help="Build the managed Bamboo desktop client.")
    parser.add_argument("--version", help="Bamboo release version, e.g. 2026.12.1")
    parser.add_argument("--build", type=int, help="Bamboo release build number")
    parser.add_argument("--update-url", help="Fixed URL of the signed NSH manifest")
    parser.add_argument("--update-public-key", help="Contents of the matching NSH .pub file")
    options = parser.parse_args()
    try:
        package(options.output.absolute(), options.nsh, options.managed, bamboo=options.bamboo,
                version=options.version, build=options.build, update_url=options.update_url,
                update_public_key=options.update_public_key)
    except ValueError as error:
        parser.error(str(error))
