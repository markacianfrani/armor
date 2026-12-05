#!/usr/bin/env python3
"""Merge or remove a mod's keys in Herdr's keys.json.

    keys.py merge  <mod keys.json> <herdr home> [--force]
    keys.py unmerge <mod keys.json> <herdr home>

`merge` binds each key the mod wants, skipping keys already bound to the same
action. A key bound to something else is a conflict: reported and left alone
unless --force, which takes it over. Every write is preceded by a timestamped
copy in <herdr home>/.herdr-mods-backups/.
"""
import json
import os
import shutil
import sys
import time


def load(path):
    with open(path) as f:
        return json.load(f)


def backup(home, path):
    directory = os.path.join(home, ".herdr-mods-backups")
    os.makedirs(directory, exist_ok=True)
    stamp = time.strftime("%Y%m%d-%H%M%S")
    shutil.copy2(path, os.path.join(directory, f"{os.path.basename(path)}.{stamp}"))


def save(home, path, data):
    backup(home, path)
    tmp = f"{path}.tmp.{os.getpid()}"
    with open(tmp, "w") as f:
        json.dump(data, f, indent=2)
        f.write("\n")
    os.replace(tmp, path)


def conflicts(wanted, have):
    out = []
    for section, binds in wanted.items():
        for key, action in binds.items():
            cur = have.get(section, {}).get(key)
            if cur is not None and cur != action:
                out.append((section, key, cur, action))
    return out


def main(argv):
    if len(argv) < 4:
        print(__doc__.strip(), file=sys.stderr)
        return 2
    mode, mod_keys, home = argv[1], argv[2], argv[3]
    force = "--force" in argv[4:]
    keys_path = os.path.join(home, "keys.json")
    if not os.path.exists(keys_path):
        print(f"No keys.json at {keys_path}", file=sys.stderr)
        return 1
    wanted = load(mod_keys)
    have = load(keys_path)

    if mode == "merge":
        clashes = conflicts(wanted, have)
        if clashes and not force:
            for section, key, cur, action in clashes:
                print(f"  [{section}] {key} is {json.dumps(cur)}, not {json.dumps(action)}")
            print("Re-run with --force to take these over.")
            return 2
        changed = False
        for section, binds in wanted.items():
            sec = have.setdefault(section, {})
            for key, action in binds.items():
                if sec.get(key) != action:
                    sec[key] = action
                    changed = True
        if not changed:
            print("Keys already bound; nothing written.")
            return 0
        save(home, keys_path, have)
        print("Bound: " + ", ".join(f"[{s}] {k}" for s, b in wanted.items() for k in b))
        return 0

    if mode == "unmerge":
        changed = False
        for section, binds in wanted.items():
            sec = have.get(section)
            if not sec:
                continue
            for key, action in binds.items():
                if sec.get(key) == action:
                    del sec[key]
                    changed = True
            if not sec:
                del have[section]
                changed = True
        if not changed:
            print("None of its keys were bound; keys.json untouched.")
            return 0
        save(home, keys_path, have)
        print("Unbound its keys.")
        return 0

    print(f"Unknown mode {mode!r}", file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv))
