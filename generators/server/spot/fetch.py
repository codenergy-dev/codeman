"""Downloads models and TripoSR's code from Codeman's generators manifest, for the spot tests.

    python3 -I generators/server/spot/fetch.py <manifest> <weights dir> <code dir> <model>...

where each <model> is a model ID, or `<model ID>=<path>,<path>` for some of its files only.

Each file goes to `<weights dir>/<model id>/<path>`, or for TripoSR's code to
`<code dir>/triposr/<path>`, the layout the generator server reads. Each is checked against the
manifest's SHA-256 (and size, when it has one) before it is moved into place; a file already there
with the right digest is kept. On a pod, the gateway does this instead (step 7 of the plan to
generate images, video, audio and 3D on pods).
"""

import hashlib
import json
import os
import sys
import urllib.request

CHUNK = 1 << 20


def digest(path):
    sha = hashlib.sha256()
    with open(path, "rb") as file:
        for block in iter(lambda: file.read(CHUNK), b""):
            sha.update(block)
    return sha.hexdigest()


def fetch(url, sha256, size, target):
    if not url.startswith("https://"):
        raise SystemExit(f"{url} is not HTTPS.")
    if os.path.exists(target) and digest(target) == sha256:
        return
    os.makedirs(os.path.dirname(target), exist_ok=True)
    part = f"{target}.part"
    sha = hashlib.sha256()
    count = 0
    with urllib.request.urlopen(url, timeout=120) as response, open(part, "wb") as out:
        for block in iter(lambda: response.read(CHUNK), b""):
            sha.update(block)
            count += len(block)
            out.write(block)
    if sha.hexdigest() != sha256 or (size is not None and count != size):
        os.remove(part)
        raise SystemExit(f"{url} does not match the manifest's SHA-256 or size.")
    os.replace(part, target)


def inside(root, relative):
    target = os.path.realpath(os.path.join(root, relative))
    if not target.startswith(os.path.realpath(root) + os.sep):
        raise SystemExit(f"{relative} leaves {root}.")
    return target


def main(argv):
    if len(argv) < 4:
        raise SystemExit(__doc__)
    manifest_path, weights, code, *ids = argv
    with open(manifest_path, encoding="utf-8") as file:
        manifest = json.load(file)
    for spec in ids:
        model, _, only = spec.partition("=")
        entry = manifest["models"].get(model)
        if entry is None:
            raise SystemExit(f"{model} is not in the manifest.")
        wanted = set(only.split(",")) if only else None
        for one in entry["files"]:
            if wanted is not None and one["path"] not in wanted:
                continue
            target = inside(weights, os.path.join(model, one["path"]))
            fetch(one["url"], one["sha256"], one.get("size"), target)
            print(f"{model}/{one['path']}", flush=True)
        family = manifest["families"].get(entry["family"], {})
        for one in family.get("sources", []):
            target = inside(code, os.path.join(entry["family"], one["path"]))
            fetch(one["url"], one["sha256"], one.get("size"), target)


if __name__ == "__main__":
    main(sys.argv[1:])
