import array
import os
import tempfile
import unittest

from codeman_generators import encode
from codeman_generators.fake import FakeMusic
from codeman_generators.jobs import Cancelled, Job
from codeman_generators.tasks import validate

from .helpers import FakeRuntime, fake_ffmpeg


class Encode(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.mkdtemp()
        self.ffmpeg = fake_ffmpeg(self.folder)

    def test_commands(self):
        video = encode.video_command("ffmpeg", 64, 48, 24, "/o/x.mp4")
        for flag in (["-c:v", "libx264"], ["-pix_fmt", "yuv420p"], ["-s", "64x48"], ["-r", "24"], ["-i", "pipe:0"]):
            self.assertIn(" ".join(flag), " ".join(video))
        self.assertEqual(video[-1], "/o/x.mp4")
        self.assertIn("-c:a libopus", " ".join(encode.audio_command("ffmpeg", 48000, 2, "opus", "/o/x.opus")))
        self.assertIn("-c:a libmp3lame", " ".join(encode.audio_command("ffmpeg", 48000, 1, "mp3", "/o/x.mp3")))
        with self.assertRaises(ValueError):
            encode.audio_command("ffmpeg", 48000, 1, "wav", "/o/x.wav")

    def test_pipe_feeds_the_encoder_and_reports_its_failure(self):
        out = os.path.join(self.folder, "x.mp4")
        encode.pipe([self.ffmpeg, out], encode.frames_in_chunks(b"abcdef", 2))
        with open(out, "rb") as file:
            self.assertEqual(file.read(), b"abcdef")
        with self.assertRaisesRegex(encode.EncodeError, "fake encoder failure"):
            encode.pipe([self.ffmpeg, os.path.join(self.folder, "fail.mp4")], [b"x"])

    def test_a_cancelled_job_stops_the_encoder(self):
        def check():
            raise Cancelled("cancelled")

        with self.assertRaises(Cancelled):
            encode.pipe([self.ffmpeg, os.path.join(self.folder, "y.mp4")], [b"x"], check)


class FakeMusicTest(unittest.TestCase):
    def test_it_writes_the_seconds_asked_through_the_encoder(self):
        folder = tempfile.mkdtemp()
        params, _ = validate("music", {"prompt": "jazz", "seconds": 10, "seed": 3, "format": "mp3"})
        job = Job("org/band", "music", params, {}, clock=lambda: 0.0)
        job.output_base = os.path.join(folder, job.id)
        job.started_at = 0.0
        output = FakeMusic("org/band", FakeRuntime(fake_ffmpeg(folder))).run(job)
        self.assertEqual((output.path, output.media_type), (job.output_base + ".mp3", "audio/mpeg"))
        self.assertEqual(output.metadata, {"seconds": 10, "sample_rate": 48000, "channels": 2, "seed": 3})
        samples = array.array("f")
        with open(output.path, "rb") as file:
            samples.frombytes(file.read())
        self.assertEqual(len(samples), 10 * 48000 * 2)
        self.assertLessEqual(max(abs(value) for value in samples[:48000]), 0.5)
        self.assertEqual(job.steps, (10, 10))


if __name__ == "__main__":
    unittest.main()
