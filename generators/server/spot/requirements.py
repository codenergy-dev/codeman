"""Prints a generator lock as a pip requirements file, each wheel by URL and SHA-256.

    python3 -I generators/server/spot/requirements.py generators/locks/<family>-<variant>.json

The output goes to `pip install --require-hashes --no-deps --only-binary=:all: -r`, as on a pod.
"""

import json
import sys


def main(argv):
    if len(argv) != 1:
        raise SystemExit(__doc__)
    with open(argv[0], encoding="utf-8") as file:
        lock = json.load(file)
    for package in lock["packages"]:
        if not package["url"].startswith("https://"):
            raise SystemExit(f"{package['name']} is not served over HTTPS.")
        print(f"{package['url']} --hash=sha256:{package['sha256']}")


if __name__ == "__main__":
    main(sys.argv[1:])
