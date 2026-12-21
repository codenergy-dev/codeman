"""What a job may ask for: each task's parameters, their defaults and the server's caps.

Standard library only. The tool caps each call too (decision 8 of the plan to generate images,
video, audio and 3D on pods); these caps hold whatever the caller sends.
"""

import base64
import binascii
import math

# The kinds of the plan's decision 3, and the tasks each serves.
TASKS = {
    "image": "image",
    "edit": "image",
    "video": "video",
    "speech": "speech",
    "music": "music",
    "3d": "3d",
}

KINDS = frozenset(TASKS.values())

# Input images, decoded, and the request body that carries them in base64.
MAX_IMAGE_BYTES = 16 * 1024 * 1024
MAX_BODY_BYTES = 24 * 1024 * 1024
# Pillow refuses a decoded image larger than this, before it allocates it.
MAX_IMAGE_PIXELS = 4096 * 4096

AUDIO_FORMATS = ("opus", "mp3")

# How long a job may run, in seconds, by task: the default and the cap of `timeout`.
TIMEOUTS = {
    "image": 600,
    "edit": 600,
    "video": 3600,
    "speech": 900,
    "music": 1800,
    "3d": 900,
}

# VoxCPM2's language model emits 6.25 latent patches a second of audio (its card's "LM token
# rate"); `max_seconds` becomes its `max_len` in patches.
SPEECH_PATCHES_PER_SECOND = 6.25


class Invalid(ValueError):
    """A request the server refuses, with a message for the caller."""


def _text(body, key, limit, required=True, default=None):
    value = body.pop(key, None)
    if value is None:
        if required:
            raise Invalid(f"`{key}` is required.")
        return default
    if not isinstance(value, str):
        raise Invalid(f"`{key}` must be a string.")
    if required and not value.strip():
        raise Invalid(f"`{key}` must not be empty.")
    if len(value) > limit:
        raise Invalid(f"`{key}` has {len(value)} characters; the limit is {limit}.")
    return value


def _int(body, key, low, high, default=None, multiple=1):
    value = body.pop(key, None)
    if value is None:
        return default
    if isinstance(value, bool) or not isinstance(value, int):
        raise Invalid(f"`{key}` must be an integer.")
    if value < low or value > high:
        raise Invalid(f"`{key}` must be between {low} and {high}.")
    if value % multiple:
        raise Invalid(f"`{key}` must be a multiple of {multiple}.")
    return value


def _number(body, key, low, high, default):
    value = body.pop(key, None)
    if value is None:
        return default
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        raise Invalid(f"`{key}` must be a number.")
    if value < low or value > high:
        raise Invalid(f"`{key}` must be between {low} and {high}.")
    return float(value)


def _choice(body, key, choices, default):
    value = body.pop(key, None)
    if value is None:
        return default
    if value not in choices:
        raise Invalid(f"`{key}` must be one of {', '.join(choices)}.")
    return value


def _image(body, required):
    value = body.pop("image", None)
    if value is None:
        if required:
            raise Invalid("`image` is required: the input image, in base64.")
        return None
    if not isinstance(value, str):
        raise Invalid("`image` must be a base64 string.")
    if len(value) > MAX_IMAGE_BYTES * 4 // 3 + 4:
        raise Invalid(f"`image` is larger than {MAX_IMAGE_BYTES} bytes.")
    try:
        data = base64.b64decode(value, validate=True)
    except (binascii.Error, ValueError):
        raise Invalid("`image` is not valid base64.") from None
    if not data:
        raise Invalid("`image` is empty.")
    return data


def validate(task, body):
    """Checks a job's parameters against its task's caps.

    `body` is the request's JSON object without `model` and `task`. Returns the parameters, with
    their defaults filled in, and the inputs (`image`, as bytes). Unknown keys are refused.
    """
    if task not in TASKS:
        raise Invalid(f"`task` must be one of {', '.join(TASKS)}.")
    body = dict(body)
    params = {
        "seed": _int(body, "seed", 0, 2**32 - 1),
        "timeout": _int(body, "timeout", 1, TIMEOUTS[task], TIMEOUTS[task]),
    }
    inputs = {}
    if task in ("image", "edit"):
        params["prompt"] = _text(body, "prompt", 4000)
        params["width"] = _int(body, "width", 64, 2048, multiple=16)
        params["height"] = _int(body, "height", 64, 2048, multiple=16)
        params["steps"] = _int(body, "steps", 1, 50, 4)
        inputs["image"] = _image(body, required=task == "edit")
    elif task == "video":
        params["prompt"] = _text(body, "prompt", 4000)
        params["width"] = _int(body, "width", 64, 1280, multiple=32)
        params["height"] = _int(body, "height", 64, 1280, multiple=32)
        params["frames"] = _int(body, "frames", 5, 121, 121)
        if (params["frames"] - 1) % 4:
            raise Invalid("`frames` must be 4k + 1: 5, 9, ..., 121.")
        params["fps"] = _int(body, "fps", 8, 30, 24)
        params["steps"] = _int(body, "steps", 1, 50, 50)
        inputs["image"] = _image(body, required=False)
    elif task == "speech":
        params["text"] = _text(body, "text", 2000)
        params["voice"] = _text(body, "voice", 300, required=False)
        params["max_seconds"] = _int(body, "max_seconds", 1, 120, 30)
        params["steps"] = _int(body, "steps", 1, 30, 10)
        params["format"] = _choice(body, "format", AUDIO_FORMATS, "opus")
    elif task == "music":
        params["prompt"] = _text(body, "prompt", 1000)
        params["lyrics"] = _text(body, "lyrics", 4000, required=False, default="")
        params["seconds"] = _int(body, "seconds", 10, 240, 30)
        params["steps"] = _int(body, "steps", 1, 60, 8)
        params["bpm"] = _int(body, "bpm", 30, 300)
        params["format"] = _choice(body, "format", AUDIO_FORMATS, "opus")
    else:
        params["resolution"] = _int(body, "resolution", 32, 512, 256)
        params["foreground_ratio"] = _number(body, "foreground_ratio", 0.5, 1.0, 0.85)
        inputs["image"] = _image(body, required=True)
    if body:
        raise Invalid(f"Unknown parameters for {task}: {', '.join(sorted(map(str, body)))}.")
    return params, {key: value for key, value in inputs.items() if value is not None}


def speech_patches(max_seconds):
    """VoxCPM2's `max_len` for at most `max_seconds` of speech."""
    return math.ceil(max_seconds * SPEECH_PATCHES_PER_SECOND)


def fit(width, height, limit, multiple):
    """An input image's size, scaled within `limit` on its longer side and rounded down to
    `multiple`, for a task that takes its size from the image."""
    scale = min(1.0, limit / max(width, height))
    return (
        max(multiple, int(width * scale) // multiple * multiple),
        max(multiple, int(height * scale) // multiple * multiple),
    )
