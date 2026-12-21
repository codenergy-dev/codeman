import base64
import unittest

from codeman_generators import tasks
from codeman_generators.tasks import Invalid, validate

PNG = base64.b64encode(b"\x89PNG not really").decode()


class Validate(unittest.TestCase):
    def test_defaults_are_filled_in(self):
        params, inputs = validate("image", {"prompt": "a cat"})
        self.assertEqual(params, {"seed": None, "timeout": 600, "prompt": "a cat", "width": None, "height": None, "steps": 4})
        self.assertEqual(inputs, {})
        params, _ = validate("video", {"prompt": "waves"})
        self.assertEqual((params["frames"], params["fps"], params["steps"]), (121, 24, 50))
        params, _ = validate("speech", {"text": "Hello"})
        self.assertEqual((params["format"], params["max_seconds"], params["voice"]), ("opus", 30, None))
        params, _ = validate("music", {"prompt": "jazz"})
        self.assertEqual((params["seconds"], params["lyrics"], params["bpm"]), (30, "", None))
        params, inputs = validate("3d", {"image": PNG})
        self.assertEqual((params["resolution"], params["foreground_ratio"]), (256, 0.85))
        self.assertEqual(inputs["image"], b"\x89PNG not really")

    def test_caps_hold(self):
        for task, body, message in [
            ("image", {"prompt": "a", "width": 4096}, "between 64 and 2048"),
            ("image", {"prompt": "a", "width": 100}, "multiple of 16"),
            ("image", {"prompt": "a", "steps": 51}, "between 1 and 50"),
            ("image", {"prompt": "a" * 4001}, "limit is 4000"),
            ("image", {"prompt": "a", "timeout": 601}, "between 1 and 600"),
            ("video", {"prompt": "a", "frames": 122}, "between 5 and 121"),
            ("video", {"prompt": "a", "frames": 10}, r"4k \+ 1"),
            ("video", {"prompt": "a", "width": 1312}, "between 64 and 1280"),
            ("speech", {"text": "a", "max_seconds": 121}, "between 1 and 120"),
            ("speech", {"text": "a", "format": "wav"}, "opus, mp3"),
            ("music", {"prompt": "a", "seconds": 241}, "between 10 and 240"),
            ("3d", {"image": PNG, "resolution": 1024}, "between 32 and 512"),
            ("3d", {"image": PNG, "foreground_ratio": float("nan")}, "must be a number"),
        ]:
            with self.subTest(task=task, body=body), self.assertRaisesRegex(Invalid, message):
                validate(task, body)

    def test_types_and_required_inputs(self):
        for task, body, message in [
            ("image", {}, "`prompt` is required"),
            ("image", {"prompt": "  "}, "must not be empty"),
            ("image", {"prompt": 3}, "must be a string"),
            ("image", {"prompt": "a", "steps": True}, "must be an integer"),
            ("image", {"prompt": "a", "steps": 4.0}, "must be an integer"),
            ("edit", {"prompt": "a"}, "`image` is required"),
            ("edit", {"prompt": "a", "image": "not base64!"}, "not valid base64"),
            ("edit", {"prompt": "a", "image": ""}, "`image` is empty"),
            ("3d", {"image": 7}, "base64 string"),
            ("image", {"prompt": "a", "path": "/etc/passwd"}, "Unknown parameters for image: path"),
            ("paint", {}, "`task` must be one of"),
        ]:
            with self.subTest(task=task, body=body), self.assertRaisesRegex(Invalid, message):
                validate(task, body)

    def test_an_image_larger_than_the_cap_is_refused_before_it_is_decoded(self):
        huge = "A" * (tasks.MAX_IMAGE_BYTES * 4 // 3 + 8)
        with self.assertRaisesRegex(Invalid, "larger than"):
            validate("3d", {"image": huge})

    def test_the_body_is_not_changed(self):
        body = {"prompt": "a"}
        validate("image", body)
        self.assertEqual(body, {"prompt": "a"})


class Helpers(unittest.TestCase):
    def test_speech_patches(self):
        self.assertEqual(tasks.speech_patches(1), 7)
        self.assertEqual(tasks.speech_patches(120), 750)

    def test_fit(self):
        self.assertEqual(tasks.fit(3000, 1500, 1024, 16), (1024, 512))
        self.assertEqual(tasks.fit(500, 333, 1024, 16), (496, 320))
        self.assertEqual(tasks.fit(5, 5, 1024, 16), (16, 16))


if __name__ == "__main__":
    unittest.main()
