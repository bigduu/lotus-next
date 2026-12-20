"""Build a relocatable AppKit client with local media helpers, without npm or a web distribution."""
import argparse
import ctypes
import os
from pathlib import Path
import shutil
import subprocess
import tempfile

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


def package(destination, cli, managed):
    if destination.is_symlink() or destination.exists() or destination.suffix != ".app":
        raise ValueError("Choose a new .app destination")
    source_roots = [root.parent / name for name in ("src", "native/lotus", "native/lotus-kit")]
    if any(source in destination.resolve().parents for source in source_roots):
        raise ValueError("Build outside the source directories")
    with tempfile.TemporaryDirectory(dir=destination.parent) as tmp:
        # Isolate the bundle graph. No dependency on the web build, node_modules or a dev server.
        stage = Path(tmp)
        app = stage / "native/lotus"
        ignore = shutil.ignore_patterns(".nsh", "target", "node_modules", ".DS_Store")
        for src in source_roots:
            shutil.copytree(src, stage / src.relative_to(root.parent), ignore=ignore)
        shutil.copy2(root / "lotus-theme.ts", stage / "native")
        if managed:
            import json
            manifest = app / "nsh.json"
            data = json.loads(manifest.read_text())
            data["id"] = "com.bamboo.bodhi.native"
            data["name"] = "Bodhi Native"
            manifest.write_text(json.dumps(data, ensure_ascii=False))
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
    options = parser.parse_args()
    package(options.output.absolute(), options.nsh, options.managed)
