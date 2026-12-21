"""The fake music generator of the CPU e2e suite (decision 11): ACE-Step has no tiny checkpoint.

It writes a chord, as long as asked, through the same encoder as the real one, so only the model
is fake. Standard library only.
"""

import array
import math
import random

from . import encode
from .jobs import Output

RATE = 48000
CHANNELS = 2


class FakeMusic:
    kind = "music"

    def __init__(self, model, runtime):
        self.model = model
        self.runtime = runtime
        self.loaded = False

    def load(self):
        self.loaded = True

    def unload(self):
        self.loaded = False

    def run(self, job):
        params = job.params
        seed = params["seed"] if params["seed"] is not None else random.randrange(2**32)
        root = 196.0 * 2 ** ((seed % 12) / 12)
        tones = [round(root), round(root * 5 / 4), round(root * 3 / 2)]
        second = array.array("f")
        for n in range(RATE):
            value = sum(math.sin(2 * math.pi * tone * n / RATE) for tone in tones) / (2 * len(tones))
            second.extend([value] * CHANNELS)
        extension, media_type = encode.AUDIO[params["format"]]
        path = job.output_path(extension)
        seconds = params["seconds"]

        def chunks():
            for done in range(seconds):
                job.progress(done + 1, seconds)
                yield second.tobytes()

        command = encode.audio_command(self.runtime.ffmpeg(), RATE, CHANNELS, params["format"], path)
        encode.pipe(command, chunks(), job.check)
        return Output(path, media_type, {"seconds": seconds, "sample_rate": RATE, "channels": CHANNELS, "seed": seed})
