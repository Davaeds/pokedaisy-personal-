#!/usr/bin/env python3
"""The Dolphin submodule holds nothing but our patch.

Like check_azahar_patch.py: the wii module's build applies third_party/patches/dolphin-pokedaisy.patch to the
submodule's working tree (apply_dolphin_patch.cmake, from wii/src/main/cpp/hook.cmake), .gitmodules sets
`ignore = dirty`, and this check (part of `make check`) passes only a submodule that is clean or changed by exactly
the patch. Dolphin's own nested submodules (Externals/*) and the files its Android build writes (ignored by Dolphin's
.gitignore) don't count. To keep an edit:

    git -C third_party/dolphin diff > third_party/patches/dolphin-pokedaisy.patch
"""
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DOLPHIN = ROOT / "third_party" / "dolphin"
PATCH = ROOT / "third_party" / "patches" / "dolphin-pokedaisy.patch"
FIX = "git -C third_party/dolphin diff > third_party/patches/dolphin-pokedaisy.patch"


def git(*args: str, stdin: bytes | None = None) -> bytes:
    return subprocess.run(["git", "-C", str(DOLPHIN), *args], input=stdin, capture_output=True, check=True).stdout


def patch_id(diff: bytes) -> str:
    out = git("patch-id", "--stable", stdin=diff).split()
    return out[0].decode() if out else ""


def main() -> int:
    if not (DOLPHIN / ".git").exists():
        print("Dolphin patch: no third_party/dolphin checkout, skipped (native-capture/wii_dump/README.md)")
        return 0
    untracked = [line[3:] for line in git("status", "--porcelain", "--untracked-files=all", "--ignore-submodules=all")
                 .decode().splitlines() if line.startswith("??")]
    if untracked:
        print("Dolphin patch: files in third_party/dolphin the patch doesn't have:")
        for name in untracked:
            print(f"  {name}")
        print(f"Delete them, or add them to the patch: git -C third_party/dolphin add -N <file>, then {FIX}")
        return 1
    diff = git("diff", "--no-color", "--no-ext-diff", "--ignore-submodules=all", "HEAD")
    if not diff:
        print("Dolphin patch: submodule clean (the build applies the patch)")
        return 0
    if patch_id(diff) == patch_id(PATCH.read_bytes()):
        print("Dolphin patch: submodule holds exactly the patch")
        return 0
    print("Dolphin patch: third_party/dolphin has changes that aren't the patch:")
    print(git("diff", "--stat", "--ignore-submodules=all", "HEAD").decode().rstrip())
    print(f"To keep them: {FIX}")
    print("To drop them: git -C third_party/dolphin checkout . (the next build applies the patch again)")
    return 1


if __name__ == "__main__":
    sys.exit(main())
