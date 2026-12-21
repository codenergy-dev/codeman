"""Starts Codeman's generator server with a family's Python (docs/inference/generator-server.md):

    python -I generators/server/main.py --family diffusers --models <dir> \
        --serve image:black-forest-labs/FLUX.2-klein-4B --listen unix:/run/codeman/diffusers.sock
"""

import os
import sys

# `-I` keeps the working directory and the environment's paths out of sys.path; the server's
# own package is beside this file.
sys.path.insert(0, os.path.dirname(os.path.realpath(__file__)))

from codeman_generators.server import main  # noqa: E402

if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
