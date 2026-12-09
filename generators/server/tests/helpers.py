"""Fakes for the generator server's tests: adapters without models, and an FFmpeg stand-in."""

import os
import stat
import sys
import tempfile
import textwrap
import threading

from codeman_generators.jobs import Output

FAKE_FFMPEG = textwrap.dedent(
    f"""\
    #!{sys.executable}
    # Copies standard input to the output, the last argument, as FFmpeg would encode it; exits
    # with 1 when the output is named fail.*.
    import os, sys
    data = sys.stdin.buffer.read()
    if os.path.basename(sys.argv[-1]).startswith("fail."):
        sys.stderr.write("fake encoder failure")
        sys.exit(1)
    with open(sys.argv[-1], "wb") as out:
        out.write(data)
    """
)


def fake_ffmpeg(directory):
    path = os.path.join(directory, "ffmpeg")
    with open(path, "w", encoding="utf-8") as file:
        file.write(FAKE_FFMPEG)
    os.chmod(path, stat.S_IRWXU)
    return path


class FakeRuntime:
    def __init__(self, ffmpeg=None):
        self.device = "cpu"
        self.family = "diffusers"
        self._ffmpeg = ffmpeg

    def ffmpeg(self):
        return self._ffmpeg

    def model_directory(self, model):
        return os.path.join(tempfile.gettempdir(), model)


class FakeImage:
    """An image adapter that writes its prompt as the output, after `steps` steps."""

    kind = "image"

    def __init__(self, model, runtime=None, gate=None, fail=None, escape=None):
        self.model = model
        self.loaded = False
        self.loads = 0
        self.gate = gate
        self.fail = fail
        self.escape = escape
        self.started = threading.Event()

    def load(self):
        self.loads += 1
        self.loaded = True

    def unload(self):
        self.loaded = False

    def run(self, job):
        self.started.set()
        for step in range(job.params["steps"]):
            if self.gate is not None:
                self.gate.wait(5)
            job.progress(step + 1, job.params["steps"])
        if self.fail:
            raise RuntimeError(self.fail)
        path = self.escape or job.output_path(".webp")
        with open(path, "wb") as file:
            file.write(job.params["prompt"].encode("utf-8"))
        return Output(path, "image/webp", {"width": 64, "height": 64})
