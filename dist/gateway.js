import { createRequire } from "node:module";
const require = createRequire(import.meta.url);

// <define:__CODEMAN_GENERATOR_SERVER__>
var define_CODEMAN_GENERATOR_SERVER_default = { "main.py": `"""Starts Codeman's generator server with a family's Python (docs/inference/generator-server.md):

    python -I generators/server/main.py --family diffusers --models <dir> \\
        --serve image:black-forest-labs/FLUX.2-klein-4B --listen unix:/run/codeman/diffusers.sock
"""

import os
import sys

# \`-I\` keeps the working directory and the environment's paths out of sys.path; the server's
# own package is beside this file.
sys.path.insert(0, os.path.dirname(os.path.realpath(__file__)))

from codeman_generators.server import main  # noqa: E402

if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
`, "codeman_generators/__init__.py": `"""Codeman's generator server (docs/inference/generator-server.md)."""
`, "codeman_generators/diffusers_family.py": '"""The `diffusers` family: FLUX.2 klein (image and edit), Wan2.2 TI2V (video from text or an\nimage), ACE-Step 1.5 (music) and, in the same environment, VoxCPM2 (speech; decision 18, revised).\n\nEach adapter loads its pipeline from the model\'s local directory only, with safetensors, and\nimports torch, diffusers and voxcpm when it loads, so the server starts without them.\n"""\n\nimport io\nimport random\n\nfrom . import encode, tasks\nfrom .gpu import free\nfrom .jobs import Output, Refused\n\n\ndef decode_image(data, mode="RGB"):\n    """An input image, refused above `tasks.MAX_IMAGE_PIXELS` before it is decoded."""\n    from PIL import Image\n\n    Image.MAX_IMAGE_PIXELS = tasks.MAX_IMAGE_PIXELS\n    try:\n        image = Image.open(io.BytesIO(data))\n        image.load()\n    except (Image.DecompressionBombError, OSError, ValueError) as error:\n        raise Refused(f"the input image cannot be read: {error}") from None\n    return image if mode is None else image.convert(mode)\n\n\ndef seed_of(params):\n    return params["seed"] if params["seed"] is not None else random.randrange(2**32)\n\n\nclass Pipeline:\n    """A diffusers pipeline: bfloat16 with CPU offload on a GPU, float32 on a CPU."""\n\n    kind = None\n\n    def __init__(self, model, runtime):\n        self.model = model\n        self.runtime = runtime\n        self.directory = runtime.model_directory(model)\n        self.pipe = None\n\n    @property\n    def loaded(self):\n        return self.pipe is not None\n\n    def unload(self):\n        self.pipe = None\n        free(self.runtime.device)\n\n    def options(self):\n        import torch\n\n        return {\n            "dtype": torch.bfloat16 if self.runtime.device == "cuda" else torch.float32,\n            "local_files_only": True,\n            "use_safetensors": True,\n        }\n\n    def place(self, pipe):\n        pipe.set_progress_bar_config(disable=True)\n        if self.runtime.device == "cuda":\n            pipe.enable_model_cpu_offload()\n        else:\n            pipe.to("cpu")\n        return pipe\n\n    @staticmethod\n    def generator(seed):\n        import torch\n\n        return torch.Generator(device="cpu").manual_seed(seed)\n\n    @staticmethod\n    def callback(job, steps):\n        def on_step_end(pipe, step, timestep, tensors):\n            job.progress(step + 1, steps)\n            return tensors\n\n        return on_step_end\n\n\nclass FluxKlein(Pipeline):\n    """`image` from a prompt, and `edit` from a prompt and an image (Flux2KleinPipeline)."""\n\n    kind = "image"\n    SIZE = 1024\n\n    def load(self):\n        from diffusers import Flux2KleinPipeline\n\n        self.pipe = self.place(Flux2KleinPipeline.from_pretrained(self.directory, **self.options()))\n\n    def run(self, job):\n        params = job.params\n        source = decode_image(job.inputs["image"]) if job.task == "edit" else None\n        if source is not None and not (params["width"] and params["height"]):\n            width, height = tasks.fit(source.width, source.height, self.SIZE, 16)\n        else:\n            width, height = params["width"] or self.SIZE, params["height"] or self.SIZE\n        seed = seed_of(params)\n        result = self.pipe(\n            image=[source] if source is not None else None,\n            prompt=params["prompt"],\n            width=width,\n            height=height,\n            num_inference_steps=params["steps"],\n            guidance_scale=1.0,\n            generator=self.generator(seed),\n            callback_on_step_end=self.callback(job, params["steps"]),\n        )\n        image = result.images[0]\n        path = job.output_path(".webp")\n        image.save(path, "WEBP", quality=90, method=4)\n        return Output(path, "image/webp", {"width": image.width, "height": image.height, "seed": seed})\n\n\nclass Wan(Pipeline):\n    """`video` from a prompt, or from a prompt and its first frame: WanPipeline, and\n    WanImageToVideoPipeline on the same components with `expand_timesteps`, as Wan2.2 TI2V-5B\n    animates an image."""\n\n    kind = "video"\n    LONG, SHORT = 1280, 704\n\n    def load(self):\n        import torch\n        from diffusers import AutoencoderKLWan, WanImageToVideoPipeline, WanPipeline\n\n        options = self.options()\n        # The card keeps the VAE in float32.\n        vae = AutoencoderKLWan.from_pretrained(\n            self.directory, subfolder="vae", **{**options, "dtype": torch.float32}\n        )\n        text = WanPipeline.from_pretrained(self.directory, vae=vae, **options)\n        text.set_progress_bar_config(disable=True)\n        image = self.image_pipeline(WanImageToVideoPipeline, text)\n        image.set_progress_bar_config(disable=True)\n        self.pipes = {"text": text, "image": image}\n        self.placed = None\n        self.pipe = text\n\n    @staticmethod\n    def image_pipeline(cls, text):\n        """The image-to-video pipeline on the text pipeline\'s own components, as they are.\n\n        Not `from_pipe`: in diffusers 0.43.0 it ends with `to(dtype=...)`, float32 when no dtype\n        is given, which casts the shared transformer and text encoder in place, keep-in-fp32\n        modules included. Wan2.2 TI2V-5B has no image encoder and one transformer."""\n        return cls(\n            **text.components,\n            image_encoder=None,\n            image_processor=None,\n            boundary_ratio=text.config.get("boundary_ratio"),\n            expand_timesteps=True,\n        )\n\n    def unload(self):\n        self.pipes = None\n        self.placed = None\n        super().unload()\n\n    def use(self, which):\n        pipe = self.pipes[which]\n        # Offload hooks follow one pipeline\'s order; place the one that runs.\n        if self.placed != which:\n            self.place(pipe)\n            self.placed = which\n        return pipe\n\n    def run(self, job):\n        import numpy as np\n\n        params = job.params\n        source = decode_image(job.inputs["image"]) if "image" in job.inputs else None\n        if params["width"] and params["height"]:\n            width, height = params["width"], params["height"]\n        elif source is not None and source.height > source.width:\n            width, height = self.SHORT, self.LONG\n        else:\n            width, height = self.LONG, self.SHORT\n        seed = seed_of(params)\n        arguments = {\n            "prompt": params["prompt"],\n            "width": width,\n            "height": height,\n            "num_frames": params["frames"],\n            "num_inference_steps": params["steps"],\n            "guidance_scale": 5.0,\n            "generator": self.generator(seed),\n            "output_type": "np",\n            "callback_on_step_end": self.callback(job, params["steps"]),\n        }\n        if source is not None:\n            pipe = self.use("image")\n            arguments["image"] = source\n        else:\n            pipe = self.use("text")\n        frames = pipe(**arguments).frames[0]\n        frames = (np.clip(frames, 0.0, 1.0) * 255.0).round().astype(np.uint8)\n        count, height, width = frames.shape[:3]\n        path = job.output_path(".mp4")\n        command = encode.video_command(self.runtime.ffmpeg(), width, height, params["fps"], path)\n        encode.pipe(command, encode.frames_in_chunks(frames.tobytes(), width * height * 3), job.check)\n        return Output(\n            path,\n            "video/mp4",\n            {\n                "width": width,\n                "height": height,\n                "frames": count,\n                "fps": params["fps"],\n                "seconds": round(count / params["fps"], 3),\n                "seed": seed,\n            },\n        )\n\n\nclass AceStep(Pipeline):\n    """`music` from a prompt and optional lyrics (AceStepPipeline, the turbo checkpoint)."""\n\n    kind = "music"\n\n    def load(self):\n        from diffusers import AceStepPipeline\n\n        self.pipe = self.place(AceStepPipeline.from_pretrained(self.directory, **self.options()))\n\n    def run(self, job):\n        params = job.params\n        seed = seed_of(params)\n        audio = self.pipe(\n            prompt=params["prompt"],\n            lyrics=params["lyrics"],\n            audio_duration=float(params["seconds"]),\n            num_inference_steps=params["steps"],\n            guidance_scale=1.0,\n            bpm=params["bpm"],\n            generator=self.generator(seed),\n            callback_on_step_end=self.callback(job, params["steps"]),\n        ).audios\n        samples = audio[0].float().cpu().numpy()\n        return write_audio(job, self.runtime, samples, int(self.pipe.sample_rate), {"seed": seed})\n\n\nclass VoxCPM2:\n    """`speech` from text, with an optional voice description (voxcpm\'s VoxCPM).\n\n    voxcpm builds the model in float32 before it casts it to the checkpoint\'s bfloat16, about\n    9 GB of host memory for VoxCPM2; torch\'s default dtype is bfloat16 while it builds.\n    """\n\n    kind = "speech"\n\n    def __init__(self, model, runtime):\n        self.model = model\n        self.runtime = runtime\n        self.directory = runtime.model_directory(model)\n        self.tts = None\n\n    @property\n    def loaded(self):\n        return self.tts is not None\n\n    def load(self):\n        import torch\n        from voxcpm import VoxCPM\n\n        default = torch.get_default_dtype()\n        torch.set_default_dtype(torch.bfloat16)\n        try:\n            self.tts = VoxCPM(\n                voxcpm_model_path=self.directory,\n                zipenhancer_model_path=None,\n                enable_denoiser=False,\n                optimize=False,\n                device=self.runtime.device,\n            )\n        finally:\n            torch.set_default_dtype(default)\n\n    def unload(self):\n        self.tts = None\n        free(self.runtime.device)\n\n    def run(self, job):\n        import numpy as np\n        import torch\n\n        params = job.params\n        seed = seed_of(params)\n        torch.manual_seed(seed)\n        text = f"({params[\'voice\']}){params[\'text\']}" if params["voice"] else params["text"]\n        job.check()\n        samples = self.tts.generate(\n            text=text,\n            cfg_value=2.0,\n            inference_timesteps=params["steps"],\n            max_len=tasks.speech_patches(params["max_seconds"]),\n            normalize=False,\n            denoise=False,\n            retry_badcase=True,\n            retry_badcase_max_times=2,\n        )\n        job.check()\n        samples = np.asarray(samples, dtype=np.float32).reshape(1, -1)\n        return write_audio(job, self.runtime, samples, int(self.tts.tts_model.sample_rate), {"seed": seed})\n\n\ndef write_audio(job, runtime, samples, rate, metadata):\n    """Encodes `samples`, channels first, as the job\'s format."""\n    import numpy as np\n\n    channels, count = samples.shape\n    interleaved = np.ascontiguousarray(np.clip(samples, -1.0, 1.0).T, dtype="<f4").tobytes()\n    extension, media_type = encode.AUDIO[job.params["format"]]\n    path = job.output_path(extension)\n    command = encode.audio_command(runtime.ffmpeg(), rate, channels, job.params["format"], path)\n    encode.pipe(command, encode.samples_in_chunks(interleaved), job.check)\n    return Output(\n        path,\n        media_type,\n        {"seconds": round(count / rate, 3), "sample_rate": rate, "channels": channels, **metadata},\n    )\n\n\nADAPTERS = {"image": FluxKlein, "video": Wan, "music": AceStep, "speech": VoxCPM2}\n', "codeman_generators/encode.py": '"""Encodes outputs in decision 9\'s formats.\n\nH.264 MP4, Opus and MP3 go through imageio-ffmpeg\'s FFmpeg, run as a separate process fed raw\nframes or samples through a pipe (decision 17): its GPL binary is never loaded into this\nprocess. WebP comes from Pillow and GLB from trimesh, in the adapters. Standard library only.\n"""\n\nimport os\nimport subprocess\nimport threading\n\n# FFmpeg may take this long after its input ends.\nFINISH_SECONDS = 300\nMAX_STDERR = 2000\n\n\nclass EncodeError(RuntimeError):\n    pass\n\n\ndef ffmpeg_path():\n    """imageio-ffmpeg\'s binary, from the wheel the family\'s lock installs."""\n    import imageio_ffmpeg\n\n    return imageio_ffmpeg.get_ffmpeg_exe()\n\n\ndef video_command(ffmpeg, width, height, fps, path):\n    """H.264 in MP4 from raw RGB frames on standard input, with yuv420p for players."""\n    return [\n        ffmpeg, "-hide_banner", "-loglevel", "error", "-y",\n        "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{width}x{height}", "-r", str(fps), "-i", "pipe:0",\n        "-an", "-vf", "pad=ceil(iw/2)*2:ceil(ih/2)*2",\n        "-c:v", "libx264", "-preset", "medium", "-crf", "20", "-pix_fmt", "yuv420p",\n        "-movflags", "+faststart", "-f", "mp4", path,\n    ]\n\n\ndef audio_command(ffmpeg, rate, channels, audio_format, path):\n    """Opus in Ogg, or MP3, from raw 32-bit float samples, interleaved, on standard input."""\n    if audio_format == "opus":\n        codec = ["-c:a", "libopus", "-b:a", "128k", "-f", "ogg"]\n    elif audio_format == "mp3":\n        codec = ["-c:a", "libmp3lame", "-q:a", "2", "-f", "mp3"]\n    else:\n        raise ValueError(f"unknown audio format {audio_format}")\n    return [\n        ffmpeg, "-hide_banner", "-loglevel", "error", "-y",\n        "-f", "f32le", "-ar", str(rate), "-ac", str(channels), "-i", "pipe:0",\n        "-vn", *codec, path,\n    ]\n\n\nAUDIO = {"opus": (".opus", "audio/ogg"), "mp3": (".mp3", "audio/mpeg")}\n\n\ndef pipe(command, chunks, check=None):\n    """Runs FFmpeg with `chunks` of bytes on its standard input.\n\n    `check` is called between chunks, so a cancelled job stops the encoder. FFmpeg gets no\n    environment but `PATH`, and no other file than its output.\n    """\n    process = subprocess.Popen(\n        command,\n        stdin=subprocess.PIPE,\n        stdout=subprocess.DEVNULL,\n        stderr=subprocess.PIPE,\n        env={"PATH": os.environ.get("PATH", "/usr/bin:/bin")},\n        close_fds=True,\n    )\n    errors = []\n    # Drained aside, so a talkative encoder never blocks on a full pipe.\n    reader = threading.Thread(target=lambda: errors.append(process.stderr.read()), daemon=True)\n    reader.start()\n    try:\n        try:\n            for chunk in chunks:\n                if check:\n                    check()\n                process.stdin.write(chunk)\n        except BrokenPipeError:\n            pass\n        finally:\n            try:\n                process.stdin.close()\n            except BrokenPipeError:\n                pass\n        process.wait(timeout=FINISH_SECONDS)\n    except BaseException:\n        process.kill()\n        process.wait()\n        raise\n    finally:\n        reader.join(FINISH_SECONDS)\n        process.stderr.close()\n    if process.returncode != 0:\n        message = b"".join(errors).decode("utf-8", "replace").strip()[-MAX_STDERR:]\n        raise EncodeError(f"FFmpeg exited with {process.returncode}: {message}")\n\n\ndef frames_in_chunks(frames, frame_bytes):\n    """Splits raw frames into one chunk per frame."""\n    view = memoryview(frames)\n    for start in range(0, len(view), frame_bytes):\n        yield view[start : start + frame_bytes]\n\n\ndef samples_in_chunks(samples, chunk=1 << 20):\n    view = memoryview(samples)\n    for start in range(0, len(view), chunk):\n        yield view[start : start + chunk]\n', "codeman_generators/fake.py": '"""The fake music generator of the CPU e2e suite (decision 11): ACE-Step has no tiny checkpoint.\n\nIt writes a chord, as long as asked, through the same encoder as the real one, so only the model\nis fake. Standard library only.\n"""\n\nimport array\nimport math\nimport random\n\nfrom . import encode\nfrom .jobs import Output\n\nRATE = 48000\nCHANNELS = 2\n\n\nclass FakeMusic:\n    kind = "music"\n\n    def __init__(self, model, runtime):\n        self.model = model\n        self.runtime = runtime\n        self.loaded = False\n\n    def load(self):\n        self.loaded = True\n\n    def unload(self):\n        self.loaded = False\n\n    def run(self, job):\n        params = job.params\n        seed = params["seed"] if params["seed"] is not None else random.randrange(2**32)\n        root = 196.0 * 2 ** ((seed % 12) / 12)\n        tones = [round(root), round(root * 5 / 4), round(root * 3 / 2)]\n        second = array.array("f")\n        for n in range(RATE):\n            value = sum(math.sin(2 * math.pi * tone * n / RATE) for tone in tones) / (2 * len(tones))\n            second.extend([value] * CHANNELS)\n        extension, media_type = encode.AUDIO[params["format"]]\n        path = job.output_path(extension)\n        seconds = params["seconds"]\n\n        def chunks():\n            for done in range(seconds):\n                job.progress(done + 1, seconds)\n                yield second.tobytes()\n\n        command = encode.audio_command(self.runtime.ffmpeg(), RATE, CHANNELS, params["format"], path)\n        encode.pipe(command, chunks(), job.check)\n        return Output(path, media_type, {"seconds": seconds, "sample_rate": RATE, "channels": CHANNELS, "seed": seed})\n', "codeman_generators/gpu.py": `"""The GPU's memory, as PyTorch counts it: each job's peaks, what is left once it ends, and the
most a process may reserve beside the pod's language model.

Only \`Cap\` imports torch here, just before a model's load does. A process without it, or whose
CUDA has not started, holds nothing on the GPU, and its peaks start at 0.
"""

import gc
import sys


def _cuda(device):
    """\`torch.cuda\` once a load started it on a GPU, else None."""
    torch = sys.modules.get("torch") if device == "cuda" else None
    return torch.cuda if torch is not None and torch.cuda.is_initialized() else None


def free(device):
    """Gives the GPU back what PyTorch keeps for reuse, once nothing refers to it."""
    gc.collect()
    cuda = _cuda(device)
    if cuda is not None:
        cuda.empty_cache()


class Cap:
    """The most PyTorch may reserve on the GPU, in bytes; none without \`limit\`, or on a CPU.

    At the cap, PyTorch gives its cache back and tries again before an allocation fails, so a job
    that needs less runs as without one.
    """

    def __init__(self, device, limit=None):
        self._limit = limit if device == "cuda" else None
        self._set = False

    def apply(self):
        """Before a model loads: starts CUDA, and sets the cap once."""
        if self._limit is None or self._set:
            return
        import torch

        total = torch.cuda.get_device_properties(0).total_memory
        torch.cuda.set_per_process_memory_fraction(min(1.0, self._limit / total), 0)
        self._set = True

    def explain(self, failure):
        """Why a job that ran out of GPU memory under the cap failed, else None."""
        if not self._set or type(failure).__name__ != "OutOfMemoryError":
            return None
        return (
            f"OutOfMemoryError: the job needs more GPU memory than the {self._limit / 2**30:.1f} GiB its pod keeps "
            f"for it beside the language model: ask for a smaller one, such as fewer pixels or frames. ({failure})"
        )


class Memory:
    """Measures the job that runs, one at a time. Nothing here ever fails a job."""

    def __init__(self, device, log):
        self._device = device
        self._log = log

    def start(self):
        """Before a job, its model's load included: the peaks restart from what is in use."""
        self._try("reset the peaks of", lambda cuda: cuda.reset_peak_memory_stats())

    def end(self):
        """After a job: its peaks of allocated and of reserved memory, in bytes, or None.

        Then releases PyTorch's cache: the family's process stays up beside the other services,
        which cannot use what it keeps.
        """
        peaks = self._try("read the peaks of", lambda cuda: (cuda.max_memory_allocated(), cuda.max_memory_reserved()))
        self._try("release", lambda cuda: free(self._device))
        return peaks or (None, None)

    def _try(self, what, action):
        try:
            cuda = _cuda(self._device)
            return None if cuda is None else action(cuda)
        except Exception as failure:  # noqa: BLE001 - a measure, not the job
            self._log(f"could not {what} the GPU's memory: {type(failure).__name__}: {failure}")
            return None
`, "codeman_generators/jobs.py": '"""Jobs: submitted, run one at a time in submission order, polled, then fetched and deleted.\n\nStandard library only. A job\'s output is a file in the server\'s own directory, named after the\njob\'s random ID; no request names a path.\n"""\n\nimport collections\nimport hashlib\nimport os\nimport secrets\nimport sys\nimport threading\nimport time\nimport traceback\n\nQUEUED, RUNNING, SUCCEEDED, FAILED, CANCELLED = "queued", "running", "succeeded", "failed", "cancelled"\nFINISHED = frozenset((SUCCEEDED, FAILED, CANCELLED))\n\n# Jobs waiting at most: the gateway keeps its own queue per service (plan step 9).\nMAX_QUEUED = 8\n# A finished job, and its output, is kept this long unless deleted first.\nKEEP_SECONDS = 3600\n# What a failed job\'s error may hold.\nMAX_ERROR = 500\n\n\nclass Busy(Exception):\n    """The queue is full."""\n\n\nclass Cancelled(Exception):\n    """The job was cancelled, or ran past its timeout."""\n\n\nclass Refused(ValueError):\n    """The job\'s input is refused before its model runs on it: the model stays as it was."""\n\n\nclass Output:\n    """A job\'s result: its file, media type and metadata (width, seconds, vertices...)."""\n\n    def __init__(self, path, media_type, metadata=None):\n        self.path = path\n        self.media_type = media_type\n        self.metadata = dict(metadata or {})\n\n\nclass Job:\n    def __init__(self, model, task, params, inputs, clock):\n        self.id = secrets.token_hex(16)\n        self.model = model\n        self.task = task\n        self.params = params\n        self.inputs = inputs\n        self.state = QUEUED\n        self.error = None\n        self.output = None\n        self.size = None\n        self.sha256 = None\n        self.steps = None\n        self.created_at = clock()\n        self.started_at = None\n        self.finished_at = None\n        # Seconds its model took to load, when this job loaded it: the live checks measure it.\n        self.load_seconds = None\n        # PyTorch\'s peaks on the GPU during the job, its model\'s load included, once it ended.\n        self.gpu_allocated_peak_bytes = None\n        self.gpu_reserved_peak_bytes = None\n        self._clock = clock\n        self._cancel = threading.Event()\n        self._timed_out = False\n        self.output_base = None\n\n    def progress(self, step, steps):\n        """Records the step a pipeline finished, and stops the job when cancelled or late.\n\n        Adapters call it between steps; it raises `Cancelled` to stop the pipeline.\n        """\n        self.steps = (step, steps)\n        self.check()\n\n    def check(self):\n        if self._cancel.is_set():\n            raise Cancelled("cancelled")\n        if self.started_at is not None and self._clock() - self.started_at > self.params["timeout"]:\n            self._timed_out = True\n            raise Cancelled(f"ran past its timeout of {self.params[\'timeout\']} seconds")\n\n    def output_path(self, extension):\n        """The path of this job\'s output file, with `extension` such as `.webp`."""\n        return f"{self.output_base}{extension}"\n\n    def describe(self):\n        return {\n            "id": self.id,\n            "model": self.model,\n            "task": self.task,\n            "state": self.state,\n            "created_at": _iso(self.created_at),\n            "started_at": _iso(self.started_at),\n            "finished_at": _iso(self.finished_at),\n            "progress": {"step": self.steps[0], "steps": self.steps[1]} if self.steps else None,\n            "error": self.error,\n            "load_seconds": self.load_seconds,\n            "gpu_allocated_peak_bytes": self.gpu_allocated_peak_bytes,\n            "gpu_reserved_peak_bytes": self.gpu_reserved_peak_bytes,\n            "output": (\n                {\n                    "media_type": self.output.media_type,\n                    "bytes": self.size,\n                    "sha256": self.sha256,\n                    **self.output.metadata,\n                }\n                if self.output\n                else None\n            ),\n        }\n\n\ndef _iso(seconds):\n    if seconds is None:\n        return None\n    return time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime(seconds)) + f".{int(seconds * 1000) % 1000:03d}Z"\n\n\nclass Jobs:\n    """The server\'s jobs, and the one worker thread that runs them.\n\n    `run(job)` loads the job\'s model if needed, generates, writes the output under\n    `job.output_base` and returns an `Output`. `outputs` is a directory the server owns.\n    `memory` measures each job\'s GPU memory (`gpu.Memory`). `prepare(model)` runs before a job\'s\n    model loads, to unload the others; `unload(model)` after a job that failed or was cancelled\n    once its model was at work, which may have left a part of it on the GPU. `explain(failure)`\n    words a job\'s failure, or gives None.\n    """\n\n    def __init__(self, run, outputs, max_queued=MAX_QUEUED, keep_seconds=KEEP_SECONDS, clock=time.time, log=None, memory=None, prepare=None, unload=None, explain=None):\n        self._run = run\n        self._outputs = os.path.realpath(outputs)\n        self._max_queued = max_queued\n        self._keep = keep_seconds\n        self._clock = clock\n        self._log = log or (lambda line: print(line, file=sys.stderr, flush=True))\n        self._memory = memory\n        self._prepare = prepare\n        self._unload = unload\n        self._explain = explain or (lambda failure: None)\n        self._jobs = {}\n        self._queue = collections.deque()\n        self._changed = threading.Condition()\n        # Held while a job runs, and while models are unloaded.\n        self.running = threading.Lock()\n        self._stopping = False\n        self._worker = threading.Thread(target=self._work, name="jobs", daemon=True)\n\n    def start(self):\n        self._worker.start()\n\n    def stop(self, wait=5.0):\n        """Cancels every job and stops the worker; outputs stay until `remove_outputs`."""\n        with self._changed:\n            self._stopping = True\n            for job in self._jobs.values():\n                job._cancel.set()\n            self._changed.notify_all()\n        if self._worker.is_alive():\n            self._worker.join(wait)\n\n    def submit(self, model, task, params, inputs):\n        with self._changed:\n            self._expire()\n            if self._stopping:\n                raise Busy("the server is stopping")\n            if len(self._queue) >= self._max_queued:\n                raise Busy(f"{len(self._queue)} jobs are already waiting")\n            job = Job(model, task, params, inputs, self._clock)\n            job.output_base = os.path.join(self._outputs, job.id)\n            self._jobs[job.id] = job\n            self._queue.append(job)\n            self._changed.notify_all()\n            return job.describe()\n\n    def describe(self, job_id):\n        with self._changed:\n            self._expire()\n            job = self._jobs.get(job_id)\n            return job.describe() if job else None\n\n    def output(self, job_id):\n        """The output\'s path and media type, when the job succeeded; else its state or None."""\n        with self._changed:\n            job = self._jobs.get(job_id)\n            if job is None:\n                return None\n            if job.state != SUCCEEDED:\n                return job.state\n            return job.output.path, job.output.media_type, job.size\n\n    def delete(self, job_id):\n        """Cancels the job if it has not finished, and deletes it and its output."""\n        with self._changed:\n            job = self._jobs.get(job_id)\n            if job is None:\n                return False\n            job._cancel.set()\n            if job.state == QUEUED:\n                self._queue.remove(job)\n                self._finish(job, CANCELLED, None)\n            if job.state in FINISHED:\n                self._forget(job)\n            # A running job is forgotten when it stops.\n            return True\n\n    def counts(self):\n        with self._changed:\n            running = sum(1 for job in self._jobs.values() if job.state == RUNNING)\n            return {"queued": len(self._queue), "running": running}\n\n    def remove_outputs(self):\n        with self._changed:\n            for job in list(self._jobs.values()):\n                self._remove_files(job)\n\n    def _work(self):\n        while True:\n            with self._changed:\n                while not self._queue and not self._stopping:\n                    self._changed.wait()\n                if self._stopping:\n                    return\n                job = self._queue.popleft()\n            with self.running:\n                with self._changed:\n                    if job.state != QUEUED:\n                        continue\n                    job.state = RUNNING\n                    job.started_at = self._clock()\n                result, error, state, touched = None, None, SUCCEEDED, False\n                if self._memory:\n                    self._memory.start()\n                try:\n                    job.check()\n                    if self._prepare:\n                        self._prepare(job.model)\n                        # Again: the job\'s peaks do not count the model unloaded for it.\n                        if self._memory:\n                            self._memory.start()\n                    touched = True\n                    result = self._run(job)\n                    self._check_output(job, result)\n                except Cancelled as stop:\n                    state = FAILED if job._timed_out else CANCELLED\n                    error = f"The job {stop}." if job._timed_out else None\n                except Refused as refusal:\n                    state, touched = FAILED, False\n                    error = f"ValueError: {refusal}"[:MAX_ERROR]\n                except Exception as failure:  # noqa: BLE001 - any failure ends the job, not the server\n                    state = FAILED\n                    error = (self._explain(failure) or f"{type(failure).__name__}: {failure}")[:MAX_ERROR]\n                    self._log(f"job {job.id} failed:\\n{traceback.format_exc()}")\n                size = sha256 = None\n                if state == SUCCEEDED:\n                    size, sha256 = _digest(result.path)\n                # Once the job\'s error is gone, whose frames hold its tensors.\n                peaks = self._memory.end() if self._memory else (None, None)\n                if touched and state != SUCCEEDED:\n                    self._unload_after(job)\n            with self._changed:\n                job.size, job.sha256 = size, sha256\n                job.gpu_allocated_peak_bytes, job.gpu_reserved_peak_bytes = peaks\n                self._finish(job, state, error, result if state == SUCCEEDED else None)\n                if job._cancel.is_set():\n                    self._forget(job)\n                self._log(\n                    f"job {job.id} {job.task} on {job.model}: {job.state} in {job.finished_at - job.started_at:.1f} s"\n                )\n\n    def _unload_after(self, job):\n        """Unloads the model of a job that failed or was cancelled; the job ends as it did."""\n        if not self._unload:\n            return\n        try:\n            self._unload(job.model)\n        except Exception as failure:  # noqa: BLE001 - the job\'s own end stands\n            self._log(f"could not unload {job.model} after job {job.id}: {type(failure).__name__}: {failure}")\n\n    def _check_output(self, job, output):\n        if not isinstance(output, Output):\n            raise TypeError("the adapter returned no output")\n        path = os.path.realpath(output.path)\n        if os.path.dirname(path) != self._outputs or not os.path.basename(path).startswith(job.id + "."):\n            raise ValueError("the adapter wrote its output outside the job\'s file")\n        if not os.path.isfile(path):\n            raise ValueError("the adapter wrote no output")\n        output.path = path\n\n    def _finish(self, job, state, error, output=None):\n        job.state = state\n        job.error = error\n        job.output = output\n        job.finished_at = self._clock()\n        job.inputs = {}\n        if state != SUCCEEDED:\n            self._remove_files(job)\n\n    def _forget(self, job):\n        self._jobs.pop(job.id, None)\n        self._remove_files(job)\n\n    def _remove_files(self, job):\n        for name in os.listdir(self._outputs):\n            if name.startswith(job.id + "."):\n                try:\n                    os.remove(os.path.join(self._outputs, name))\n                except FileNotFoundError:\n                    pass\n\n    def _expire(self):\n        now = self._clock()\n        for job in list(self._jobs.values()):\n            if job.state in FINISHED and now - job.finished_at > self._keep:\n                self._forget(job)\n\n\ndef _digest(path):\n    sha = hashlib.sha256()\n    size = 0\n    with open(path, "rb") as file:\n        for block in iter(lambda: file.read(1 << 20), b""):\n            sha.update(block)\n            size += len(block)\n    return size, sha.hexdigest()\n', "codeman_generators/server.py": `"""Codeman's generator server: one process per family, serving that family's models over HTTP on
localhost or a Unix socket, to the pod's gateway only. Its interface is in
docs/inference/generator-server.md.

Standard library only; each family's adapters import their libraries when a model loads.
"""

import argparse
import hashlib
import json
import os
import re
import shutil
import signal
import socket
import socketserver
import sys
import tempfile
import threading
import time
import urllib.parse
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler

from . import encode, gpu, tasks
from .jobs import Busy, Jobs

# No network at run time: the libraries read only the local directories they are given.
# transformers 5.25 and later would otherwise swap layers for compiled kernels from the Hub on a GPU.
OFFLINE = {
    "HF_HUB_OFFLINE": "1",
    "TRANSFORMERS_OFFLINE": "1",
    "HF_DATASETS_OFFLINE": "1",
    "USE_HUB_KERNELS": "NO",
    "HF_HUB_DISABLE_TELEMETRY": "1",
    "HF_HUB_DISABLE_PROGRESS_BARS": "1",
    "DO_NOT_TRACK": "1",
    "TQDM_DISABLE": "1",
}

FAMILIES = {"diffusers": ("image", "video", "music", "speech"), "triposr": ("3d",)}
# A family's helper model, which its adapter loads beside the served one.
HELPERS = {"triposr": "ZhengPeng7/BiRefNet"}
# Code a family imports from its downloads, checked against the manifest before it runs.
HELPER_CODE = {"triposr": ("birefnet.py", "BiRefNet_config.py")}

MODEL_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,95}/[A-Za-z0-9][A-Za-z0-9._-]{0,95}$")
JOB_ID = r"([0-9a-f]{32})"
ROUTES = [
    ("GET", re.compile(r"^/health$"), "health"),
    ("POST", re.compile(r"^/jobs$"), "submit"),
    ("POST", re.compile(r"^/validate$"), "validate"),
    ("GET", re.compile(rf"^/jobs/{JOB_ID}$"), "describe"),
    ("GET", re.compile(rf"^/jobs/{JOB_ID}/output$"), "output"),
    ("DELETE", re.compile(rf"^/jobs/{JOB_ID}$"), "delete"),
    ("POST", re.compile(r"^/unload$"), "unload"),
]


def log(line):
    print(f"generators: {line}", file=sys.stderr, flush=True)


class Runtime:
    """Where a family's files are, and how it runs: the device and FFmpeg."""

    def __init__(self, family, models, code=None, device="cpu", ffmpeg=None, gpu_cap=None):
        self.family = family
        self.models = os.path.realpath(models)
        self.code = os.path.realpath(code) if code else None
        self.device = device
        self.gpu_cap = gpu.Cap(device, gpu_cap)
        self._ffmpeg = ffmpeg

    def model_directory(self, model):
        if not MODEL_ID.match(model) or ".." in model:
            raise ValueError(f"{model!r} is not a model ID.")
        return os.path.join(self.models, model)

    def code_directory(self, family):
        if not self.code:
            raise RuntimeError(f"The {family} family needs --code, the directory of its code.")
        return os.path.join(self.code, family)

    def helper(self, family):
        return HELPERS[family]

    def ffmpeg(self):
        if self._ffmpeg is None:
            self._ffmpeg = encode.ffmpeg_path()
        return self._ffmpeg


def check_code(runtime, manifest_path):
    """Checks the SHA-256 of every source file the family imports from its downloads."""
    with open(manifest_path, encoding="utf-8") as file:
        manifest = json.load(file)
    family = runtime.family
    expected = []
    for one in manifest["families"].get(family, {}).get("sources", []):
        expected.append((os.path.join(runtime.code_directory(family), one["path"]), one["sha256"]))
    helper = HELPERS.get(family)
    if helper:
        files = {one["path"]: one["sha256"] for one in manifest["models"][helper]["files"]}
        for name in HELPER_CODE[family]:
            expected.append((os.path.join(runtime.model_directory(helper), name), files[name]))
    for path, sha256 in expected:
        with open(path, "rb") as file:
            if hashlib.sha256(file.read()).hexdigest() != sha256:
                raise SystemExit(f"{path} does not match the manifest's SHA-256.")
    return len(expected)


def adapters_of(family):
    if family == "diffusers":
        from .diffusers_family import ADAPTERS
    elif family == "triposr":
        from .triposr_family import ADAPTERS
    else:
        raise ValueError(f"unknown family {family}")
    return ADAPTERS


class Models:
    """The served models, each with its adapter, loaded on its first job: one at a time.

    The host's memory and the GPU's are asked for one model of each family (docs/inference/pods.md),
    so a model's load first unloads the one before it. The same model asked again stays loaded."""

    def __init__(self, runtime, served, fake=()):
        self.runtime = runtime
        self.adapters = {}
        self.states = {}
        self._lock = threading.Lock()
        allowed = FAMILIES[runtime.family]
        for kind, model in served:
            if kind not in allowed:
                raise ValueError(f"The {runtime.family} family serves {', '.join(allowed)}, not {kind}.")
            if kind in fake:
                from .fake import FakeMusic

                adapter = FakeMusic(model, runtime)
            else:
                adapter = adapters_of(runtime.family)[kind](model, runtime)
            self.adapters[model] = adapter
            self.states[model] = "unloaded"

    def kind(self, model):
        adapter = self.adapters.get(model)
        return adapter.kind if adapter else None

    def describe(self):
        with self._lock:
            return {model: {"kind": adapter.kind, "state": self.states[model]} for model, adapter in self.adapters.items()}

    def _state(self, model, state):
        with self._lock:
            self.states[model] = state

    def ensure(self, model):
        adapter = self.adapters[model]
        # The gateway downloads each model once a run asks for it, and sends its jobs after.
        directory = getattr(adapter, "directory", None)
        if directory and not os.path.isdir(directory):
            raise RuntimeError(f"{model} is not in {self.runtime.models}: the gateway has not downloaded it.")
        self.make_room(model)
        if not adapter.loaded:
            self._state(model, "loading")
            try:
                self.runtime.gpu_cap.apply()
                adapter.load()
            except BaseException:
                self._state(model, "failed")
                raise
            self._state(model, "loaded")
        return adapter

    def make_room(self, model):
        """Unloads every other model, before \`model\` loads."""
        for other, adapter in self.adapters.items():
            if other != model and adapter.loaded:
                self.discard(other)

    def discard(self, model):
        """Unloads a model, whatever is left of it; one that failed to load stays \`failed\`."""
        self.adapters[model].unload()
        with self._lock:
            if self.states[model] == "loaded":
                self.states[model] = "unloaded"

    def run(self, job):
        if not self.adapters[job.model].loaded:
            started = time.monotonic()
            self.ensure(job.model)
            job.load_seconds = round(time.monotonic() - started, 3)
        return self.ensure(job.model).run(job)

    def unload(self):
        unloaded = []
        for model, adapter in self.adapters.items():
            if adapter.loaded:
                adapter.unload()
                unloaded.append(model)
            self._state(model, "unloaded")
        return unloaded


class Handler(BaseHTTPRequestHandler):
    server_version = "codeman-generators"
    sys_version = ""
    protocol_version = "HTTP/1.1"

    def log_message(self, format, *args):  # noqa: A002 - BaseHTTPRequestHandler's signature
        pass

    def do_GET(self):
        self._route("GET")

    def do_POST(self):
        self._route("POST")

    def do_DELETE(self):
        self._route("DELETE")

    def _route(self, method):
        path = urllib.parse.urlsplit(self.path).path
        allowed = []
        for verb, pattern, name in ROUTES:
            match = pattern.match(path)
            if match:
                if verb == method:
                    if name not in ("submit", "validate"):
                        self._discard()
                    return getattr(self, name)(*match.groups())
                allowed.append(verb)
        self._discard()
        if allowed:
            return self._json(HTTPStatus.METHOD_NOT_ALLOWED, {"error": "method not allowed"}, {"Allow": ", ".join(allowed)})
        return self._json(HTTPStatus.NOT_FOUND, {"error": "not found"})

    def _json(self, status, body, headers=None):
        data = json.dumps(body).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        for key, value in (headers or {}).items():
            self.send_header(key, value)
        self.end_headers()
        self.wfile.write(data)

    def _discard(self):
        """Reads a body the route does not take, so the connection stays in step."""
        length = self.headers.get("Content-Length", "0")
        if not length.isdigit() or int(length) > 65536:
            self.close_connection = True
        elif int(length):
            self.rfile.read(int(length))

    def _body(self):
        length = self.headers.get("Content-Length")
        if length is None or not length.isdigit():
            self.close_connection = True
            raise RequestError(HTTPStatus.LENGTH_REQUIRED, "Content-Length is required.")
        if int(length) > tasks.MAX_BODY_BYTES:
            self.close_connection = True
            raise RequestError(HTTPStatus.REQUEST_ENTITY_TOO_LARGE, f"The body is larger than {tasks.MAX_BODY_BYTES} bytes.")
        data = self.rfile.read(int(length))
        if self.headers.get_content_type() != "application/json":
            raise RequestError(HTTPStatus.UNSUPPORTED_MEDIA_TYPE, "The body must be application/json.")
        try:
            body = json.loads(data)
        except (UnicodeDecodeError, json.JSONDecodeError):
            raise RequestError(HTTPStatus.BAD_REQUEST, "The body is not JSON.") from None
        if not isinstance(body, dict):
            raise RequestError(HTTPStatus.BAD_REQUEST, "The body must be a JSON object.")
        return body

    def health(self):
        server = self.server
        self._json(
            HTTPStatus.OK,
            {"status": "ok", "family": server.runtime.family, "device": server.runtime.device, "models": server.models.describe(), "jobs": server.jobs.counts()},
        )

    def _checked(self):
        """The request's model, task, parameters and inputs, checked against the task's caps."""
        body = self._body()
        model = body.pop("model", None)
        task = body.pop("task", None)
        kind = self.server.models.kind(model) if isinstance(model, str) else None
        if kind is None:
            raise RequestError(HTTPStatus.NOT_FOUND, "\`model\` is not served here.")
        if tasks.TASKS.get(task) != kind:
            served = [name for name, of in tasks.TASKS.items() if of == kind]
            raise RequestError(HTTPStatus.BAD_REQUEST, f"\`task\` must be {' or '.join(served)} for this model.")
        params, inputs = tasks.validate(task, body)
        return model, task, params, inputs

    def validate(self):
        """Checks a job as \`POST /jobs\` would, without queueing it: the gateway asks before it
        queues a job that may wait for a swap, so a bad parameter never costs one."""
        try:
            model, task, params, _ = self._checked()
        except RequestError as error:
            return self._json(error.status, {"error": str(error)})
        except tasks.Invalid as error:
            return self._json(HTTPStatus.BAD_REQUEST, {"error": str(error)})
        self._json(HTTPStatus.OK, {"model": model, "task": task, "params": params})

    def submit(self):
        server = self.server
        try:
            model, task, params, inputs = self._checked()
            job = server.jobs.submit(model, task, params, inputs)
        except RequestError as error:
            return self._json(error.status, {"error": str(error)})
        except tasks.Invalid as error:
            return self._json(HTTPStatus.BAD_REQUEST, {"error": str(error)})
        except Busy as error:
            return self._json(HTTPStatus.TOO_MANY_REQUESTS, {"error": f"Busy: {error}."}, {"Retry-After": "10"})
        self._json(HTTPStatus.ACCEPTED, job, {"Location": f"/jobs/{job['id']}"})

    def describe(self, job_id):
        job = self.server.jobs.describe(job_id)
        if job is None:
            return self._json(HTTPStatus.NOT_FOUND, {"error": "no such job"})
        self._json(HTTPStatus.OK, job)

    def output(self, job_id):
        found = self.server.jobs.output(job_id)
        if found is None:
            return self._json(HTTPStatus.NOT_FOUND, {"error": "no such job"})
        if isinstance(found, str):
            return self._json(HTTPStatus.CONFLICT, {"error": f"the job is {found}"})
        path, media_type, size = found
        try:
            file = open(path, "rb")
        except FileNotFoundError:
            return self._json(HTTPStatus.NOT_FOUND, {"error": "the output was deleted"})
        with file:
            self.send_response(HTTPStatus.OK)
            self.send_header("Content-Type", media_type)
            self.send_header("Content-Length", str(size))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            shutil.copyfileobj(file, self.wfile, 1 << 20)

    def delete(self, job_id):
        if not self.server.jobs.delete(job_id):
            return self._json(HTTPStatus.NOT_FOUND, {"error": "no such job"})
        self._json(HTTPStatus.OK, {"deleted": job_id})

    def unload(self):
        server = self.server
        if not server.jobs.running.acquire(blocking=False):
            return self._json(HTTPStatus.CONFLICT, {"error": "a job is running"})
        try:
            unloaded = server.models.unload()
        finally:
            server.jobs.running.release()
        self._json(HTTPStatus.OK, {"unloaded": unloaded})


class RequestError(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status


class ThreadingTCPServer(socketserver.ThreadingMixIn, socketserver.TCPServer):
    daemon_threads = True
    allow_reuse_address = True


class ThreadingIPv6Server(ThreadingTCPServer):
    address_family = socket.AF_INET6


class ThreadingUnixServer(socketserver.ThreadingMixIn, socketserver.UnixStreamServer):
    daemon_threads = True


def listen(address):
    """A server on \`unix:<path>\`, \`127.0.0.1:<port>\` or \`[::1]:<port>\`: nowhere else."""
    if address.startswith("unix:"):
        path = address[len("unix:") :]
        if not os.path.isabs(path):
            raise SystemExit("--listen unix: needs an absolute path.")
        if os.path.exists(path):
            raise SystemExit(f"{path} already exists.")
        mask = os.umask(0o077)
        try:
            return ThreadingUnixServer(path, Handler)
        finally:
            os.umask(mask)
    match = re.match(r"^(127\\.0\\.0\\.1|\\[::1\\]):(\\d{1,5})$", address)
    if not match or int(match.group(2)) > 65535:
        raise SystemExit("--listen must be unix:<path>, 127.0.0.1:<port> or [::1]:<port>.")
    host, port = match.group(1), int(match.group(2))
    if host == "[::1]":
        return ThreadingIPv6Server(("::1", port), Handler)
    return ThreadingTCPServer((host, port), Handler)


def build(server, runtime, models, outputs, **jobs):
    """Attaches the models and the jobs to a listening server."""
    server.runtime = runtime
    server.models = models
    server.jobs = Jobs(
        models.run,
        outputs,
        log=log,
        memory=gpu.Memory(runtime.device, log),
        prepare=models.make_room,
        unload=models.discard,
        explain=runtime.gpu_cap.explain,
        **jobs,
    )
    server.jobs.start()
    return server


def parse(argv):
    parser = argparse.ArgumentParser(prog="generators", description=__doc__.splitlines()[0])
    parser.add_argument("--family", required=True, choices=sorted(FAMILIES))
    parser.add_argument("--models", required=True, help="the directory of the weights, <models>/<model ID>/")
    parser.add_argument("--serve", action="append", required=True, metavar="KIND:MODEL", help="a model to serve, and its kind")
    parser.add_argument("--listen", required=True, help="unix:<path>, 127.0.0.1:<port> or [::1]:<port>")
    parser.add_argument("--code", help="the directory of the families' code, <code>/<family>/")
    parser.add_argument("--manifest", help="Codeman's generators manifest, to check the code it imports")
    parser.add_argument("--outputs", help="where the server makes its own output directory")
    parser.add_argument("--device", default="auto", choices=("auto", "cpu", "cuda"))
    parser.add_argument("--gpu-cap-bytes", type=int, help="the most PyTorch may reserve on the GPU, beside the pod's language model")
    parser.add_argument("--threads", type=int, help="torch's CPU threads")
    parser.add_argument("--fake", action="append", default=[], choices=("music",), help="a kind served by a fake model, for the e2e suite")
    parser.add_argument("--preload", action="store_true", help="load the first model served before its first job")
    arguments = parser.parse_args(argv)
    served = []
    for one in arguments.serve:
        kind, _, model = one.partition(":")
        if kind not in tasks.KINDS or not MODEL_ID.match(model):
            parser.error(f"--serve {one!r} is not KIND:MODEL.")
        served.append((kind, model))
    if arguments.gpu_cap_bytes is not None and arguments.gpu_cap_bytes <= 0:
        parser.error("--gpu-cap-bytes is not above 0.")
    arguments.served = served
    return arguments


def device_of(requested):
    if requested != "auto":
        return requested
    import torch

    return "cuda" if torch.cuda.is_available() else "cpu"


def main(argv):
    os.environ.update(OFFLINE)
    arguments = parse(argv)
    device = device_of(arguments.device)
    if arguments.threads:
        import torch

        torch.set_num_threads(arguments.threads)
    runtime = Runtime(arguments.family, arguments.models, arguments.code, device, gpu_cap=arguments.gpu_cap_bytes)
    if arguments.manifest:
        log(f"checked {check_code(runtime, arguments.manifest)} source files against the manifest")
    models = Models(runtime, arguments.served, fake=set(arguments.fake))
    outputs = tempfile.mkdtemp(prefix="generators-", dir=arguments.outputs)
    server = listen(arguments.listen)
    build(server, runtime, models, outputs)
    stopping = threading.Event()

    def stop(signum, frame):
        if not stopping.is_set():
            stopping.set()
            threading.Thread(target=server.shutdown, daemon=True).start()

    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGINT, stop)
    if arguments.preload:

        def preload():
            # One: the process holds one model at a time.
            model = arguments.served[0][1]
            with server.jobs.running:
                try:
                    models.ensure(model)
                except Exception as error:  # noqa: BLE001 - /health reports it as failed
                    log(f"{model} failed to load: {type(error).__name__}: {error}")

        threading.Thread(target=preload, name="preload", daemon=True).start()
    log(f"{arguments.family} on {device}, listening on {arguments.listen}")
    try:
        server.serve_forever(poll_interval=0.5)
    finally:
        server.jobs.stop()
        server.server_close()
        if arguments.listen.startswith("unix:"):
            try:
                os.remove(arguments.listen[len("unix:") :])
            except FileNotFoundError:
                pass
        shutil.rmtree(outputs, ignore_errors=True)
    return 0
`, "codeman_generators/tasks.py": '"""What a job may ask for: each task\'s parameters, their defaults and the server\'s caps.\n\nStandard library only. The tool caps each call too (decision 8 of the plan to generate images,\nvideo, audio and 3D on pods); these caps hold whatever the caller sends.\n"""\n\nimport base64\nimport binascii\nimport math\n\n# The kinds of the plan\'s decision 3, and the tasks each serves.\nTASKS = {\n    "image": "image",\n    "edit": "image",\n    "video": "video",\n    "speech": "speech",\n    "music": "music",\n    "3d": "3d",\n}\n\nKINDS = frozenset(TASKS.values())\n\n# Input images, decoded, and the request body that carries them in base64.\nMAX_IMAGE_BYTES = 16 * 1024 * 1024\nMAX_BODY_BYTES = 24 * 1024 * 1024\n# Pillow refuses a decoded image larger than this, before it allocates it.\nMAX_IMAGE_PIXELS = 4096 * 4096\n\nAUDIO_FORMATS = ("opus", "mp3")\n\n# How long a job may run, in seconds, by task: the default and the cap of `timeout`.\nTIMEOUTS = {\n    "image": 600,\n    "edit": 600,\n    "video": 3600,\n    "speech": 900,\n    "music": 1800,\n    "3d": 900,\n}\n\n# VoxCPM2\'s language model emits 6.25 latent patches a second of audio (its card\'s "LM token\n# rate"); `max_seconds` becomes its `max_len` in patches.\nSPEECH_PATCHES_PER_SECOND = 6.25\n\n\nclass Invalid(ValueError):\n    """A request the server refuses, with a message for the caller."""\n\n\ndef _text(body, key, limit, required=True, default=None):\n    value = body.pop(key, None)\n    if value is None:\n        if required:\n            raise Invalid(f"`{key}` is required.")\n        return default\n    if not isinstance(value, str):\n        raise Invalid(f"`{key}` must be a string.")\n    if required and not value.strip():\n        raise Invalid(f"`{key}` must not be empty.")\n    if len(value) > limit:\n        raise Invalid(f"`{key}` has {len(value)} characters; the limit is {limit}.")\n    return value\n\n\ndef _int(body, key, low, high, default=None, multiple=1):\n    value = body.pop(key, None)\n    if value is None:\n        return default\n    if isinstance(value, bool) or not isinstance(value, int):\n        raise Invalid(f"`{key}` must be an integer.")\n    if value < low or value > high:\n        raise Invalid(f"`{key}` must be between {low} and {high}.")\n    if value % multiple:\n        raise Invalid(f"`{key}` must be a multiple of {multiple}.")\n    return value\n\n\ndef _number(body, key, low, high, default):\n    value = body.pop(key, None)\n    if value is None:\n        return default\n    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):\n        raise Invalid(f"`{key}` must be a number.")\n    if value < low or value > high:\n        raise Invalid(f"`{key}` must be between {low} and {high}.")\n    return float(value)\n\n\ndef _choice(body, key, choices, default):\n    value = body.pop(key, None)\n    if value is None:\n        return default\n    if value not in choices:\n        raise Invalid(f"`{key}` must be one of {\', \'.join(choices)}.")\n    return value\n\n\ndef _image(body, required):\n    value = body.pop("image", None)\n    if value is None:\n        if required:\n            raise Invalid("`image` is required: the input image, in base64.")\n        return None\n    if not isinstance(value, str):\n        raise Invalid("`image` must be a base64 string.")\n    if len(value) > MAX_IMAGE_BYTES * 4 // 3 + 4:\n        raise Invalid(f"`image` is larger than {MAX_IMAGE_BYTES} bytes.")\n    try:\n        data = base64.b64decode(value, validate=True)\n    except (binascii.Error, ValueError):\n        raise Invalid("`image` is not valid base64.") from None\n    if not data:\n        raise Invalid("`image` is empty.")\n    return data\n\n\ndef validate(task, body):\n    """Checks a job\'s parameters against its task\'s caps.\n\n    `body` is the request\'s JSON object without `model` and `task`. Returns the parameters, with\n    their defaults filled in, and the inputs (`image`, as bytes). Unknown keys are refused.\n    """\n    if task not in TASKS:\n        raise Invalid(f"`task` must be one of {\', \'.join(TASKS)}.")\n    body = dict(body)\n    params = {\n        "seed": _int(body, "seed", 0, 2**32 - 1),\n        "timeout": _int(body, "timeout", 1, TIMEOUTS[task], TIMEOUTS[task]),\n    }\n    inputs = {}\n    if task in ("image", "edit"):\n        params["prompt"] = _text(body, "prompt", 4000)\n        params["width"] = _int(body, "width", 64, 2048, multiple=16)\n        params["height"] = _int(body, "height", 64, 2048, multiple=16)\n        params["steps"] = _int(body, "steps", 1, 50, 4)\n        inputs["image"] = _image(body, required=task == "edit")\n    elif task == "video":\n        params["prompt"] = _text(body, "prompt", 4000)\n        params["width"] = _int(body, "width", 64, 1280, multiple=32)\n        params["height"] = _int(body, "height", 64, 1280, multiple=32)\n        params["frames"] = _int(body, "frames", 5, 121, 121)\n        if (params["frames"] - 1) % 4:\n            raise Invalid("`frames` must be 4k + 1: 5, 9, ..., 121.")\n        params["fps"] = _int(body, "fps", 8, 30, 24)\n        params["steps"] = _int(body, "steps", 1, 50, 50)\n        inputs["image"] = _image(body, required=False)\n    elif task == "speech":\n        params["text"] = _text(body, "text", 2000)\n        params["voice"] = _text(body, "voice", 300, required=False)\n        params["max_seconds"] = _int(body, "max_seconds", 1, 120, 30)\n        params["steps"] = _int(body, "steps", 1, 30, 10)\n        params["format"] = _choice(body, "format", AUDIO_FORMATS, "opus")\n    elif task == "music":\n        params["prompt"] = _text(body, "prompt", 1000)\n        params["lyrics"] = _text(body, "lyrics", 4000, required=False, default="")\n        params["seconds"] = _int(body, "seconds", 10, 240, 30)\n        params["steps"] = _int(body, "steps", 1, 60, 8)\n        params["bpm"] = _int(body, "bpm", 30, 300)\n        params["format"] = _choice(body, "format", AUDIO_FORMATS, "opus")\n    else:\n        params["resolution"] = _int(body, "resolution", 32, 512, 256)\n        params["foreground_ratio"] = _number(body, "foreground_ratio", 0.5, 1.0, 0.85)\n        inputs["image"] = _image(body, required=True)\n    if body:\n        raise Invalid(f"Unknown parameters for {task}: {\', \'.join(sorted(map(str, body)))}.")\n    return params, {key: value for key, value in inputs.items() if value is not None}\n\n\ndef speech_patches(max_seconds):\n    """VoxCPM2\'s `max_len` for at most `max_seconds` of speech."""\n    return math.ceil(max_seconds * SPEECH_PATCHES_PER_SECOND)\n\n\ndef fit(width, height, limit, multiple):\n    """An input image\'s size, scaled within `limit` on its longer side and rounded down to\n    `multiple`, for a task that takes its size from the image."""\n    scale = min(1.0, limit / max(width, height))\n    return (\n        max(multiple, int(width * scale) // multiple * multiple),\n        max(multiple, int(height * scale) // multiple * multiple),\n    )\n', "codeman_generators/triposr_family.py": `"""The \`triposr\` family: TripoSR (3D from an image), with Codeman's patches, and BiRefNet to
remove an image's background when it has no alpha channel.

TripoSR's code (\`<code>/triposr/tsr/\`) and BiRefNet's (\`birefnet.py\`, beside its weights) are
the files pinned by SHA-256 in Codeman's manifest. They are imported as they are; the patches of
docs/development/dependencies.md#triposrs-patches are applied around them, at run time:

1. marching cubes from scikit-image, in place of \`torchmcubes\`;
2. \`model.ckpt\` loaded with \`weights_only=True\`, its ViT keys renamed for transformers 5;
3. the ViT-B/16 configuration built here, not downloaded from the Hub;
4. no \`rembg\`: BiRefNet, or the image's own alpha channel;
5. no texture baking: vertex colours;
6. GLB written with trimesh.
"""

import json
import os
import re
import sys
import tempfile
import types

from .diffusers_family import decode_image, seed_of
from .gpu import free
from .jobs import Output

# facebook/dino-vitb16's architecture, which DINOSingleImageTokenizer would download; its
# weights are TripoSR's own, in model.ckpt.
DINO_VITB16 = {
    "architectures": ["ViTModel"],
    "model_type": "vit",
    "hidden_size": 768,
    "num_hidden_layers": 12,
    "num_attention_heads": 12,
    "intermediate_size": 3072,
    "hidden_act": "gelu",
    "hidden_dropout_prob": 0.0,
    "attention_probs_dropout_prob": 0.0,
    "initializer_range": 0.02,
    "layer_norm_eps": 1e-12,
    "image_size": 224,
    "patch_size": 16,
    "num_channels": 3,
    "qkv_bias": True,
}

# transformers 4.x's ViT names in model.ckpt, and transformers 5's, in this order.
VIT_RENAMES = [
    (re.compile(r"^(image_tokenizer\\.model\\.)encoder\\.layer\\.(\\d+)\\."), r"\\1layers.\\2."),
    (re.compile(r"(\\.layers\\.\\d+\\.attention\\.)attention\\.query\\."), r"\\1q_proj."),
    (re.compile(r"(\\.layers\\.\\d+\\.attention\\.)attention\\.key\\."), r"\\1k_proj."),
    (re.compile(r"(\\.layers\\.\\d+\\.attention\\.)attention\\.value\\."), r"\\1v_proj."),
    (re.compile(r"(\\.layers\\.\\d+\\.attention\\.)output\\.dense\\."), r"\\1o_proj."),
    (re.compile(r"(\\.layers\\.\\d+\\.)intermediate\\.dense\\."), r"\\1mlp.fc1."),
    (re.compile(r"(\\.layers\\.\\d+\\.)output\\.dense\\."), r"\\1mlp.fc2."),
]

BIREFNET_SIZE = 1024
CHUNK_SIZE = 8192
# TripoSR's density threshold for the surface (its run.py's default).
THRESHOLD = 25.0


def rename_vit_keys(state):
    """model.ckpt's state dict, with its image encoder's keys in transformers 5's names."""
    renamed = {}
    for key, value in state.items():
        for pattern, replacement in VIT_RENAMES:
            key = pattern.sub(replacement, key)
        renamed[key] = value
    return renamed


def marching_cubes(volume, threshold):
    """\`torchmcubes.marching_cubes\` on scikit-image: vertices in (x, y, z) for a volume indexed
    [z, y, x], which TripoSR's helper reorders, and faces wound so that they face outwards once
    it has: reversing the axes mirrors the mesh, so scikit-image's winding is reversed too."""
    import numpy as np
    import torch
    from skimage import measure

    values = volume.detach().to(torch.float32).cpu().numpy()
    if not values.min() < threshold < values.max():
        raise ValueError("TripoSR found no surface in this image.")
    vertices, faces, _, _ = measure.marching_cubes(values, level=threshold)
    vertices = np.ascontiguousarray(vertices[:, ::-1], dtype=np.float32)
    faces = np.ascontiguousarray(faces[:, ::-1], dtype=np.int64)
    return torch.from_numpy(vertices), torch.from_numpy(faces)


def _refuse(*args, **kwargs):
    raise RuntimeError("rembg is not installed: Codeman removes backgrounds with BiRefNet.")


def install_patches(code):
    """Makes TripoSR's package importable from \`code\` with the patches' stand-ins."""
    torchmcubes = types.ModuleType("torchmcubes")
    torchmcubes.marching_cubes = marching_cubes
    sys.modules["torchmcubes"] = torchmcubes
    rembg = types.ModuleType("rembg")
    rembg.remove = rembg.new_session = _refuse
    sys.modules["rembg"] = rembg
    if code not in sys.path:
        sys.path.insert(0, code)


def import_birefnet(directory):
    """BiRefNet's \`birefnet.py\` from its weights' directory, as a package of its own, without
    transformers' \`trust_remote_code\`: the same pinned file, imported by Codeman."""
    import importlib

    name = "codeman_birefnet"
    if name not in sys.modules:
        package = types.ModuleType(name)
        package.__path__ = [directory]
        sys.modules[name] = package
    sys.dont_write_bytecode = True
    return importlib.import_module(f"{name}.birefnet")


class TripoSR:
    kind = "3d"

    def __init__(self, model, runtime):
        self.model = model
        self.runtime = runtime
        self.directory = runtime.model_directory(model)
        self.helper = runtime.model_directory(runtime.helper("triposr"))
        self.tsr = None
        self.birefnet = None

    @property
    def loaded(self):
        return self.tsr is not None

    def load(self):
        import torch
        from omegaconf import OmegaConf

        install_patches(self.runtime.code_directory("triposr"))
        import tsr.models.tokenizers.image as image_tokenizer
        from tsr.system import TSR

        with tempfile.TemporaryDirectory() as folder:
            config = os.path.join(folder, "config.json")
            with open(config, "w", encoding="utf-8") as file:
                json.dump(DINO_VITB16, file)

            def vit_config(repo_id, filename, **kwargs):
                if (repo_id, filename) != ("facebook/dino-vitb16", "config.json"):
                    raise RuntimeError(f"TripoSR asked the Hub for {repo_id}/{filename}.")
                return config

            image_tokenizer.hf_hub_download = vit_config
            settings = OmegaConf.load(os.path.join(self.directory, "config.yaml"))
            OmegaConf.resolve(settings)
            model = TSR(settings)
        state = torch.load(
            os.path.join(self.directory, "model.ckpt"), map_location="cpu", weights_only=True
        )
        model.load_state_dict(rename_vit_keys(state))
        model.renderer.set_chunk_size(CHUNK_SIZE)
        self.tsr = model.to(self.runtime.device).eval()

    def load_birefnet(self):
        from safetensors.torch import load_file

        module = import_birefnet(self.helper)
        net = module.BiRefNet(bb_pretrained=False)
        net.load_state_dict(load_file(os.path.join(self.helper, "model.safetensors")))
        self.birefnet = net.to(self.runtime.device).eval()
        if self.runtime.device == "cuda":
            self.birefnet = self.birefnet.half()

    def unload(self):
        self.tsr = None
        self.birefnet = None
        free(self.runtime.device)

    def foreground(self, image):
        """The image in RGBA: its own alpha when it has a transparent pixel, else BiRefNet's."""
        from PIL import Image

        if image.mode in ("RGBA", "LA") or (image.mode == "P" and "transparency" in image.info):
            rgba = image.convert("RGBA")
            if rgba.getchannel("A").getextrema()[0] < 255:
                return rgba
        rgb = image.convert("RGB")
        if self.birefnet is None:
            self.load_birefnet()
        mask = self.mask(rgb)
        rgba = rgb.copy()
        rgba.putalpha(mask.resize(rgb.size, Image.BILINEAR))
        return rgba

    def mask(self, rgb):
        import numpy as np
        import torch
        from PIL import Image

        scaled = np.asarray(rgb.resize((BIREFNET_SIZE, BIREFNET_SIZE), Image.BILINEAR), dtype=np.float32) / 255.0
        scaled = (scaled - np.array([0.485, 0.456, 0.406], dtype=np.float32)) / np.array(
            [0.229, 0.224, 0.225], dtype=np.float32
        )
        batch = torch.from_numpy(scaled.transpose(2, 0, 1)).unsqueeze(0).to(self.runtime.device)
        if self.runtime.device == "cuda":
            batch = batch.half()
        with torch.no_grad():
            prediction = self.birefnet(batch)[-1].sigmoid()[0, 0].float().cpu().numpy()
        return Image.fromarray((prediction * 255.0).round().astype(np.uint8), mode="L")

    def run(self, job):
        import numpy as np
        import torch
        from PIL import Image
        from tsr.utils import resize_foreground

        params = job.params
        seed = seed_of(params)
        torch.manual_seed(seed)
        image = decode_image(job.inputs["image"], mode=None)
        image = resize_foreground(self.foreground(image), params["foreground_ratio"])
        job.progress(1, 3)
        pixels = np.asarray(image).astype(np.float32) / 255.0
        pixels = pixels[:, :, :3] * pixels[:, :, 3:4] + (1 - pixels[:, :, 3:4]) * 0.5
        image = Image.fromarray((pixels * 255.0).astype(np.uint8))
        with torch.no_grad():
            codes = self.tsr([image], device=self.runtime.device)
        job.progress(2, 3)
        mesh = self.tsr.extract_mesh(codes, True, resolution=params["resolution"], threshold=THRESHOLD)[0]
        job.progress(3, 3)
        path = job.output_path(".glb")
        mesh.export(path, file_type="glb")
        return Output(
            path,
            "model/gltf-binary",
            {"vertices": int(len(mesh.vertices)), "faces": int(len(mesh.faces)), "seed": seed},
        )


ADAPTERS = {"3d": TripoSR}
` };

// src/gateway/main.ts
import { spawn as spawn3 } from "node:child_process";
import { mkdir as mkdir4 } from "node:fs/promises";
import { join as join6 } from "node:path";
import { rootCertificates as rootCertificates2 } from "node:tls";
import { fileURLToPath as fileURLToPath2 } from "node:url";

// src/e2e.ts
var PODS = { runpod: "runpodPods", salad: "saladPods" };
var PODS_KEYS = Object.values(PODS);
var E2E = false ? redirects(process.env) : void 0;

// src/kinds.ts
var KINDS = ["text", "image", "video", "speech", "music", "3d"];
function isKind(text) {
  return KINDS.includes(text);
}

// src/inference/generator-manifest.ts
var GENERATORS_MANIFEST = "generators/manifest.json";
var GENERATORS_VARIABLE = "CODEMAN_GENERATORS";
var GENERATORS_SWAP_VARIABLE = "CODEMAN_GENERATORS_SWAP";
var GENERATORS_PEAK_VARIABLE = "CODEMAN_GENERATORS_PEAK_BYTES";
var VLLM_SWAP_VARIABLE = "CODEMAN_VLLM_SWAP";
var VLLM_WEIGHTS_VARIABLE = "CODEMAN_VLLM_WEIGHTS_BYTES";
var HOST_MEMORY_VARIABLE = "CODEMAN_HOST_MEMORY_GB";
var GENERATORS_MIN_CUDA = "13.0";
var HOST_MEMORY_MARGIN_BYTES = 2 * 2 ** 30;
function generatorBytes(manifest, models) {
  const size = (model) => (manifest.models[model]?.files ?? []).reduce((total, one) => total + (one.size ?? 0), 0);
  const bytes = /* @__PURE__ */ new Map();
  for (const model of models) {
    const entry = manifest.models[model];
    if (!entry || entry.kind === void 0) continue;
    const helpers = models.filter(
      (one) => manifest.models[one]?.kind === void 0 && manifest.models[one]?.family === entry.family
    );
    bytes.set(
      model,
      [model, ...helpers].reduce((total, one) => total + size(one), 0)
    );
  }
  return bytes;
}
var SHA256 = /^[0-9a-f]{64}$/;
function isObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function isFile(value) {
  return isObject(value) && typeof value.path === "string" && typeof value.url === "string" && typeof value.sha256 === "string" && SHA256.test(value.sha256);
}
function parseManifest(value) {
  const bad = (what) => new Error(`${GENERATORS_MANIFEST} is not valid: ${what}.`);
  if (!isObject(value) || value.version !== 1) throw bad("its version is not 1");
  const { python, families, models } = value;
  if (!isObject(python) || typeof python.release !== "string" || typeof python.publishedAt !== "string" || typeof python.url !== "string" || typeof python.sha256 !== "string" || !SHA256.test(python.sha256)) {
    throw bad("`python` needs a release, its date, a URL and a SHA-256");
  }
  if (!isObject(families) || !isObject(models)) throw bad("it needs `families` and `models`");
  for (const [name, family] of Object.entries(families)) {
    if (!isObject(family) || !isObject(family.locks)) throw bad(`family ${name} has no locks`);
    for (const lock of Object.values(family.locks)) {
      if (!isObject(lock) || typeof lock.path !== "string" || typeof lock.sha256 !== "string") {
        throw bad(`a lock of ${name} needs a path and a SHA-256`);
      }
    }
    if (family.sources !== void 0 && !(Array.isArray(family.sources) && family.sources.every(isFile))) {
      throw bad(`family ${name}'s sources need a path, a URL and a SHA-256 each`);
    }
  }
  for (const [id, model] of Object.entries(models)) {
    if (!isObject(model) || typeof model.family !== "string" || !isObject(families[model.family]) || typeof model.revision !== "string" || !Array.isArray(model.files) || !model.files.every(isFile) || model.kind !== void 0 && (typeof model.kind !== "string" || !isKind(model.kind) || model.kind === "text")) {
      throw bad(
        `model ${id} needs a known family, a revision and its files, and a generator's kind`
      );
    }
  }
  return value;
}
function parseLock(value) {
  if (!isObject(value) || value.version !== 1 || !Array.isArray(value.packages) || !value.packages.every(
    (one) => isObject(one) && typeof one.name === "string" && typeof one.version === "string" && typeof one.url === "string" && typeof one.sha256 === "string" && SHA256.test(one.sha256)
  )) {
    throw new Error(
      "A generator lock is not valid: each package needs a name, a version, a URL and a SHA-256."
    );
  }
  return value;
}

// src/inference/engine.ts
function openAiUsage(body, cachedApart = false) {
  if (typeof body !== "object" || body === null) return void 0;
  const usage = body.usage;
  if (typeof usage !== "object" || usage === null) return void 0;
  const fields = usage;
  const input = count(fields.prompt_tokens);
  const output = count(fields.completion_tokens);
  if (input === void 0 || output === void 0) return void 0;
  const cached = cachedApart ? count(fields.prompt_tokens_details?.cached_tokens) ?? 0 : 0;
  return { input: input + cached, output };
}
function count(value) {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : void 0;
}

// src/inference/ollama.ts
var SINGLE_RUN_IMAGES = /* @__PURE__ */ new Set([
  "ghcr.io/codenergy-dev/codeman-pod@sha256:6a7617fc8772c43600349a971a424bc918982c6d38972e7d1802a1a607e76d27"
]);
var IMAGES_WITHOUT_OLLAMA_SETTINGS = /* @__PURE__ */ new Set([
  ...SINGLE_RUN_IMAGES,
  "ghcr.io/codenergy-dev/codeman-pod@sha256:3252d41775a230249490b5af79aec050151e49c4722bb62f9ce3d247d02f6ca3"
]);
var OLLAMA_URL = "http://127.0.0.1:11434";
var OLLAMA_VERSION = "0.40.10";
var OLLAMA_SERIAL_FAMILIES = /* @__PURE__ */ new Set([
  "mllama",
  "qwen3vl",
  "qwen3vlmoe",
  "qwen35",
  "qwen35moe",
  "qwen3next",
  "lfm2",
  "lfm2moe",
  "nemotron_h",
  "nemotron_h_moe",
  "nemotron_h_omni"
]);
var OLLAMA_SETTINGS = {
  "context-length": { variable: "OLLAMA_CONTEXT_LENGTH", value: { kind: "count", min: 1 } },
  "num-parallel": { variable: "OLLAMA_NUM_PARALLEL", value: { kind: "count", min: 1 } },
  "max-queue": { variable: "OLLAMA_MAX_QUEUE", value: { kind: "count", min: 1 } },
  "flash-attention": { variable: "OLLAMA_FLASH_ATTENTION", value: { kind: "boolean" } },
  "kv-cache-type": {
    variable: "OLLAMA_KV_CACHE_TYPE",
    value: { kind: "choice", values: ["f16", "q8_0", "q4_0"] }
  },
  "gpu-overhead": { variable: "OLLAMA_GPU_OVERHEAD", value: { kind: "count", min: 0 } },
  "sched-spread": { variable: "OLLAMA_SCHED_SPREAD", value: { kind: "boolean" } },
  "load-timeout": { variable: "OLLAMA_LOAD_TIMEOUT", value: { kind: "duration" } }
};
var REFUSED_OLLAMA_SETTINGS = {
  host: "Codeman runs Ollama on the pod's loopback, where only its gateway reaches it",
  origins: "only Codeman's gateway calls Ollama, from the pod's loopback",
  "keep-alive": "Codeman keeps the model loaded for as long as the pod lives",
  models: "Codeman pulls the model where the pod image keeps models, on the disk it sizes for it",
  remotes: "remote models would send the runs' requests off the pod",
  "debug-log-requests": "it writes the runs' requests, with the repository's code in them, to the pod's disk"
};
var DURATION = /^(?:[0-9]+|(?:[0-9]+(?:\.[0-9]+)?(?:h|m|s|ms))+)$/;
function keyOf(written) {
  return written.toLowerCase().replace(/^ollama_/, "").replaceAll("_", "-");
}
function ollamaSetting(key, text) {
  const fail = (error3) => ({ ok: false, error: error3 });
  const setting = OLLAMA_SETTINGS[key];
  if (!setting) {
    const kebab = keyOf(key);
    const refused = REFUSED_OLLAMA_SETTINGS[kebab];
    if (refused) return fail(`\`ollama\` cannot set \`${kebab}\`: ${refused}.`);
    if (kebab !== key && OLLAMA_SETTINGS[kebab]) {
      return fail(
        `\`ollama\` takes its keys in kebab-case, without \`OLLAMA_\`: write \`${kebab}\`, not \`${key}\`.`
      );
    }
    return fail(
      `\`ollama\` does not accept \`${key}\`; it takes ${list(Object.keys(OLLAMA_SETTINGS).map((name) => `\`${name}\``))} (docs/settings/ollama.md).`
    );
  }
  const { value } = setting;
  switch (value.kind) {
    case "count": {
      const number = /^[0-9]+$/.test(text) ? Number(text) : Number.NaN;
      return Number.isSafeInteger(number) && number >= value.min ? { ok: true, value: String(number) } : fail(`\`ollama\`'s \`${key}\` must be a whole number, at least ${value.min}.`);
    }
    case "boolean":
      return text === "true" || text === "false" ? { ok: true, value: text } : fail(`\`ollama\`'s \`${key}\` must be \`true\` or \`false\`.`);
    case "choice":
      return value.values.includes(text) ? { ok: true, value: text } : fail(
        `\`ollama\`'s \`${key}\` must be one of ${value.values.map((v) => `\`${v}\``).join(", ")}.`
      );
    case "duration":
      return DURATION.test(text) ? { ok: true, value: text } : fail(
        `\`ollama\`'s \`${key}\` must be a duration, such as \`10m\` or \`1h30m\`, or whole seconds.`
      );
  }
}
function parseOllamaVariables(text) {
  if (text === void 0 || text.trim() === "") return { ok: true, value: {} };
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, error: "CODEMAN_OLLAMA is not JSON." };
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return { ok: false, error: "CODEMAN_OLLAMA is not an object of variables." };
  }
  const byVariable = new Map(
    Object.entries(OLLAMA_SETTINGS).map(([key, { variable }]) => [variable, key])
  );
  const variables = {};
  for (const [variable, value] of Object.entries(parsed)) {
    const key = byVariable.get(variable);
    if (!key || typeof value !== "string") {
      return { ok: false, error: `CODEMAN_OLLAMA sets \`${variable}\`, which Codeman does not.` };
    }
    const checked = ollamaSetting(key, value);
    if (!checked.ok) return { ok: false, error: `CODEMAN_OLLAMA: ${checked.error}` };
    variables[variable] = checked.value;
  }
  return { ok: true, value: variables };
}
function list(items) {
  return items.length < 2 ? items[0] ?? "" : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}
var MODEL = /^[a-z0-9][a-z0-9._-]*(\/[a-z0-9][a-z0-9._-]*){0,2}(:[a-z0-9][a-z0-9._-]*)?$/i;
var ollama = {
  name: "ollama",
  example: "qwen3-coder:30b",
  isModel: (model) => model.length <= 100 && MODEL.test(model),
  usage: (body) => openAiUsage(body)
};
function ollamaContextLength(show) {
  const info = show?.model_info;
  if (typeof info !== "object" || info === null) return void 0;
  for (const [key, value] of Object.entries(info)) {
    if (key.endsWith(".context_length") && typeof value === "number" && value > 0) return value;
  }
  return void 0;
}

// src/inference/vllm.ts
var MODEL2 = /^[A-Za-z0-9][A-Za-z0-9._-]*(\/[A-Za-z0-9][A-Za-z0-9._-]*)?$/;
var vllm = {
  name: "vllm",
  example: "Qwen/Qwen3-Coder-30B-A3B-Instruct",
  isModel: (model) => model.length <= 100 && MODEL2.test(model),
  usage: (body) => openAiUsage(body)
};
var HUB_NAME = /^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,94}[A-Za-z0-9])?$/;
function isHuggingFaceId(text) {
  const [namespace = "", name = "", ...rest] = text.split("/");
  return rest.length === 0 && [namespace, name].every((part) => HUB_NAME.test(part) && !/--|\.\./.test(part));
}
var VLLM_VERSION = "0.32.0";
var VLLM_MIN_CUDA = "13.0";
var VLLM_PORT = 8e3;
var VLLM_URL = `http://127.0.0.1:${VLLM_PORT}`;
var VLLM_TOOL_PARSERS = [
  "dots",
  "deepseek_v3",
  "deepseek_v31",
  "deepseek_v32",
  "deepseek_v4",
  "deepseek_v41",
  "cohere_command3",
  "cohere_command4",
  "ernie45",
  "glm45",
  "glm47",
  "ling3",
  "granite-20b-fc",
  "granite",
  "granite4",
  "hermes",
  "hf",
  "poolside_v1",
  "hunyuan_a13b",
  "hy_v3",
  "hy_v4",
  "internlm",
  "jamba",
  "lfm2",
  "kimi_k2",
  "kimi_k3",
  "k2_horizon",
  "llama3_json",
  "llama4_json",
  "llama4_pythonic",
  "longcat",
  "mimo",
  "minimax_m2",
  "minimax_m3",
  "minicpm5",
  "mistral",
  "olmo3",
  "plamo3",
  "muse_glimmer",
  "openai",
  "phi4_mini_json",
  "pythonic",
  "qwen3_coder",
  "qwen3_json",
  "qwen3_xml",
  "seed_oss",
  "step3",
  "step3p5",
  "inkling",
  "xlam",
  "gigachat3",
  "functiongemma",
  "gemma4",
  "apertus"
];
var VLLM_REASONING_PARSERS = [
  "deepseek_r1",
  "deepseek_v3",
  "deepseek_v4",
  "deepseek_v41",
  "poolside_v1",
  "cohere_command3",
  "cohere_command4",
  "ernie45",
  "gemma4",
  "glm45",
  "glm47",
  "ling3",
  "openai_gptoss",
  "granite",
  "granite_thinking_parser",
  "hf",
  "holo2",
  "hunyuan_a13b",
  "hy_v3",
  "hy_v4",
  "kimi_k2",
  "kimi_k3",
  "k2_horizon",
  "mimo",
  "minicpmv",
  "minimax_m2",
  "minimax_m2_append_think",
  "minimax_m3",
  "mistral",
  "nemotron_v3",
  "olmo3",
  "plamo3",
  "muse_glimmer",
  "qwen3",
  "seed_oss",
  "step3",
  "step3p5",
  "inkling"
];
var VLLM_SPECULATIVE_METHODS = [
  "mtp",
  "ngram",
  "eagle3",
  "dflash",
  "dspark",
  "draft_model"
];
var DRAFT_MODEL_METHODS = /* @__PURE__ */ new Set([
  "eagle3",
  "dflash",
  "dspark",
  "draft_model"
]);
var VLLM_SETTINGS = {
  "max-model-len": { argument: "--max-model-len", value: { kind: "count", min: 1 } },
  "max-num-seqs": { argument: "--max-num-seqs", value: { kind: "count", min: 1 } },
  "gpu-memory-utilization": { argument: "--gpu-memory-utilization", value: { kind: "fraction" } },
  "kv-cache-dtype": {
    argument: "--kv-cache-dtype",
    value: {
      kind: "choice",
      values: ["auto", "bfloat16", "float16", "fp8", "fp8_e4m3", "fp8_e5m2"]
    }
  },
  "enable-prefix-caching": { argument: "--enable-prefix-caching", value: { kind: "boolean" } },
  "max-num-batched-tokens": {
    argument: "--max-num-batched-tokens",
    value: { kind: "count", min: 1 }
  },
  "tool-call-parser": {
    argument: "--tool-call-parser",
    value: { kind: "choice", values: VLLM_TOOL_PARSERS }
  },
  "reasoning-parser": {
    argument: "--reasoning-parser",
    value: { kind: "choice", values: VLLM_REASONING_PARSERS }
  },
  "speculative-method": {
    argument: "method",
    value: { kind: "choice", values: VLLM_SPECULATIVE_METHODS }
  },
  "speculative-tokens": { argument: "num_speculative_tokens", value: { kind: "count", min: 1 } },
  "speculative-model": { argument: "model", value: { kind: "model" } },
  "language-model-only": { argument: "--language-model-only", value: { kind: "boolean" } },
  "enforce-eager": { argument: "--enforce-eager", value: { kind: "boolean" } },
  "async-scheduling": { argument: "--async-scheduling", value: { kind: "boolean" } }
};
var SPECULATIVE_KEYS = ["speculative-method", "speculative-tokens", "speculative-model"];
var SERVED = "Codeman serves the run's model on the pod's loopback, behind its gateway";
var LOOPBACK = "only Codeman's gateway calls vLLM, from the pod's loopback";
var CODE = "it loads code or files that Codeman does not ship in the pod image";
var DOWNLOADS = "Codeman has vLLM download public models from Hugging Face, onto the pod's disk";
var ONE_GPU = "a pod has one GPU";
var OFF_GPU = "it moves weights or the cache off the GPU, which runs much slower";
var SENDS = "it sends the runs' data, with the repository's code in it, off the pod";
var WRITES = "it writes the runs' requests, with the repository's code in them, to the pod's log";
var REFUSED_VLLM_SETTINGS = {
  host: SERVED,
  port: SERVED,
  uds: SERVED,
  "api-key": SERVED,
  "served-model-name": SERVED,
  model: SERVED,
  "enable-auto-tool-choice": "Codeman always turns it on: its agents work through tool calls",
  "allowed-origins": LOOPBACK,
  "ssl-keyfile": LOOPBACK,
  "root-path": LOOPBACK,
  middleware: CODE,
  "tool-parser-plugin": CODE,
  "reasoning-parser-plugin": CODE,
  "chat-template": CODE,
  "trust-remote-code": "it runs the model repository's code beside the runs' requests",
  "download-dir": DOWNLOADS,
  "load-format": DOWNLOADS,
  "hf-token": DOWNLOADS,
  "tensor-parallel-size": ONE_GPU,
  "pipeline-parallel-size": ONE_GPU,
  "data-parallel-size": ONE_GPU,
  "cpu-offload-gb": OFF_GPU,
  "kv-offloading-size": OFF_GPU,
  "kv-offloading-backend": OFF_GPU,
  "kv-transfer-config": SENDS,
  "kv-events-config": SENDS,
  "otlp-traces-endpoint": SENDS,
  "enable-log-requests": WRITES,
  "enable-log-outputs": WRITES
};
function refusal(key) {
  return REFUSED_VLLM_SETTINGS[key.startsWith("ssl-") ? "ssl-keyfile" : key];
}
function keyOf2(written) {
  return written.toLowerCase().replace(/^--/, "").replaceAll("_", "-");
}
var FRACTION = /^(?:0?\.[0-9]+|0|1|[01]\.[0-9]+)$/;
function vllmSetting(key, text) {
  const fail = (error3) => ({ ok: false, error: error3 });
  const setting = VLLM_SETTINGS[key];
  if (!setting) {
    const kebab = keyOf2(key);
    const refused = refusal(kebab);
    if (refused) return fail(`\`vllm\` cannot set \`${kebab}\`: ${refused}.`);
    if (kebab !== key && VLLM_SETTINGS[kebab]) {
      return fail(
        `\`vllm\` takes its keys in kebab-case, without \`--\`: write \`${kebab}\`, not \`${key}\`.`
      );
    }
    if (kebab === "speculative-config") {
      return fail(
        "`vllm` takes speculative decoding as keys of their own, since the settings file holds no JSON: `speculative-method`, `speculative-tokens` and `speculative-model`."
      );
    }
    return fail(
      `\`vllm\` does not accept \`${key}\`; it takes ${list2(Object.keys(VLLM_SETTINGS).map((name) => `\`${name}\``))} (docs/settings/vllm.md).`
    );
  }
  const { value } = setting;
  switch (value.kind) {
    case "count": {
      const number = /^[0-9]+$/.test(text) ? Number(text) : Number.NaN;
      return Number.isSafeInteger(number) && number >= value.min ? { ok: true, value: String(number) } : fail(`\`vllm\`'s \`${key}\` must be a whole number, at least ${value.min}.`);
    }
    case "fraction": {
      const number = FRACTION.test(text) ? Number(text) : Number.NaN;
      return number > 0 && number <= 1 ? { ok: true, value: String(number) } : fail(`\`vllm\`'s \`${key}\` must be a number above 0 and at most 1, such as \`0.9\`.`);
    }
    case "boolean":
      return text === "true" || text === "false" ? { ok: true, value: text } : fail(`\`vllm\`'s \`${key}\` must be \`true\` or \`false\`.`);
    case "choice":
      if (value.values.includes(text)) return { ok: true, value: text };
      return fail(
        value.values.length > 10 ? `\`vllm\`'s \`${key}\` must be one of vLLM ${VLLM_VERSION}'s, such as \`${value.values.includes("qwen3_xml") ? "qwen3_xml" : "qwen3"}\`, not \`${text}\` (docs/settings/vllm.md).` : `\`vllm\`'s \`${key}\` must be one of ${value.values.map((v) => `\`${v}\``).join(", ")}.`
      );
    case "model":
      return isHuggingFaceId(text) ? { ok: true, value: text } : fail(
        `\`vllm\`'s \`${key}\` must be a Hugging Face model ID, such as \`Qwen/Qwen3-0.6B\`.`
      );
  }
}
function vllmBlockProblem(settings) {
  const method = settings?.["speculative-method"];
  const tokens = settings?.["speculative-tokens"];
  const model = settings?.["speculative-model"];
  if (method === void 0) {
    return tokens !== void 0 || model !== void 0 ? "`vllm`'s `speculative-tokens` and `speculative-model` go with `speculative-method`." : void 0;
  }
  if (tokens === void 0) {
    return `\`vllm\`'s \`speculative-method\` needs \`speculative-tokens\`, the tokens drafted per step, such as \`3\`.`;
  }
  if (DRAFT_MODEL_METHODS.has(method) && model === void 0) {
    return `\`vllm\`'s \`speculative-method: ${method}\` needs \`speculative-model\`, its draft model's Hugging Face ID.`;
  }
  if (!DRAFT_MODEL_METHODS.has(method) && model !== void 0) {
    return `\`vllm\`'s \`speculative-method: ${method}\` takes no \`speculative-model\`.`;
  }
  return void 0;
}
function vllmArguments(settings) {
  const checked = checkedVllm(settings);
  const problem = vllmBlockProblem(checked);
  if (problem) throw new Error(problem);
  const args = [];
  const speculative = {};
  for (const [key, value] of Object.entries(checked)) {
    const setting = VLLM_SETTINGS[key];
    if (SPECULATIVE_KEYS.includes(key)) {
      speculative[setting.argument] = setting.value.kind === "count" ? Number(value) : value;
    } else if (setting.value.kind === "boolean") {
      args.push(value === "true" ? setting.argument : setting.argument.replace(/^--/, "--no-"));
    } else {
      args.push(setting.argument, value);
    }
  }
  if (Object.keys(speculative).length > 0) {
    const { method, num_speculative_tokens, model } = speculative;
    args.push(
      "--speculative-config",
      JSON.stringify({ method, num_speculative_tokens, ...model ? { model } : {} })
    );
  }
  return args;
}
function checkedVllm(settings) {
  const entries = Object.entries(settings ?? {}).map(([key, text]) => {
    const checked = vllmSetting(key, text);
    if (!checked.ok) throw new Error(checked.error);
    return [key, checked.value];
  });
  return Object.fromEntries(entries.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
}
function parseVllmSettings(text) {
  if (text === void 0 || text.trim() === "") return { ok: true, value: {} };
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, error: "CODEMAN_VLLM is not JSON." };
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return { ok: false, error: "CODEMAN_VLLM is not an object of settings." };
  }
  for (const [key, value] of Object.entries(parsed)) {
    if (!VLLM_SETTINGS[key] || typeof value !== "string") {
      return { ok: false, error: `CODEMAN_VLLM sets \`${key}\`, which Codeman does not.` };
    }
  }
  try {
    const value = checkedVllm(parsed);
    const problem = vllmBlockProblem(value);
    if (problem) return { ok: false, error: `CODEMAN_VLLM: ${problem}` };
    return { ok: true, value };
  } catch (error3) {
    return {
      ok: false,
      error: `CODEMAN_VLLM: ${error3 instanceof Error ? error3.message : String(error3)}`
    };
  }
}
function list2(items) {
  return items.length < 2 ? items[0] ?? "" : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

// src/gateway/fit.ts
var FLOOR_CONTEXT = 64e3;
var CONTEXT_STEP = 4096;
var FIT_MARGIN_BYTES = 1024 * 1024 * 1024;
var KV_BYTES = { f16: 2, q8_0: 34 / 32, q4_0: 18 / 32 };
function floorContext(modelContext) {
  return Math.min(FLOOR_CONTEXT, modelContext ?? FLOOR_CONTEXT);
}
function contextCandidates(modelContext) {
  const floor = floorContext(modelContext);
  const top = modelContext ?? floor;
  const contexts = [floor];
  for (let context = (Math.floor(floor / CONTEXT_STEP) + 1) * CONTEXT_STEP; context < top; ) {
    contexts.push(context);
    context += CONTEXT_STEP;
  }
  if (top > floor) contexts.push(top);
  return contexts;
}
function kvBytesPerToken(info, kvCacheType) {
  const architecture = info["general.architecture"];
  if (typeof architecture !== "string") return void 0;
  const field = (name) => info[`${architecture}.${name}`];
  const number = (value) => typeof value === "number" && Number.isFinite(value) && value > 0 ? value : void 0;
  const numbers = (value) => Array.isArray(value) && value.every((item) => typeof item === "number" && item >= 0) ? value : void 0;
  if (field("attention.sliding_window") !== void 0) return void 0;
  const headsKv = field("attention.head_count_kv");
  const headCount = field("attention.head_count");
  const heads = number(headCount) ?? Math.max(0, ...numbers(headCount) ?? []);
  const embedding = number(field("embedding_length"));
  const keyLength = number(field("attention.key_length")) ?? (embedding && heads > 0 ? embedding / heads : void 0);
  const valueLength = number(field("attention.value_length")) ?? keyLength;
  if (!keyLength || !valueLength) return void 0;
  let kvHeads;
  const perLayer = numbers(headsKv);
  if (perLayer) kvHeads = perLayer.reduce((sum, count2) => sum + count2, 0);
  else {
    const blocks = number(field("block_count"));
    const each = number(headsKv);
    const interval = number(field("full_attention_interval"));
    if (blocks && each) kvHeads = Math.floor(blocks / (interval ?? 1)) * each;
  }
  if (!kvHeads) return void 0;
  return kvHeads * (keyLength + valueLength) * (KV_BYTES[kvCacheType ?? "f16"] ?? 2);
}
function estimateContext(candidates, facts) {
  const perToken = kvBytesPerToken(facts.info, facts.kvCacheType);
  if (!perToken || !facts.size || !facts.gpuMemoryGb) return void 0;
  const free = facts.gpuMemoryGb * 2 ** 30 - facts.size - FIT_MARGIN_BYTES - facts.gpuOverhead;
  const tokens = free / (perToken * Math.max(1, facts.parallel));
  return candidates.findLast((context) => context <= tokens) ?? candidates[0];
}
async function searchContext(candidates, start, fits) {
  if (await fits(start)) return start;
  let low = 0;
  let high = candidates.findLastIndex((context) => context < start);
  let best;
  while (low <= high) {
    const middle = low + high >> 1;
    const context = candidates[middle];
    if (await fits(context)) {
      best = context;
      low = middle + 1;
    } else high = middle - 1;
  }
  return best;
}
function placementOf(ps, model, digest) {
  const models = ps?.models;
  if (!Array.isArray(models)) return void 0;
  const entries = models;
  const named = (entry2) => [model, `${model}:latest`].some((name) => entry2.name === name || entry2.model === name);
  const entry = (digest ? entries.find((one) => one.digest === digest) : void 0) ?? entries.find(named) ?? (entries.length === 1 ? entries[0] : void 0);
  if (!entry || typeof entry.size !== "number" || typeof entry.size_vram !== "number") {
    return void 0;
  }
  return {
    size: entry.size,
    sizeVram: entry.size_vram,
    contextLength: typeof entry.context_length === "number" ? entry.context_length : void 0
  };
}
function onGpu(placement) {
  return placement !== void 0 && placement.sizeVram > 0 && placement.sizeVram >= placement.size;
}
function offGpu(placement, gpuOverhead, gpuBytes) {
  return placement !== void 0 && gpuBytes !== void 0 && placement.size > 0 && placement.sizeVram === 0 && placement.size + gpuOverhead < gpuBytes;
}
function requests(parallel) {
  return `${parallel} parallel request${parallel === 1 ? "" : "s"}`;
}
function where(placement, error3) {
  if (!placement) return `Ollama could not load it${error3 ? ` (${error3})` : ""}`;
  const gb2 = (bytes) => (bytes / 1e9).toFixed(1);
  return `Ollama put ${gb2(placement.size - placement.sizeVram)} of its ${gb2(placement.size)} GB off the GPU, which runs much slower`;
}
function explicitMessage(model, parallel, context, placement, error3) {
  return `\`${model}\` does not fit the GPU with ${requests(parallel)} and a context of ${context} tokens: ${where(placement, error3)}. Lower \`context-length\` or \`num-parallel\` in the \`ollama\` settings, set \`kv-cache-type: q8_0\`, or use a GPU with more memory.`;
}
function floorMessage(model, parallel, context, placement, error3) {
  return `\`${model}\` does not fit the GPU with ${requests(parallel)} and a context of ${context} tokens, the least Codeman gives an agent: ${where(placement, error3)}. Give the profile fewer tasks (\`tasks\` or \`max-tasks\`) or set a smaller \`num-parallel\`, set \`kv-cache-type: q8_0\` in the \`ollama\` settings, or use a GPU with more memory.`;
}

// src/gateway/estimate.ts
var GIB = 2 ** 30;
var VLLM_GPU_MEMORY_UTILIZATION = 0.92;

// src/gateway/family.ts
import { spawn } from "node:child_process";
import { rm } from "node:fs/promises";
import { request as httpRequest } from "node:http";
function killed(end) {
  return !end.stopped && (end.signal === "SIGKILL" || end.code === 137);
}
function lastOutput(lines, most = 160) {
  const last = lines.at(-1)?.split("\r").at(-1)?.trim();
  if (!last) return void 0;
  return last.length > most ? `${last.slice(0, most - 1)}\u2026` : last;
}
var FAULT = /Fatal Python error: /;
var THREAD = /^(?:Current thread|Thread|Stack)\b.*\(most recent call first\):\s*$/;
var FRAME = /^File "(.+)", line (\d+) in (.+)$/;
var FAULT_LINES = 400;
var FAULT_FRAMES = 4;
function keptLines(lines, added, most) {
  const all = [...lines, ...added];
  const fault = all.findLastIndex((line) => FAULT.test(line));
  const from = fault >= 0 ? Math.max(Math.min(fault, all.length - most), all.length - FAULT_LINES) : all.length - most;
  return all.slice(Math.max(0, from));
}
function outputExcerpt(lines) {
  const fault = lines.findLastIndex((line2) => FAULT.test(line2));
  if (fault < 0) return lines.slice(-3).join(" / ");
  const dump = lines.slice(fault + 1).map((line2) => line2.trim());
  const current = dump.findIndex((line2) => line2.startsWith("Current thread"));
  const header2 = current >= 0 ? current : dump.findIndex((line2) => THREAD.test(line2));
  const frames = [];
  for (const line2 of header2 >= 0 ? dump.slice(header2 + 1) : []) {
    if (line2 === "" || THREAD.test(line2) || !(FRAME.test(line2) || line2.startsWith("<"))) break;
    frames.push(
      line2.replace(FRAME, (_, path, number, name) => {
        const inPackage = path.split("site-packages/").at(-1) ?? path;
        return `File "${inPackage}", line ${number} in ${name}`;
      })
    );
  }
  const line = lines[fault];
  const fatal = line.slice(line.search(FAULT)).trim();
  if (frames.length === 0) return fatal;
  const shown = frames.slice(0, FAULT_FRAMES);
  const more = frames.length > shown.length ? " / \u2026" : "";
  return `${fatal}, most recent call first: ${shown.join(" / ")}${more}`;
}
function socketRequest(socketPath, method, path, body, signal) {
  return new Promise((resolve, reject) => {
    const outgoing = httpRequest({
      socketPath,
      path,
      method,
      headers: {
        Host: "localhost",
        ...body === void 0 ? {} : { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) }
      },
      ...signal ? { signal } : {}
    });
    outgoing.on("response", resolve);
    outgoing.on("error", reject);
    outgoing.end(body);
  });
}
async function readJson(response) {
  const chunks = [];
  for await (const chunk of response) chunks.push(chunk);
  const text = Buffer.concat(chunks).toString("utf8");
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    value = text;
  }
  return { status: response.statusCode ?? 502, value };
}
var START_MS = 12e4;
var KEPT_LINES = 40;
async function startFamily(family, command, options) {
  await rm(command.socket, { force: true });
  const child = spawn(command.command, command.args, {
    env: command.env,
    stdio: ["ignore", "pipe", "pipe"],
    detached: true
  });
  let lines = [];
  const keep = (stream) => {
    let rest = "";
    stream?.on("data", (chunk) => {
      process.stdout.write(chunk);
      const parts = (rest + chunk.toString("utf8")).split("\n");
      rest = parts.pop() ?? "";
      lines = keptLines(lines, parts, KEPT_LINES);
    });
  };
  keep(child.stdout);
  keep(child.stderr);
  let stopping = false;
  const ended = new Promise((resolve) => {
    child.once(
      "error",
      (error3) => resolve({
        signal: null,
        code: null,
        stopped: stopping,
        lines: [],
        reason: `it could not start: ${error3.message}`
      })
    );
    child.once("exit", (code, signal) => {
      setTimeout(() => {
        const kept = lines.filter((line) => line.trim() !== "");
        const last = outputExcerpt(kept);
        resolve({
          signal,
          code,
          stopped: stopping,
          lines: kept,
          reason: `${stopping ? "it was stopped" : `it exited with ${signal ?? `code ${code}`}`}${last ? `: ${last}` : ""}`
        });
      }, 200);
    });
  });
  const exited = ended.then(({ reason }) => reason);
  let gone;
  void exited.then((reason) => {
    gone = reason;
  });
  const group = (signal) => {
    try {
      process.kill(-child.pid, signal);
    } catch {
      child.kill(signal);
    }
  };
  const process_ = {
    family,
    request: (method, path, body, signal) => socketRequest(command.socket, method, path, body, signal),
    exited,
    ended,
    stop: async () => {
      if (gone !== void 0 || !child.pid) return;
      stopping = true;
      group("SIGTERM");
      const kill = setTimeout(() => group("SIGKILL"), 3e4);
      await exited;
      clearTimeout(kill);
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
      }
    }
  };
  const wait = options.wait ?? ((ms) => new Promise((done) => setTimeout(done, ms)));
  const deadline = Date.now() + (options.startMs ?? START_MS);
  for (; ; ) {
    if (gone !== void 0) throw new Error(`The ${family} generator server stopped: ${gone}`);
    const healthy = await process_.request("GET", "/health").then(async (response) => (await readJson(response)).status === 200).catch(() => false);
    if (healthy) {
      options.log(`The ${family} generator server is up.`);
      return process_;
    }
    if (Date.now() >= deadline) {
      await process_.stop();
      throw new Error(
        `The ${family} generator server did not answer within ${(options.startMs ?? START_MS) / 1e3} s.`
      );
    }
    await wait(250);
  }
}

// src/gateway/gateway.ts
import { createHash, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  createServer,
  request as httpRequest2
} from "node:http";
import { request as httpsRequest } from "node:https";

// src/gateway/usage.ts
function busySpans(records, idleMs, now, samples = []) {
  const spans = merge(records.map((record) => [record.start, (record.end ?? now) + idleMs]));
  const unbilledSpans = [];
  for (let i = 1; i < samples.length; i++) {
    const a = samples[i - 1];
    const b = samples[i];
    if (unbilled(a) && unbilled(b)) unbilledSpans.push([a.at, b.at]);
  }
  return subtract(spans, merge(unbilledSpans));
}
function busyMs(records, idleMs, now, samples = []) {
  return busySpans(records, idleMs, now, samples).reduce((sum, [from, to]) => sum + to - from, 0);
}
function merge(spans) {
  const merged = [];
  for (const [from, to] of [...spans].sort((a, b) => a[0] - b[0])) {
    const last = merged[merged.length - 1];
    if (last && from <= last[1]) last[1] = Math.max(last[1], to);
    else merged.push([from, to]);
  }
  return merged;
}
function subtract(spans, holes) {
  const left = [];
  let first = 0;
  for (const [from, to] of spans) {
    let start = from;
    while (first < holes.length && holes[first][1] <= start) first++;
    for (let i = first; i < holes.length && holes[i][0] < to; i++) {
      const [holeFrom, holeTo] = holes[i];
      if (holeFrom > start) left.push([start, holeFrom]);
      start = Math.max(start, holeTo);
    }
    if (start < to) left.push([start, to]);
  }
  return left;
}
function unbilled(sample) {
  return sample.workers === "starting" || sample.workers === "none";
}
function meterCost(meter, start, records, now, samples = []) {
  const ms = meter.kind === "time" ? Math.max(0, now - start) : busyMs(records, meter.idleMs, now, samples);
  return ms / 1e3 * meter.pricePerSecond;
}
function partsCost(parts) {
  return parts ? parts.processing + parts.idle + parts.start : 0;
}
function podSplit(runs, kept, now, pricePerSecond) {
  const changes = [];
  const span = (from, to, enter, leave) => {
    const end = Math.min(to ?? now, now);
    if (end <= from) return;
    changes.push({ at: from, apply: enter }, { at: end, apply: leave });
  };
  const waiting = /* @__PURE__ */ new Set();
  const open2 = /* @__PURE__ */ new Set();
  const openByTask = /* @__PURE__ */ new Map();
  const processing = /* @__PURE__ */ new Map();
  let inProcess = 0;
  const keepers = /* @__PURE__ */ new Map();
  const count2 = (map, key, delta) => {
    const value = (map.get(key) ?? 0) + delta;
    if (value > 0) map.set(key, value);
    else map.delete(key);
  };
  for (const run of runs) {
    const opened = Math.max(run.opened, run.start);
    const end = run.end === void 0 ? void 0 : Math.max(run.end, opened);
    span(
      run.start,
      opened,
      () => waiting.add(run),
      () => waiting.delete(run)
    );
    span(
      opened,
      end,
      () => {
        open2.add(run);
        count2(openByTask, run.task, 1);
      },
      () => {
        open2.delete(run);
        count2(openByTask, run.task, -1);
      }
    );
    const until = Math.min(end ?? now, now);
    for (const request of run.requests) {
      span(
        Math.max(request.from, opened),
        Math.min(request.to ?? until, until),
        () => {
          count2(processing, run, 1);
          inProcess++;
        },
        () => {
          count2(processing, run, -1);
          inProcess--;
        }
      );
    }
  }
  for (const keep of kept) {
    span(
      keep.from,
      keep.to,
      () => count2(keepers, keep.task, 1),
      () => count2(keepers, keep.task, -1)
    );
  }
  changes.sort((a, b) => a.at - b.at);
  const split = { runs: /* @__PURE__ */ new Map(), kept: /* @__PURE__ */ new Map() };
  for (const run of runs) split.runs.set(run.id, { processing: 0, idle: 0, start: 0 });
  const add = (run, kind, amount2) => {
    const parts = split.runs.get(run.id);
    parts[kind] += amount2;
  };
  for (let i = 0; i < changes.length; ) {
    const at = changes[i].at;
    while (i < changes.length && changes[i].at === at) {
      changes[i].apply();
      i++;
    }
    const next = changes[i]?.at;
    if (next === void 0) break;
    const seconds2 = (next - at) / 1e3;
    if (inProcess > 0) {
      for (const [run, requests3] of processing) {
        add(run, "processing", seconds2 * run.pricePerSecond * requests3 / inProcess);
      }
    } else if (open2.size > 0) {
      for (const run of open2) {
        const runsOfTask = openByTask.get(run.task) ?? 1;
        add(run, "idle", seconds2 * run.pricePerSecond / (openByTask.size * runsOfTask));
      }
    } else if (waiting.size > 0) {
      for (const run of waiting) add(run, "start", seconds2 * run.pricePerSecond / waiting.size);
    } else {
      for (const task of keepers.keys()) {
        split.kept.set(
          task,
          (split.kept.get(task) ?? 0) + seconds2 * pricePerSecond / keepers.size
        );
      }
    }
  }
  return split;
}
function requestTimes(records, now) {
  let processingMs = 0;
  let waitingMs = 0;
  for (const record of records) {
    const end = Math.min(record.end ?? now, now);
    if (record.forwarded !== void 0) processingMs += Math.max(0, end - record.forwarded);
    waitingMs += Math.max(0, Math.min(record.forwarded ?? end, end) - record.start);
  }
  return { processingMs, waitingMs };
}
function summarize(records, meter, start, now, samples = []) {
  let inputTokens = 0;
  let outputTokens = 0;
  let maxInputTokens;
  let rates = 0;
  let measured = 0;
  for (const record of records) {
    inputTokens += record.input ?? 0;
    outputTokens += record.output ?? 0;
    if (record.input !== void 0) maxInputTokens = Math.max(maxInputTokens ?? 0, record.input);
    const from = record.firstByte ?? record.start;
    if (record.streamed && record.output && record.end !== void 0 && record.end > from) {
      rates += record.output / ((record.end - from) / 1e3);
      measured++;
    }
  }
  return {
    requests: records.length,
    inputTokens,
    outputTokens,
    maxInputTokens,
    tokensPerSecond: measured > 0 ? rates / measured : void 0,
    cost: meterCost(meter, start, records, now, samples),
    start,
    end: now,
    ...meter.kind === "busy" ? { busy: busySpans(records, meter.idleMs, now, samples) } : {}
  };
}
var EventReader = class {
  #buffer = "";
  #onData;
  constructor(onData) {
    this.#onData = onData;
  }
  /** Whether the text read so far ends at an event's end. */
  get atBoundary() {
    return this.#buffer === "" && this.#ended;
  }
  #ended = true;
  feed(text) {
    this.#buffer += text;
    const lines = this.#buffer.split(/\r?\n/);
    this.#buffer = lines.pop() ?? "";
    for (const line of lines) {
      this.#ended = line === "";
      if (!line.startsWith("data:")) continue;
      const payload = line.slice(5).trim();
      if (payload === "" || payload === "[DONE]") continue;
      try {
        this.#onData(JSON.parse(payload));
      } catch {
      }
    }
    if (this.#buffer !== "") this.#ended = false;
  }
};

// src/gateway/gateway.ts
var ROUTES = /* @__PURE__ */ new Set(["POST /v1/chat/completions", "POST /v1/completions", "GET /v1/models"]);
var COMPLETIONS = /* @__PURE__ */ new Set(["POST /v1/chat/completions", "POST /v1/completions"]);
var RUN_ROUTE = "/run";
var GENERATORS = /^\/generators(?:\/|$)/;
var TASK = /^\d{1,12}$/;
var GROUP = /^[\w.-]{1,100}$/;
var AGENT = /^[a-z][a-z0-9-]{0,63}$/;
var MAX_BODY_BYTES = 32 * 1024 * 1024;
var KEEP_ALIVE_MS = 2e4;
function sha256(text) {
  return createHash("sha256").update(text).digest("hex");
}
function gatewayBuild(file, node = process.version) {
  try {
    return { node, sha256: createHash("sha256").update(readFileSync(file)).digest("hex") };
  } catch {
    return { node, sha256: void 0 };
  }
}
function matches(token, hash) {
  if (!token || !hash) return false;
  const given = Buffer.from(sha256(token), "hex");
  const expected = Buffer.from(hash, "hex");
  return given.length === expected.length && timingSafeEqual(given, expected);
}
var SPENT = {
  status: 402,
  code: "budget_exceeded",
  message: "This run's budget is spent."
};
function otherStop(message3) {
  return { status: 503, code: "run_stopped", message: message3 };
}
var SILENT = otherStop("This run's job gave no sign of life for too long.");
var RunStopped = class extends Error {
  stop;
  constructor(stop2) {
    super(stop2.message);
    this.stop = stop2;
  }
};
var GATEWAY_VERSION = 2;
var Gateway = class {
  #options;
  #now;
  /** Every run, in the order they started. */
  #runs = [];
  /** When each task kept the pod between its runs. */
  #kept = [];
  #nextId = 1;
  /** The requests forwarded to the engine and not ended yet, which hold a place each. */
  #atEngine = 0;
  /** The requests waiting for a place, first come, first served. */
  #queue = [];
  #parallel;
  /**
   * The supervisor's hold on the engine while the generators have the GPU: completions wait in
   * the queue from its request on, and it is granted once none is at the engine.
   */
  #hold;
  /** The supervisor of a group's pod's generators; none on other pods. */
  generators;
  /** The group of runs that share the pod, as the last run that named one gave it. */
  group;
  /** The last time a request arrived or a run started or ended. */
  lastActivity;
  ready = false;
  contextLength;
  /** The Ollama variables from the pod's settings that it gave Ollama, which the status reports. */
  ollama = {};
  /** The vLLM settings of the pod that it gave vLLM, by key, which the status reports. */
  vllm;
  /** How the pod's model was fitted to its GPU, once it serves; the status reports it. */
  fit;
  /**
   * Why the model could not be served, which `/admin/status` reports; `/health` says only that
   * it failed, since it takes no token.
   */
  failure;
  /**
   * A marker of the failure's cause, which the status reports: `host-cuda` (decision 20) or
   * `host-gpu` (decision 24 of the plan for generators).
   */
  failureCode;
  constructor(options) {
    this.#options = options;
    this.#now = options.now ?? Date.now;
    this.lastActivity = this.#now();
  }
  /**
   * The requests the engine processes at once, its parallel requests as the fit served them
   * (the plan to count a pod's cost by its requests, decision 1): completions beyond them wait in
   * the gateway's queue, so that a request's processing starts when the gateway forwards it.
   * Undefined forwards every request at once, as the agent job's gateway for Serverless does.
   */
  get parallel() {
    return this.#parallel;
  }
  set parallel(value) {
    this.#parallel = value === void 0 ? void 0 : Math.max(1, Math.floor(value));
    this.#drain();
  }
  /** How many completions wait in the queue now. */
  get queued() {
    return this.#queue.length;
  }
  /**
   * Takes a place at the engine for a completion, at once when one is free and nothing waits,
   * else once the requests before it took theirs and one ended. Rejects with the signal's reason
   * when it is aborted first, as when its agent stops waiting or its run stops: it then leaves the
   * queue, and takes no place.
   */
  #take(signal) {
    if (signal.aborted) return Promise.reject(signal.reason);
    if (this.#queue.length === 0 && this.#free()) {
      this.#atEngine++;
      return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
      const waiter = {
        grant: () => {
          signal.removeEventListener("abort", leave);
          this.#atEngine++;
          resolve();
        }
      };
      const leave = () => {
        const index = this.#queue.indexOf(waiter);
        if (index >= 0) this.#queue.splice(index, 1);
        reject(signal.reason);
      };
      signal.addEventListener("abort", leave, { once: true });
      this.#queue.push(waiter);
    });
  }
  /** Frees a place at the engine, and gives it to the first request waiting. */
  #leave() {
    this.#atEngine--;
    this.#grantHold();
    this.#drain();
  }
  #free() {
    if (this.#hold) return false;
    return this.#parallel === void 0 || this.#atEngine < this.#parallel;
  }
  /**
   * The queue as the supervisor holds it while the generators have the GPU (decision 6 of the
   * plan for generators): `hold` resolves once no completion is at the engine, and completions
   * wait from its call on; `release` lets them go to the engine again.
   */
  primaryQueue = {
    hold: () => {
      if (this.#hold) return Promise.reject(new Error("The engine is already held."));
      return new Promise((resolve) => {
        this.#hold = { granted: false, grant: resolve };
        this.#grantHold();
      });
    },
    release: () => {
      this.#hold = void 0;
      this.#drain();
    }
  };
  #grantHold() {
    if (this.#hold && !this.#hold.granted && this.#atEngine === 0) {
      this.#hold.granted = true;
      this.#hold.grant();
    }
  }
  #drain() {
    while (this.#queue.length > 0 && this.#free()) this.#queue.shift().grant();
  }
  /**
   * Starts a run. A run of a task replaces that task's earlier one; a run that names no task
   * replaces every run, as when the gateway served one at a time. A team's agents, which name
   * themselves, run at once: each replaces only its own agent's earlier run, and its task's runs
   * that name no agent.
   */
  startRun(settings) {
    const now = this.#now();
    this.#options.podLog?.addSecret(settings.tokenSha256);
    const task = settings.task ?? "";
    const replaces = (run) => task === "" || run.task === task && (settings.agent === void 0 || run.agent === void 0 || run.agent === settings.agent);
    for (const run of this.#runs) {
      if (!run.closed && replaces(run)) {
        this.#end(run, now);
        run.closed = true;
      }
    }
    this.release(task);
    this.#runs.push({
      ...settings,
      id: this.#nextId++,
      task,
      opened: now,
      active: true,
      records: [],
      samples: [],
      lastActivity: now,
      open: /* @__PURE__ */ new Set()
    });
    if (settings.group) this.group = settings.group;
    this.lastActivity = now;
  }
  /**
   * Records what the provider said of the workers, for each run's busy meter. A request that
   * waits `noWorkerMs` while every sample sees no worker starting or running stops its run;
   * unknown samples neither prove a worker nor its absence.
   */
  observe(sample) {
    for (const run of this.#runs.filter((one) => one.active)) {
      run.samples.push(sample);
      const limit = this.#options.noWorkerMs;
      const waiting = run.records.some((record) => record.end === void 0);
      if (limit === void 0 || sample.workers === void 0) continue;
      if (!waiting || sample.workers !== "none") {
        run.noWorkerSince = void 0;
        continue;
      }
      run.noWorkerSince ??= sample.at;
      if (sample.at - run.noWorkerSince >= limit) {
        const minutes = Math.round(limit / 6e4);
        this.#stop(
          run,
          otherStop(
            `No worker of the endpoint started or ran for ${minutes} minutes while a request waited, as when it has no GPU.`
          )
        );
      }
    }
  }
  /** Stops serving a run: its waiting requests get `stop`'s answer, and so do new ones. */
  #stop(run, stop2) {
    if (!run.active) return;
    this.#end(run, this.#now());
    run.stopped = stop2;
    this.#log(stop2.message);
    for (const abort of run.open) abort.abort(new RunStopped(stop2));
    this.#options.onStop?.(stop2.message);
  }
  #end(run, now) {
    run.active = false;
    run.end ??= now;
    this.lastActivity = now;
    this.generators?.endRun(run.id);
  }
  /**
   * Ends a run, by its token's hash, or the last one: its token stops working. With `keep`, its
   * task keeps the pod for its next run, and is given the pod's time while no run uses it.
   * Returns what the run used. A run already ended or stopped keeps its end, so calling it again,
   * as a key job that retries does, returns the same usage.
   */
  endRun(options = {}) {
    const run = this.#find(options.tokenSha256);
    if (!run) return void 0;
    const now = this.#now();
    this.#end(run, now);
    run.closed = true;
    if (options.keep && run.task && !this.#keepers().includes(run.task)) {
      this.#kept.push({ task: run.task, from: now });
    }
    const usage = this.usage(run.tokenSha256);
    return run.task ? { ...usage, share: this.#share(run.task, now) } : usage;
  }
  /** The task no longer keeps the pod: it does not go on to another run now. */
  release(task) {
    const now = this.#now();
    for (const span of this.#kept) if (span.task === task && span.to === void 0) span.to = now;
  }
  /**
   * What a run, by its token's hash, or the last one, used so far. On a pod, also its processing,
   * idle and start costs, which add up to its cost, and its requests' processing and waiting times.
   */
  usage(tokenSha256) {
    const run = this.#find(tokenSha256);
    if (!run) return void 0;
    const now = run.end ?? this.#now();
    const usage = summarize(run.records, run.meter, run.start, now, run.samples);
    if (run.meter.kind !== "time") return { ...usage, cost: this.#cost(run) };
    const parts = this.#split(this.#now()).runs.get(run.id) ?? { processing: 0, idle: 0, start: 0 };
    const podTime = { ...parts, ...requestTimes(run.records, now) };
    return { ...usage, cost: partsCost(parts), podTime };
  }
  #find(tokenSha256) {
    if (tokenSha256 === void 0) return this.#runs.at(-1);
    return this.#runs.findLast((run) => run.tokenSha256 === tokenSha256);
  }
  /** Whether a run is being served. */
  get serving() {
    return this.#runs.some((run) => run.active);
  }
  /** Whether a run the gateway stopped, for its budget or its silence, waits for its key job. */
  get awaitingClose() {
    return this.#runs.some((run) => run.stopped !== void 0 && !run.closed);
  }
  /**
   * Whether every run the pod served was stopped for its job's silence, one of them still waits
   * for its key job, and no task keeps the pod: the pod then waits less for those key jobs
   * (decision 4 of the plan to stop pods nobody uses sooner).
   */
  get silent() {
    return this.awaitingClose && this.#runs.every((run) => run.stopped === SILENT) && this.#keepers().length === 0;
  }
  /** The runs being served, for the pod's limits. */
  get runs() {
    return this.#runs.filter((run) => run.active).map((run) => ({ deadline: this.#deadline(run), lastActivity: run.lastActivity }));
  }
  /** When the first of the runs' budgets is spent, for a meter that knows in advance. */
  get deadline() {
    const deadlines = this.runs.flatMap(
      (run) => run.deadline === void 0 ? [] : [run.deadline]
    );
    return deadlines.length > 0 ? Math.min(...deadlines) : void 0;
  }
  /**
   * When a pod's run would spend its budget, were it alone from now on: other runs only make it
   * later, so the pod checks again.
   */
  #deadline(run) {
    if (!run.active || run.meter.kind !== "time") return void 0;
    const now = this.#now();
    return now + Math.floor((run.limit - this.#cost(run)) / run.meter.pricePerSecond * 1e3);
  }
  /**
   * Stops the runs whose budget is spent, those whose job signed its life and then gave no sign
   * for `aliveIdleMs`, and the others whose agent made no request for `runIdleMs`, a signing run
   * before its first sign included (decision 7 of the plan to stop pods nobody uses sooner), alone
   * or all together: from then on they take none of the pod's time. Their key jobs still end them
   * and read their usage; a pod left without a run waits for them (`expiry`). Without
   * `aliveIdleMs`, every run gets `runIdleMs`.
   */
  expireRuns(runIdleMs, aliveIdleMs) {
    const now = this.#now();
    for (const run of this.#runs.filter((one) => one.active)) {
      if (!this.#withinBudget(run)) this.#stop(run, SPENT);
      else if (run.lastSign !== void 0 && aliveIdleMs !== void 0) {
        if (now - run.lastSign >= aliveIdleMs) this.#stop(run, SILENT);
      } else if (now - run.lastActivity >= runIdleMs) {
        this.#stop(run, otherStop("This run made no request for too long."));
      }
    }
  }
  /**
   * What a run cost so far: on a pod, its processing, idle and start together; on Serverless,
   * its workers' busy time.
   */
  #cost(run) {
    const now = this.#now();
    if (run.meter.kind === "busy") {
      return meterCost(run.meter, run.start, run.records, run.end ?? now, run.samples);
    }
    return partsCost(this.#split(now).runs.get(run.id));
  }
  /** The pod's split among its runs, by their requests, and the tasks that keep it. */
  #split(now) {
    const runs = [];
    for (const run of this.#runs) {
      if (run.meter.kind !== "time") continue;
      runs.push({
        id: run.id,
        task: run.task,
        start: run.start,
        opened: run.opened,
        end: run.end,
        pricePerSecond: run.meter.pricePerSecond,
        requests: run.records.flatMap(
          (record) => record.forwarded === void 0 ? [] : [{ from: record.forwarded, to: record.end }]
        )
      });
    }
    return podSplit(runs, this.#kept, now, runs.at(-1)?.pricePerSecond ?? 0);
  }
  #share(task, now) {
    const split = this.#split(now);
    let taskCost = split.kept.get(task) ?? 0;
    for (const run of this.#runs) {
      if (run.task === task) taskCost += partsCost(split.runs.get(run.id));
    }
    const tasks = (runs) => [
      ...new Set(runs.map((run) => run.task).filter((one) => one !== ""))
    ];
    return {
      taskCost,
      tasks: tasks(this.#runs),
      active: tasks(this.#runs.filter((run) => run.active)),
      keepers: this.#keepers()
    };
  }
  #keepers() {
    return [...new Set(this.#kept.filter((span) => span.to === void 0).map((s) => s.task))];
  }
  /** Whether a run may still spend. */
  #withinBudget(run) {
    return this.#cost(run) < run.limit;
  }
  status() {
    const active = this.#runs.filter((run) => run.active);
    return {
      version: GATEWAY_VERSION,
      engine: this.#options.engine.name,
      // Optional fields: Codeman reads neither, so older gateways' lack of them changes nothing.
      ...this.#options.build ? { node: this.#options.build.node, gatewaySha256: this.#options.build.sha256 } : {},
      ready: this.ready,
      contextLength: this.contextLength,
      ollama: this.ollama,
      vllm: this.vllm,
      fit: this.fit,
      failure: this.failure,
      // Optional: the host failed the start (`HOST_CUDA` or `HOST_GPU` in host.ts).
      ...this.failureCode ? { failureCode: this.failureCode } : {},
      // Optional: a group's pod's generators (supervisor.ts).
      ...this.generators ? { generators: this.generators.status() } : {},
      serving: this.serving,
      deadline: this.deadline,
      // Optional too: the queue's width and its length now.
      ...this.#parallel === void 0 ? {} : { parallel: this.#parallel, queued: this.queued },
      lastActivity: this.lastActivity,
      group: this.group,
      tasks: [...new Set(this.#runs.map((run) => run.task).filter((task) => task !== ""))],
      active: [...new Set(active.map((run) => run.task).filter((task) => task !== ""))],
      keepers: this.#keepers()
    };
  }
  /** Listens on `host` (the loopback by default) and a free port unless one is given. */
  async listen(host = "127.0.0.1", port = 0) {
    const server = createServer((request, response) => {
      this.handle(request, response).catch((error3) => {
        this.#log(`Request failed: ${error3 instanceof Error ? error3.message : String(error3)}`);
        if (!response.headersSent) send(response, 500, { error: { message: "Gateway error." } });
        else response.end();
      });
    });
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, host, () => {
        server.off("error", reject);
        resolve();
      });
    });
    const address = server.address();
    return { server, url: `http://${host}:${address.port}` };
  }
  async handle(request, response) {
    const path = (request.url ?? "/").split("?")[0] ?? "/";
    const route = `${request.method} ${path}`;
    if (route === "GET /health") {
      return send(response, 200, { ready: this.ready, ...this.failure ? { failed: true } : {} });
    }
    if (path.startsWith("/admin/") || path === "/usage")
      return this.#admin(route, request, response);
    if (route === `GET ${RUN_ROUTE}`) return this.#spend(request, response);
    const generators = GENERATORS.test(path);
    if (!ROUTES.has(route) && !(generators && this.generators)) {
      return send(response, 404, error("Not found."));
    }
    const token = bearer(request);
    const run = this.#runs.findLast((one) => matches(token, one.tokenSha256));
    if (run) this.#options.podLog?.addSecret(token);
    if (run?.stopped) return answer(response, run.stopped);
    if (!run?.active) return send(response, 401, error("Invalid token."));
    this.lastActivity = run.lastActivity = this.#now();
    if (!this.#withinBudget(run)) return answer(response, SPENT);
    if (generators && this.generators) {
      const caller = {
        run: run.id,
        record: () => {
          const record = { start: this.#now() };
          run.records.push(record);
          return record;
        }
      };
      await this.generators.handle(caller, request, response, path);
      this.lastActivity = run.lastActivity = this.#now();
      return;
    }
    if (!this.ready) return send(response, 503, error("The model is not loaded yet."));
    await this.#forward(run, request, response, path);
  }
  /**
   * A run's spend, to its own token, until its key job ends it. A read is not the agent's
   * activity: the agent job watches a silent run too, which must still stop. It is the sign of
   * life of a run that signs its own.
   */
  #spend(request, response) {
    const token = bearer(request);
    const run = this.#runs.findLast((one) => matches(token, one.tokenSha256));
    if (run) this.#options.podLog?.addSecret(token);
    if (!run || run.closed) {
      send(response, 401, error("Invalid token."));
      return;
    }
    if (run.active && run.alive) run.lastSign = this.#now();
    const cost = this.#cost(run);
    const spent = run.stopped === SPENT || cost >= run.limit;
    send(response, 200, { cost, limit: run.limit, spent });
  }
  async #admin(route, request, response) {
    const token = bearer(request);
    if (!matches(token, this.#options.adminSha256)) {
      return send(response, 401, error("Invalid token."));
    }
    const { podLog } = this.#options;
    podLog?.addSecret(token);
    if (route === "GET /usage") return send(response, 200, this.usage() ?? null);
    if (route === "GET /admin/status") return send(response, 200, this.status());
    if (route === "GET /admin/log" && podLog) {
      response.writeHead(200, {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff"
      });
      response.end(podLog.text());
      return;
    }
    if (route === "POST /admin/run") {
      const body = parseJson(await readBody(request, 64 * 1024));
      const run = runSettings(body);
      if (!run) return send(response, 400, error("Invalid run."));
      this.startRun(run);
      if (run.generatorKinds) this.generators?.prepare(run.generatorKinds);
      return send(response, 200, this.status());
    }
    if (route === "POST /admin/end") {
      const body = parseJson(await readBody(request, 64 * 1024)) ?? {};
      const tokenSha256 = typeof body.tokenSha256 === "string" ? body.tokenSha256 : void 0;
      return send(response, 200, this.endRun({ tokenSha256, keep: body.keep === true }) ?? null);
    }
    if (route === "POST /admin/release") {
      const body = parseJson(await readBody(request, 64 * 1024)) ?? {};
      if (typeof body.task !== "string" || !TASK.test(body.task)) {
        return send(response, 400, error("Invalid task."));
      }
      this.release(body.task);
      return send(response, 200, this.status());
    }
    return send(response, 404, error("Not found."));
  }
  async #forward(run, request, response, path) {
    let body;
    let stream = false;
    if (request.method === "POST") {
      const json = parseJson(await readBody(request, MAX_BODY_BYTES));
      if (typeof json !== "object" || json === null) {
        return send(response, 400, error("The body must be a JSON object."));
      }
      const payload = json;
      stream = payload.stream === true;
      if (stream) {
        const options = typeof payload.stream_options === "object" ? payload.stream_options : {};
        payload.stream_options = { ...options, include_usage: true };
      }
      body = JSON.stringify(payload);
    }
    const record = { start: this.#now(), streamed: stream };
    run.records.push(record);
    const queued = COMPLETIONS.has(`${request.method} ${path}`);
    let placed2 = false;
    const abort = new AbortController();
    run.open.add(abort);
    response.on("close", () => {
      if (!response.writableFinished) abort.abort();
    });
    let lastWrite = this.#now();
    const reader = new EventReader((data) => {
      const usage = this.#options.engine.usage(data);
      if (usage) Object.assign(record, usage);
    });
    const keepAlive = stream ? setInterval(
      () => {
        if (this.#now() - lastWrite < (this.#options.keepAliveMs ?? KEEP_ALIVE_MS)) return;
        if (!response.headersSent) response.writeHead(200, SSE_HEADERS);
        if (reader.atBoundary) response.write(": keep-alive\n\n");
        lastWrite = this.#now();
      },
      Math.max(1, Math.floor((this.#options.keepAliveMs ?? KEEP_ALIVE_MS) / 2))
    ) : void 0;
    try {
      if (queued) {
        await this.#take(abort.signal);
        placed2 = true;
        if (!run.active) {
          record.end = this.#now();
          const stop2 = run.stopped;
          const body2 = stop2 ? error(stop2.message, stop2.code) : error("Invalid token.");
          if (!response.headersSent) send(response, stop2 ? stop2.status : 401, body2);
          else response.end(`data: ${JSON.stringify(body2)}

`);
          return;
        }
      }
      record.forwarded = this.#now();
      const reach = this.#options.send ?? this.#http;
      const upstream = await reach({
        method: request.method ?? "GET",
        path,
        body,
        signal: abort.signal
      });
      const contentType = upstream.contentType ?? "application/json";
      const status = upstream.status;
      const decoder = new TextDecoder();
      const decode = (chunk) => typeof chunk === "string" ? chunk : decoder.decode(chunk, { stream: true });
      if (status < 200 || status >= 300) {
        let text2 = "";
        for await (const chunk of upstream.body) {
          if (text2.length < 4e3) text2 += decode(chunk);
        }
        text2 = text2.slice(0, 4e3);
        record.end = this.#now();
        if (response.headersSent) {
          response.end(
            `data: ${JSON.stringify(error(text2 || "Engine error.", `upstream_${status}`))}

`
          );
        } else {
          response.writeHead(status, { "Content-Type": contentType });
          response.end(text2);
        }
        return;
      }
      if (!response.headersSent) {
        response.writeHead(status, { "Content-Type": contentType, "Cache-Control": "no-cache" });
      }
      let text = "";
      for await (const chunk of upstream.body) {
        record.firstByte ??= this.#now();
        const part = decode(chunk);
        if (stream) reader.feed(part);
        else text += part;
        response.write(chunk);
        lastWrite = this.#now();
      }
      record.end = this.#now();
      if (!stream) {
        const usage = this.#options.engine.usage(parseJson(text));
        if (usage) Object.assign(record, usage);
      }
      response.end();
    } catch (failure) {
      record.end ??= this.#now();
      const reason = abort.signal.reason;
      const stop2 = reason instanceof RunStopped ? reason.stop : void 0;
      if (abort.signal.aborted && !stop2) return;
      if (!stop2) {
        this.#log(
          `The engine failed: ${failure instanceof Error ? failure.message : String(failure)}`
        );
      }
      const body2 = stop2 ? error(stop2.message, stop2.code) : error("The engine did not answer.");
      if (!response.headersSent) send(response, stop2 ? stop2.status : 502, body2);
      else response.end(`data: ${JSON.stringify(body2)}

`);
    } finally {
      if (placed2) this.#leave();
      run.open.delete(abort);
      clearInterval(keepAlive);
      this.lastActivity = run.lastActivity = this.#now();
    }
  }
  /** The engine at `upstream`, over HTTP. */
  #http = async (request) => {
    const response = await forward(`${this.#options.upstream}${request.path.slice("/v1".length)}`, {
      method: request.method,
      headers: {
        ...request.body === void 0 ? {} : { "Content-Type": "application/json" },
        ...this.#options.upstreamHeaders
      },
      body: request.body,
      signal: request.signal
    });
    return {
      status: response.statusCode ?? 502,
      contentType: header(response.headers["content-type"]),
      body: response
    };
  };
  #log(message3) {
    this.#options.log?.(message3);
  }
};
function forward(url, options) {
  const request = url.startsWith("https:") ? httpsRequest : httpRequest2;
  return new Promise((resolve, reject) => {
    const outgoing = request(url, {
      method: options.method,
      headers: options.headers,
      signal: options.signal
    });
    outgoing.on("response", resolve);
    outgoing.on("error", reject);
    outgoing.end(options.body);
  });
}
function header(value) {
  return Array.isArray(value) ? value[0] : value;
}
var SSE_HEADERS = {
  "Content-Type": "text/event-stream",
  "Cache-Control": "no-cache",
  Connection: "keep-alive"
};
function error(message3, code) {
  return { error: { message: `Codeman gateway: ${message3}`, ...code ? { code } : {} } };
}
function answer(response, stop2) {
  send(response, stop2.status, error(stop2.message, stop2.code));
}
function send(response, status, body) {
  response.writeHead(status, { "Content-Type": "application/json" });
  response.end(JSON.stringify(body));
}
function bearer(request) {
  const header2 = request.headers.authorization ?? "";
  return /^Bearer (\S+)$/.exec(header2)?.[1];
}
async function readBody(request, max) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > max) throw new Error("The request body is too large.");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}
function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return void 0;
  }
}
function runSettings(body) {
  if (typeof body !== "object" || body === null) return void 0;
  const {
    tokenSha256,
    limit,
    start,
    pricePerSecond,
    idleSeconds,
    task,
    group,
    agent,
    alive,
    generatorKinds
  } = body;
  const positive2 = (value) => typeof value === "number" && Number.isFinite(value) && value > 0;
  if (typeof tokenSha256 !== "string" || !/^[0-9a-f]{64}$/.test(tokenSha256)) return void 0;
  if (!positive2(limit) || !positive2(start) || !positive2(pricePerSecond)) return void 0;
  if (task !== void 0 && (typeof task !== "string" || !TASK.test(task))) return void 0;
  if (group !== void 0 && (typeof group !== "string" || !GROUP.test(group))) return void 0;
  if (agent !== void 0 && (typeof agent !== "string" || !AGENT.test(agent) || !task)) {
    return void 0;
  }
  if (alive !== void 0 && typeof alive !== "boolean") return void 0;
  if (generatorKinds !== void 0 && (!Array.isArray(generatorKinds) || generatorKinds.length > 16 || !generatorKinds.every((kind) => typeof kind === "string" && isKind(kind) && kind !== "text"))) {
    return void 0;
  }
  const kinds = [...new Set(generatorKinds)];
  const named = {
    ...task ? { task } : {},
    ...group ? { group } : {},
    ...agent ? { agent } : {},
    ...alive ? { alive: true } : {},
    ...kinds.length > 0 ? { generatorKinds: kinds } : {}
  };
  if (idleSeconds === void 0) {
    return { tokenSha256, limit, start, meter: { kind: "time", pricePerSecond }, ...named };
  }
  if (typeof idleSeconds !== "number" || !Number.isFinite(idleSeconds) || idleSeconds < 0) {
    return void 0;
  }
  return {
    tokenSha256,
    limit,
    start,
    meter: { kind: "busy", pricePerSecond, idleMs: idleSeconds * 1e3 },
    ...named
  };
}

// src/gateway/generators.ts
import { execFile, spawn as spawn2 } from "node:child_process";
import { createHash as createHash2, randomBytes } from "node:crypto";
import { mkdir, open, readFile as readFile2, rename, rm as rm2, stat, statfs, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join as join3, normalize, sep } from "node:path";

// src/inference/generators.ts
var MIB = 2 ** 20;
var GENERATOR_PEAKS = {
  "black-forest-labs/FLUX.2-klein-4B": 9735 * MIB,
  "Wan-AI/Wan2.2-TI2V-5B-Diffusers": 26716 * MIB,
  "openbmb/VoxCPM2": 6943 * MIB,
  "ACE-Music/acestep-v15-xl-turbo-diffusers": 9792 * MIB,
  "stabilityai/TripoSR": 4750 * MIB
};
var GENERATOR_IDLE = {
  "black-forest-labs/FLUX.2-klein-4B": 1757 * MIB,
  "Wan-AI/Wan2.2-TI2V-5B-Diffusers": 2129 * MIB,
  "openbmb/VoxCPM2": 7057 * MIB,
  "ACE-Music/acestep-v15-xl-turbo-diffusers": 2313 * MIB,
  "stabilityai/TripoSR": 3957 * MIB
};
var OUTSIDE_PYTORCH_BYTES = 768 * MIB;
function heldByFamily(models, peaks, idle, familyOf) {
  const families = /* @__PURE__ */ new Map();
  for (const model of models) {
    const family = familyOf(model);
    families.set(family, [...families.get(family) ?? [], model]);
  }
  return new Map(
    [...families].map(([family, own]) => {
      const peak = Math.max(...own.map((model) => peaks[model] ?? 0));
      const known = own.every((model) => idle[model] !== void 0);
      return [
        family,
        { peak, idle: known ? Math.max(...own.map((model) => idle[model] ?? 0)) : peak }
      ];
    })
  );
}
function generatorCaps(facts) {
  const { generators, keptBytes, peaks = GENERATOR_PEAKS, idle = GENERATOR_IDLE } = facts;
  const familyOf = new Map(generators.map(({ model, family }) => [model, family]));
  const held = heldByFamily([...familyOf.keys()], peaks, idle, (one) => familyOf.get(one) ?? one);
  const allIdle = [...held.values()].reduce((total, family) => total + family.idle, 0);
  return new Map(
    [...held].map(([family, own]) => [
      family,
      Math.floor(keptBytes - (allIdle - own.idle) - OUTSIDE_PYTORCH_BYTES)
    ]).filter(([, cap]) => cap > 0)
  );
}

// src/gateway/host.ts
import { constants } from "node:fs";
import { access, readdir, readFile } from "node:fs/promises";
import { delimiter, join } from "node:path";

// src/inference/gpu.ts
var DEFAULT_HOSTS = ["secure"];
var RUNPOD_PHASE_WORDS = {
  order: ["allocating", "downloading", "running"],
  doing: {
    allocating: "provisioning",
    downloading: "starting (pulling its image and starting its container)",
    creating: "creating its container",
    running: "running its container",
    stopping: "stopping its container"
  },
  names: {
    allocating: "provisioning",
    downloading: "starting",
    creating: "creating",
    running: "running",
    stopping: "stopping"
  }
};
function compareCuda(a, b) {
  const [aMajor = 0, aMinor = 0] = a.split(".").map(Number);
  const [bMajor = 0, bMinor = 0] = b.split(".").map(Number);
  return aMajor - bMajor || aMinor - bMinor;
}
var PodUnavailable = class extends Error {
};

// src/inference/runpod.ts
var API = "https://api.runpod.io/v2";
var HOUR_MS = 36e5;
var STATUS = {
  PROVISIONING: "starting",
  STARTING: "starting",
  RUNNING: "running",
  EXITED: "stopped",
  ERROR: "failed",
  TERMINATED: "terminated"
};
var PHASES = {
  PROVISIONING: "allocating",
  STARTING: "downloading",
  RUNNING: "running"
};
var CLOUDS = {
  secure: "SECURE",
  community: "COMMUNITY"
};
var CLOUD_NAMES = {
  secure: "Secure Cloud",
  community: "Community Cloud"
};
var PRIORITIES = ["on-demand"];
var Runpod = class {
  name = "runpod";
  pods;
  serverless;
  #apiKey;
  #fetch;
  #now;
  /** The catalog's GPU types, by ID, as read so far. */
  #gpus = /* @__PURE__ */ new Map();
  constructor(apiKey, fetchFn = fetch, now = () => /* @__PURE__ */ new Date()) {
    this.#apiKey = apiKey;
    this.#fetch = fetchFn;
    this.#now = now;
    this.pods = {
      phaseWords: RUNPOD_PHASE_WORDS,
      replacesSlowPods: true,
      price: (gpuType, host) => this.#podPrice(gpuType, host),
      memory: async (gpuType) => {
        const memory = (await this.#gpu(gpuType))?.memory;
        return typeof memory === "number" && memory > 0 ? memory : void 0;
      },
      cudaVersions: (gpuType, min, host) => this.#cudaVersions(gpuType, min, host),
      hostMemoryRoom: async (gpuType, hostMemoryGb, host = "secure", minCuda) => {
        const gpu = await this.#availability(gpuType, host, minCuda, hostMemoryGb);
        return !!gpu && gpu[host] !== false && hasRoom(gpu);
      },
      create: (spec) => this.#createPod(spec),
      get: (id) => this.#getPod(id),
      list: (env) => this.#listPods(env),
      terminate: (id) => this.#terminatePod(id),
      pullStuck: (id) => this.#pullStuck(id),
      url: async (id, port) => `https://${id}-${port}.proxy.runpod.net`,
      billing: (ids, since) => this.#podBilling(ids, since)
    };
    this.serverless = {
      endpoint: (id) => this.#endpoint(id),
      price: (id) => this.#serverlessPrice(id),
      queueUrl: (id) => `https://api.runpod.ai/v2/${encodeURIComponent(id)}`
    };
  }
  /**
   * `GET /v2/billing`, by hour: the account's total for each hour from `start` (UTC). The API
   * snaps the window to whole hours, and takes `startTime` only with `endTime`.
   */
  async billedHours(start, end) {
    const from = new Date(start.getTime() - start.getTime() % HOUR_MS);
    const to = new Date(Math.ceil(end.getTime() / HOUR_MS) * HOUR_MS);
    const response = await this.#request(`/billing?bucketSize=hour&${window(from, to)}`);
    const hours = /* @__PURE__ */ new Map();
    for (const record of response.records ?? []) {
      const at = Date.parse(record.startTime ?? "");
      if (!Number.isFinite(at) || at < from.getTime()) continue;
      const hour = at - at % HOUR_MS;
      hours.set(hour, (hours.get(hour) ?? 0) + amount(record.totalAmount));
    }
    return hours;
  }
  /**
   * The last lines of a pod's log, `GET /v2/pods/{id}/logs` (docs/web/runpod/stream-pod-logs.md):
   * `source` `system`, the host's lifecycle stream, or `container`, its output; at most `tail` past
   * lines. The stream stays open after them, so it is read until it is idle for `idleMs` or
   * `timeoutMs` passes, then closed. Throws when Runpod answers an error, or nothing within
   * `timeoutMs`; its message leaves out the pod's ID.
   */
  async podLog(id, options) {
    return (await this.#readLog(id, options)).lines;
  }
  /**
   * Whether a pod's system log, read once, shows layers `Waiting` and none that progressed. Throws
   * when the log cannot be read, or not wholly: a line left out may be the progress.
   */
  async #pullStuck(id) {
    const { lines, whole } = await this.#readLog(id, {
      source: "system",
      tail: MAX_LOG_LINES,
      timeoutMs: PULL_LOG_MS,
      idleMs: PULL_LOG_IDLE_MS
    });
    if (!whole) throw new Error("The pod's system log could not be read wholly.");
    return lines.some(({ line }) => PULL_LINE.waiting.test(line)) && !lines.some(({ line }) => PULL_LINE.progress.test(line));
  }
  /**
   * `podLog`'s lines, and whether they are `whole`: read until the stream ended or was idle, not
   * cut by the time, the size or a broken connection.
   */
  async #readLog(id, options) {
    const { source, tail, timeoutMs, idleMs } = options;
    const controller = new AbortController();
    const stopped = new Promise(
      (resolve) => controller.signal.addEventListener("abort", () => resolve("stopped"), { once: true })
    );
    const total = setTimeout(() => controller.abort(), timeoutMs);
    let idle;
    let idled = false;
    let whole = false;
    const lines = [];
    let reader;
    try {
      const answer2 = await Promise.race([
        this.#fetch(
          `${API}/pods/${encodeURIComponent(id)}/logs?source=${source}&tail=${Math.max(0, Math.min(5e3, Math.floor(tail)))}`,
          {
            headers: { Authorization: `Bearer ${this.#apiKey}`, Accept: "text/event-stream" },
            signal: controller.signal
          }
        ),
        stopped
      ]);
      if (answer2 === "stopped") {
        throw new Error(
          `Runpod GET /pods/.../logs did not answer within ${Math.round(timeoutMs / 1e3)} s.`
        );
      }
      if (!answer2.ok) {
        const problem = describeProblem(await answer2.text().catch(() => ""));
        throw new RunpodError(
          `Runpod GET /pods/.../logs failed with ${answer2.status}${problem ? `: ${problem}` : "."}`,
          answer2.status
        );
      }
      if (!answer2.body) return { lines, whole: true };
      reader = answer2.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let bytes = 0;
      const arm = () => {
        clearTimeout(idle);
        idle = setTimeout(() => {
          idled = true;
          controller.abort();
        }, idleMs);
      };
      arm();
      while (lines.length < MAX_LOG_LINES && bytes < MAX_LOG_BYTES) {
        const chunk = await Promise.race([reader.read(), stopped]).catch(() => "stopped");
        if (chunk === "stopped" || chunk.done) {
          whole = chunk === "stopped" ? idled : true;
          break;
        }
        bytes += chunk.value.byteLength;
        buffer += decoder.decode(chunk.value, { stream: true });
        const events = buffer.split(/\r?\n\r?\n/);
        buffer = events.pop() ?? "";
        for (const event of events) lines.push(...logEvent(event));
        arm();
      }
      lines.push(...logEvent(buffer));
      return { lines: lines.slice(0, MAX_LOG_LINES), whole };
    } finally {
      clearTimeout(total);
      clearTimeout(idle);
      controller.abort();
      reader?.cancel().catch(() => void 0);
    }
  }
  /** A GPU type from Runpod's catalog, read once per type; undefined when Runpod has none. */
  #gpu(gpuType) {
    let gpu = this.#gpus.get(gpuType);
    if (!gpu) {
      gpu = this.#request(
        `/catalog/gpus/${encodeURIComponent(gpuType)}`,
        "GET",
        void 0,
        [404]
      );
      gpu.catch(() => this.#gpus.delete(gpuType));
      this.#gpus.set(gpuType, gpu);
    }
    return gpu;
  }
  async #podPrice(gpuType, host = "secure") {
    const gpu = await this.#gpu(gpuType);
    if (!gpu) {
      throw new Error(
        `Runpod has no GPU type "${gpuType}". \`gpu\` takes the GPU's ID, such as "NVIDIA RTX A6000", not its display name; see https://docs.runpod.io/references/gpu-types.`
      );
    }
    const hourly = gpu.price?.[host];
    if (gpu[host] === false || typeof hourly !== "number" || !(hourly > 0)) {
      throw new Error(`Runpod does not offer ${gpuType} on ${CLOUD_NAMES[host]}.`);
    }
    return hourly / 3600;
  }
  /**
   * `GET /v2/catalog/gpus/{id}` with the pods' availability on a cloud, from a CUDA version and on
   * hosts with at least `minRamPerGpu` GB of memory per GPU when given
   * (docs/web/runpod/get-a-gpu-type.md); undefined when Runpod has no such GPU type.
   */
  #availability(gpuType, host, minCudaVersion, minRamPerGpu) {
    const query = [
      `include=AVAILABILITY&product=POD&cloud=${CLOUDS[host]}`,
      ...minCudaVersion ? [`minCudaVersion=${encodeURIComponent(minCudaVersion)}`] : [],
      ...minRamPerGpu ? [`minRamPerGpu=${minRamPerGpu}`] : []
    ].join("&");
    return this.#request(
      `/catalog/gpus/${encodeURIComponent(gpuType)}?${query}`,
      "GET",
      void 0,
      [404]
    );
  }
  /** The CUDA versions a cloud offers from `min`: a missing `cudaVersions` is an empty one. */
  async #cudaVersions(gpuType, min, host = "secure") {
    const gpu = await this.#availability(gpuType, host, min);
    return (gpu?.cudaVersions ?? []).flatMap(
      ({ version, available }) => typeof version === "string" ? [{ version, available: available === true }] : []
    );
  }
  /**
   * Creates the pod on the first cloud of its `hosts` whose hosts have room (decision 9 of the
   * plan for Salad pods). With one kind of host, the pod is created there without asking, as
   * before; with several, the clouds without room, or that do not offer the GPU type, are passed
   * over, and a creation that fails moves on to the next. A `PodUnavailable` when a cloud that
   * offers the GPU type had no room, or answered `400`, Runpod's only sign of no capacity
   * (decision 3 of the plan for falling back to the next profile).
   */
  async #createPod(spec) {
    if (spec.priority !== void 0 && !PRIORITIES.includes(spec.priority)) {
      throw new Error(
        `Runpod offers no pod with the priority \`${spec.priority}\`; it offers ${PRIORITIES.map((p) => `\`${p}\``).join(", ")}.`
      );
    }
    const hosts = spec.hosts ?? DEFAULT_HOSTS;
    const [only] = hosts;
    const problems = [];
    let full = false;
    const create = async (host) => {
      try {
        return await this.#createOn(spec, host);
      } catch (error3) {
        if (hosts.length === 1 && !(error3 instanceof RunpodError && error3.status === 400)) {
          throw error3;
        }
        full ||= error3 instanceof RunpodError && error3.status === 400;
        problems.push(`${CLOUD_NAMES[host]}: ${error3 instanceof Error ? error3.message : error3}`);
        return void 0;
      }
    };
    if (hosts.length === 1 && only) {
      const pod = await create(only);
      if (pod) return pod;
    } else {
      for (const host of hosts) {
        const gpu = await this.#availability(
          spec.gpuType,
          host,
          spec.minCudaVersion,
          spec.hostMemoryGb
        );
        if (!gpu || gpu[host] === false) {
          problems.push(`${CLOUD_NAMES[host]} does not offer it`);
          continue;
        }
        if (!hasRoom(gpu)) {
          full = true;
          problems.push(`${CLOUD_NAMES[host]} has no room`);
          continue;
        }
        const pod = await create(host);
        if (pod) return pod;
      }
    }
    const wants = [
      ...spec.minCudaVersion ? [`CUDA ${spec.minCudaVersion} or newer`] : [],
      ...spec.hostMemoryGb ? [`${spec.hostMemoryGb} GB of host memory`] : []
    ];
    const message3 = `Runpod created no pod with ${spec.gpuType}${wants.length > 0 ? ` and ${wants.join(" and ")}` : ""}: ${problems.join("; ")}.`;
    throw full ? new PodUnavailable(message3) : new Error(message3);
  }
  async #createOn(spec, host) {
    const pod = await this.#request("/pods", "POST", {
      name: spec.name,
      image: spec.image,
      // The command in exec form, its program as the entry point
      // (docs/web/runpod/runpod-rest-api.md#the-containers-command).
      ...spec.command ? { entrypoint: spec.command.slice(0, 1), cmd: spec.command.slice(1) } : {},
      gpu: {
        id: spec.gpuType,
        count: 1,
        ...spec.minCudaVersion ? { minCudaVersion: spec.minCudaVersion } : {},
        // A placement filter: a host with at least this much memory per GPU
        // (docs/web/runpod/create-a-pod.md#the-hosts-memory).
        ...spec.hostMemoryGb ? { minRamPerGpu: spec.hostMemoryGb } : {}
      },
      // Secure Cloud unless the settings' `hosts` allow Community Cloud (decision 1 of the plan
      // for Salad pods, which made decision 6 of the self-hosted inference plan a default).
      cloud: CLOUDS[host],
      env: spec.env,
      ports: [`${spec.port}/http`],
      disk: spec.diskGb
    });
    return { host, ...toPod(pod) };
  }
  async #getPod(id) {
    const pod = await this.#request(`/pods/${encodeURIComponent(id)}`, "GET", void 0, [404]);
    return pod ? toPod(pod) : void 0;
  }
  async #listPods(env) {
    const pods = [];
    let cursor;
    for (let page = 0; page < 100; page++) {
      const response = await this.#request(
        `/pods${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`
      );
      for (const pod of response.pods ?? []) {
        const found = toPod(pod);
        if (Object.entries(env).every(([name, value]) => found.env[name] === value)) {
          pods.push(found);
        }
      }
      cursor = response.pagination?.nextCursor;
      if (!response.pagination?.hasNextPage || !cursor) return pods;
    }
    throw new Error("Too many Runpod pods to list.");
  }
  async #terminatePod(id) {
    await this.#request(`/pods/${encodeURIComponent(id)}`, "DELETE", void 0, [404]);
  }
  /** `GET /v2/billing/pods`, by day, once for every pod; records are per pod per bucket. */
  async #podBilling(ids, since) {
    if (ids.length === 0) return {};
    const start = new Date(
      Date.UTC(since.getUTCFullYear(), since.getUTCMonth(), since.getUTCDate())
    );
    const now = this.#now();
    const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
    const response = await this.#request(
      `/billing/pods?bucketSize=day&${window(start, end)}`
    );
    const wanted = new Set(ids);
    const billed = {};
    for (const record of response.records ?? []) {
      if (!record.podId || !wanted.has(record.podId)) continue;
      billed[record.podId] = (billed[record.podId] ?? 0) + amount(record.totalAmount);
    }
    return billed;
  }
  async #endpoint(id) {
    const endpoint = await this.#request(
      `/serverless/${encodeURIComponent(id)}`
    );
    return {
      id: endpoint.id,
      type: endpoint.type,
      workersMin: endpoint.workers?.min ?? 0,
      workersMax: endpoint.workers?.max ?? 0,
      idleTimeoutSeconds: endpoint.workers?.idleTimeout,
      gpuCount: endpoint.gpu?.count ?? 1,
      env: endpoint.env ?? {}
    };
  }
  /**
   * The flex price of the endpoint's dearest GPU type, times its GPUs per worker: a worker may
   * land on any type of its pools. Throws when no price is listed.
   */
  async #serverlessPrice(id) {
    const endpoint = await this.#request(
      `/serverless/${encodeURIComponent(id)}`
    );
    const pools = new Set(endpoint.gpu?.pools ?? []);
    const excluded = new Set(endpoint.gpu?.excludedTypes ?? []);
    const { gpus } = await this.#request("/catalog/gpus");
    const prices = (gpus ?? []).filter((gpu) => gpu.pool && pools.has(gpu.pool) && !excluded.has(gpu.id)).map((gpu) => gpu.price?.serverless).filter((price) => typeof price === "number" && price > 0);
    if (prices.length === 0)
      throw new Error(`Runpod lists no Serverless price for endpoint ${id}.`);
    return Math.max(...prices) * (endpoint.gpu?.count ?? 1) / 3600;
  }
  async #request(path, method = "GET", body, absent = []) {
    const response = await this.#fetch(`${API}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${this.#apiKey}`,
        ...body === void 0 ? {} : { "Content-Type": "application/json" }
      },
      body: body === void 0 ? null : JSON.stringify(body)
    });
    if (absent.includes(response.status)) return void 0;
    if (!response.ok) {
      const problem = describeProblem(await response.text().catch(() => ""));
      throw new RunpodError(
        `Runpod ${method} ${path.split("?")[0]} failed with ${response.status}${problem ? `: ${problem}` : "."}`,
        response.status
      );
    }
    return response.status === 204 ? void 0 : response.json();
  }
};
var MAX_LOG_LINES = 5e3;
var MAX_LOG_BYTES = 4 * 2 ** 20;
var PULL_LOG_MS = 1e4;
var PULL_LOG_IDLE_MS = 2e3;
var PULL_LINE = {
  /** A layer that waits for its download, as `f2b4ef06ff01 Waiting`. */
  waiting: /\b[0-9a-f]{12}:? Waiting\s*$/,
  /**
   * A layer past its wait, the pull's end, or the container's start. Not `Already exists`: a layer
   * the host had from another image says nothing of this pull.
   */
  progress: /\b(?:Downloading|Verifying Checksum|Download complete|Extracting|Pull complete|start container)\b|\bStatus:/,
  /** A layer's download, as `e21023191ed2 Downloading`: the pull's start, at the first. */
  downloading: /\bDownloading\b/,
  /** A layer pulled, as `e21023191ed2 Pull complete`: the pull's end, at the last. */
  complete: /\bPull complete\b/,
  /** Runpod waiting for the pull before it creates the container. */
  fetching: /\bstill fetching image\b/,
  /** The container's start, as `start container for docker.io/...: begin`. */
  start: /\bstart container\b.*:\s*begin\b/
};
function logEvent(event) {
  const data = event.split(/\r?\n/).filter((field) => field.startsWith("data:")).map((field) => field.slice(5).replace(/^ /, "")).join("\n");
  if (data === "") return [];
  try {
    const parsed = JSON.parse(data);
    if (typeof parsed === "object" && parsed !== null && typeof parsed.line === "string") {
      return [{ line: parsed.line, ...typeof parsed.ts === "string" ? { ts: parsed.ts } : {} }];
    }
  } catch {
  }
  return [{ line: data }];
}
var RunpodError = class extends Error {
  status;
  constructor(message3, status) {
    super(message3);
    this.status = status;
  }
};
function hasRoom(gpu) {
  return !!gpu.availability && gpu.availability !== "NONE";
}
function toPod(pod) {
  const createdAt = new Date(pod.createdAt);
  const started = typeof pod.startedAt === "string" ? Date.parse(pod.startedAt) : Number.NaN;
  const phase = PHASES[pod.status] === "downloading" && Number.isFinite(started) ? "running" : PHASES[pod.status];
  const phaseSince = phase === "allocating" ? createdAt : phase === "running" && Number.isFinite(started) ? new Date(started) : void 0;
  return {
    id: pod.id,
    name: pod.name,
    status: STATUS[pod.status] ?? "starting",
    image: pod.image ?? "",
    env: pod.env ?? {},
    gpuType: pod.gpu?.id,
    createdAt,
    pricePerSecond: typeof pod.cost === "number" && pod.cost > 0 ? pod.cost / 3600 : void 0,
    ...phase ? { phase } : {},
    ...phaseSince ? { phaseSince } : {},
    ...typeof pod.cudaVersion === "string" && pod.cudaVersion !== "" ? { cudaVersion: pod.cudaVersion } : {},
    ...pod.cloud === "SECURE" ? { host: "secure" } : {},
    ...pod.cloud === "COMMUNITY" ? { host: "community" } : {}
  };
}
function timestamp(date) {
  return `${date.toISOString().slice(0, 19)}Z`;
}
function window(start, end) {
  return `startTime=${encodeURIComponent(timestamp(start))}&endTime=${encodeURIComponent(timestamp(end))}`;
}
function describeProblem(body) {
  let problem;
  try {
    problem = JSON.parse(body);
  } catch {
    return void 0;
  }
  if (typeof problem !== "object" || problem === null) return void 0;
  const { title, detail, errors } = problem;
  const parts = [title, detail, ...validationErrors(errors)].filter(
    (part) => typeof part === "string" && part.trim() !== ""
  );
  if (parts.length === 0) return void 0;
  const text = parts.join(" \u2014 ").replace(/\s+/g, " ").trim();
  return text.length > 500 ? `${text.slice(0, 499)}\u2026` : text;
}
function validationErrors(errors) {
  if (Array.isArray(errors)) return errors;
  if (typeof errors !== "object" || errors === null) return [];
  return Object.entries(errors).flatMap(
    ([field, messages]) => (Array.isArray(messages) ? messages : [messages]).filter((message3) => typeof message3 === "string").map((message3) => field ? `${field}: ${message3}` : message3)
  );
}
function amount(value) {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}

// src/gateway/host.ts
function providerTermination(env, runpod = (key) => (
  // The e2e build's pods reach the fake Runpod (src/e2e.ts); the published build, Runpod.
  E2E ? E2E.gpu(new Runpod(key, E2E.fetch)) : new Runpod(key)
)) {
  const podId = env.RUNPOD_POD_ID;
  const key = env.RUNPOD_API_KEY;
  if (!podId || !key) return void 0;
  return () => runpod(key).pods.terminate(podId);
}
async function listenEverywhere(listen) {
  try {
    return await listen("::");
  } catch (error3) {
    if (error3.code !== "EAFNOSUPPORT") throw error3;
    return listen("0.0.0.0");
  }
}
async function findCommand(name, env) {
  for (const directory of (env.PATH ?? "").split(delimiter)) {
    if (directory === "") continue;
    const file = join(directory, name);
    if (await access(file, constants.X_OK).then(
      () => true,
      () => false
    ))
      return file;
  }
  return void 0;
}
var HOST_CUDA = "host-cuda";
var HostCudaTooOld = class extends Error {
  code = HOST_CUDA;
};
function cudaRefusal(version, needed, what) {
  if (compareCuda(version, needed) >= 0) return void 0;
  return new HostCudaTooOld(
    `The host's driver supports CUDA ${version}, older than the ${needed} that ${what} needs: a fault of this host, not of the settings, so another attempt may land on a host with a newer driver.`
  );
}
function driverCudaVersion(output) {
  return /CUDA (?:UMD )?Version:\s*(\d+\.\d+)/.exec(output)?.[1];
}
function driverVersions(output) {
  return {
    driver: /(?:Driver|KMD) Version:\s*([\w.]+)/.exec(output)?.[1],
    cuda: driverCudaVersion(output)
  };
}
function cudaFromDriverVersion(value) {
  if (!Number.isSafeInteger(value) || value <= 0) return void 0;
  return `${Math.floor(value / 1e3)}.${Math.floor(value % 1e3 / 10)}`;
}
function generatorsDriverCuda(output, libcuda) {
  return libcuda?.version ?? driverCudaVersion(output);
}
function driverLine({ driver, cuda }, libcuda) {
  const line = driver && cuda ? `The host's driver is ${driver}, for CUDA ${cuda}` : driver ? `The host's driver is ${driver}; nvidia-smi gave no CUDA version` : cuda ? `The host's driver is for CUDA ${cuda}; nvidia-smi gave no driver version` : "nvidia-smi gave neither the driver's version nor its CUDA version";
  return libcuda ? `${line}; ${libcudaClause(libcuda, cuda)}.` : `${line}.`;
}
function libcudaClause({ version, paths, error: error3 }, smiCuda) {
  const where2 = paths.length > 0 ? ` (${paths.join(", ")})` : "";
  if (!version) return `libcuda${where2} gave no CUDA version: ${error3 ?? "the probe said nothing"}`;
  const differs = smiCuda && smiCuda !== version ? ", which the generators' version check takes" : "";
  return `libcuda says CUDA ${version}${where2}${differs}${error3 ? `, but ${error3}` : ""}`;
}
function libcudaText(libcuda) {
  if (!libcuda) return "libcuda unread";
  return libcuda.version ? `libcuda: CUDA ${libcuda.version}` : "libcuda: no CUDA version";
}
function driverText({ driver, cuda }) {
  return `${driver ? `driver ${driver}` : "no driver version"}, ${cuda ? `CUDA ${cuda}` : "no CUDA version"}`;
}
var PROC = {
  entries: () => readdir("/proc"),
  read: (path) => readFile(path, "utf8")
};
var PROC_ENTRIES = 4096;
var ENGINE_PROCESSES = 64;
async function mappedLibcuda(root, proc = PROC) {
  if (root === void 0) return [];
  const children = /* @__PURE__ */ new Map();
  const entries = await proc.entries().catch(() => []);
  for (const name of entries.filter((entry) => /^\d+$/.test(entry)).slice(0, PROC_ENTRIES)) {
    const stat3 = await proc.read(`/proc/${name}/stat`).catch(() => "");
    const parent = Number(stat3.slice(stat3.lastIndexOf(")") + 2).split(" ")[1]);
    if (!Number.isSafeInteger(parent)) continue;
    children.set(parent, [...children.get(parent) ?? [], Number(name)]);
  }
  const tree = [];
  const next = [root];
  while (next.length > 0 && tree.length < ENGINE_PROCESSES) {
    const pid = next.shift();
    if (tree.includes(pid)) continue;
    tree.push(pid);
    next.push(...children.get(pid) ?? []);
  }
  const paths = [];
  for (const pid of tree) {
    const maps = await proc.read(`/proc/${pid}/maps`).catch(() => "");
    for (const line of maps.split("\n")) {
      const path = /^\S+\s+\S+\s+\S+\s+\S+\s+\S+\s+(\S.*)$/.exec(line)?.[1]?.trim();
      if (path && /^libcuda\.so/.test(path.split("/").pop() ?? "") && !paths.includes(path)) {
        paths.push(path);
      }
    }
  }
  return paths;
}
var SMI_LINES = 6;
var SMI_CHARS = 400;
function nvidiaSmiSaid(result) {
  const cut = (text) => text.length > SMI_CHARS ? `${text.slice(0, SMI_CHARS - 1)}\u2026` : text;
  if ("error" in result)
    return `nvidia-smi failed: ${cut(result.error.replace(/\s+/g, " ").trim())}`;
  const lines = result.text.split("\n").map(
    (line) => line.replace(/\s+/g, " ").replace(/^[\s|]+|[\s|]+$/g, "").trim()
  ).filter((line) => line !== "" && !/^[-+=|\s]*$/.test(line)).slice(0, SMI_LINES);
  return lines.length > 0 ? `nvidia-smi printed: ${cut(lines.join(" / "))}` : "nvidia-smi printed nothing";
}
async function gpuCheckContext(options) {
  const [paths, said] = await Promise.all([
    mappedLibcuda(options.enginePid, options.proc).catch(() => []),
    options.smi().then(
      (text) => nvidiaSmiSaid({ text }),
      (error3) => nvidiaSmiSaid({ error: error3 instanceof Error ? error3.message : String(error3) })
    )
  ]);
  return [
    paths.length > 0 ? `the engine's processes mapped ${paths.join(", ")}.` : "no engine process mapped libcuda.",
    /[.…]$/.test(said) ? said : `${said}.`
  ];
}
function readOnce(read) {
  let pending;
  return () => {
    pending ??= read();
    return pending;
  };
}
var HOST_GPU = "host-gpu";
var HostGpuUnusable = class extends Error {
  code = HOST_GPU;
};
function hostFaultCode(error3) {
  return error3 instanceof HostCudaTooOld || error3 instanceof HostGpuUnusable ? error3.code : void 0;
}
var SAID_CHARS = 120;
async function hostGpu(read, totalMib) {
  const [output, mib2] = await Promise.all([
    read().then(
      (text) => ({ text }),
      (error3) => ({ error: error3 instanceof Error ? error3.message : String(error3) })
    ),
    totalMib().catch(() => void 0)
  ]);
  const totalBytes = mib2 === void 0 ? void 0 : mib2 * 2 ** 20;
  const cut = (text) => {
    const one = text.replace(/\s+/g, " ").trim();
    return one.length > SAID_CHARS ? `${one.slice(0, SAID_CHARS - 1)}\u2026` : one;
  };
  if ("error" in output) return { totalBytes, said: `nvidia-smi failed: ${cut(output.error)}` };
  const name = /^\|\s+0\s+(.+?)\s+(?:On|Off)\s+\|/m.exec(output.text)?.[1];
  const { driver, cuda } = driverVersions(output.text);
  const parts = [
    name,
    driver && `driver ${driver}`,
    cuda && `CUDA ${cuda}`,
    mib2 !== void 0 && `${mib2} MiB`
  ].filter((part) => typeof part === "string");
  return {
    totalBytes,
    said: parts.length > 0 ? `nvidia-smi: ${cut(parts.join(", "))}` : `nvidia-smi said: ${cut(output.text) || "nothing"}`
  };
}
function gpuRefusal(model, sizeBytes, gpuBytes, said) {
  const gb2 = (bytes) => (bytes / 1e9).toFixed(1);
  return new HostGpuUnusable(
    `Ollama found no GPU it could use on this host and loaded \`${model}\` (${gb2(sizeBytes)} GB) in the host's memory instead, though the GPU has ${gb2(gpuBytes)} GB (${said}): a fault of this host, not of the settings, so another attempt may land on a working host.`
  );
}
function cudaFailed(error3) {
  return /\bAcceleratorError\b|\bCUDA (?:unknown )?error\b/.test(error3) && !gpuMemoryShort(error3);
}
function gpuMemoryShort(error3) {
  return /\bOutOfMemoryError\b|\bCUDA (?:error: )?out of memory\b/i.test(error3);
}
var JOB_ERROR_CHARS = 120;
function hostGpuText(model, error3, failure) {
  const first = error3.split("\n")[0].trim();
  const said = first.length > JOB_ERROR_CHARS ? `${first.slice(0, JOB_ERROR_CHARS - 1)}\u2026` : first;
  return `The host's GPU failed while ${model} loaded or ran (${said}), and still fails: a fault of this host, so another attempt may land on a working host. Asked again, ${failure}`;
}
var CGROUP_V1_UNLIMITED = 2 ** 60;
async function memoryRoom(read = (path) => readFile(path, "utf8")) {
  const text = (path) => read(path).catch(() => void 0);
  const meminfo = await text("/proc/meminfo");
  const kib = meminfo && /^MemAvailable:\s+(\d+)\s*kB/m.exec(meminfo)?.[1];
  const available = kib ? Number(kib) * 1024 : void 0;
  const cached = (stat3, prefix = "") => ["inactive_file", "active_file"].reduce(
    (total, key) => total + Number(new RegExp(`^${prefix}${key} (\\d+)$`, "m").exec(stat3 ?? "")?.[1] ?? 0),
    0
  );
  let cgroup;
  const max = (await text("/sys/fs/cgroup/memory.max"))?.trim();
  if (max !== void 0) {
    const current = Number((await text("/sys/fs/cgroup/memory.current"))?.trim());
    if (max !== "max" && Number.isFinite(Number(max)) && Number.isFinite(current)) {
      const used = current - cached(await text("/sys/fs/cgroup/memory.stat"));
      cgroup = Math.max(0, Number(max) - used);
    }
  } else {
    const limit = Number((await text("/sys/fs/cgroup/memory/memory.limit_in_bytes"))?.trim());
    const usage = Number((await text("/sys/fs/cgroup/memory/memory.usage_in_bytes"))?.trim());
    if (Number.isFinite(limit) && limit < CGROUP_V1_UNLIMITED && Number.isFinite(usage)) {
      const stat3 = await text("/sys/fs/cgroup/memory/memory.stat");
      cgroup = Math.max(0, limit - (usage - cached(stat3, "total_")));
    }
  }
  const bounds = [available, cgroup].filter((one) => one !== void 0);
  if (bounds.length === 0) return void 0;
  return { bytes: Math.min(...bounds), available, cgroup };
}
function roomText(room) {
  const bounds = [
    ...room.available === void 0 ? [] : [`MemAvailable ${gibText(room.available)} GiB`],
    ...room.cgroup === void 0 ? [] : [`the cgroup's room ${gibText(room.cgroup)} GiB`]
  ];
  return `the pod may use ${gibText(room.bytes)} GiB more (${bounds.join(", ")})`;
}
async function hostMemoryUsed(read = (path) => readFile(path, "utf8")) {
  for (const [path, ...keys] of [
    ["/sys/fs/cgroup/memory.stat", "anon", "shmem"],
    ["/sys/fs/cgroup/memory/memory.stat", "total_rss", "total_shmem"]
  ]) {
    const stat3 = await read(path).catch(() => void 0) ?? "";
    const values = keys.map((key) => new RegExp(`^${key} (\\d+)$`, "m").exec(stat3)?.[1]);
    if (values.every((value) => value !== void 0)) {
      return values.reduce((total, value) => total + Number(value), 0);
    }
  }
  return void 0;
}
var HOST_MEMORY = "host-memory";
async function oomKills(read = (path) => readFile(path, "utf8")) {
  for (const path of ["/sys/fs/cgroup/memory.events", "/sys/fs/cgroup/memory/memory.oom_control"]) {
    const text = await read(path).catch(() => void 0);
    const count2 = text && /^oom_kill (\d+)$/m.exec(text)?.[1];
    if (count2) return Number(count2);
  }
  return void 0;
}
async function memoryLimit(read = (path) => readFile(path, "utf8")) {
  const text = (path) => read(path).then(
    (one) => one.trim(),
    () => void 0
  );
  const max = await text("/sys/fs/cgroup/memory.max");
  if (max !== void 0 && max !== "max" && Number(max) > 0) return Number(max);
  const limit = Number(await text("/sys/fs/cgroup/memory/memory.limit_in_bytes"));
  if (limit > 0 && limit < CGROUP_V1_UNLIMITED) return limit;
  const kib = /^MemTotal:\s+(\d+)\s*kB/m.exec(await text("/proc/meminfo") ?? "")?.[1];
  return kib ? Number(kib) * 1024 : void 0;
}
function hostMemoryText(what, limitBytes) {
  const limit = limitBytes === void 0 ? "its limit unknown" : `its limit: ${gibText(limitBytes)} GiB`;
  return `The host ran out of memory (${limit}) while ${what} loaded or ran: a fault of this host, so another attempt may land on a host with more memory.`;
}
var MEMORY_ESTIMATE = "memory-estimate";
function hostMemoryBlame(what, limitBytes, askedGb) {
  if (limitBytes === void 0 || askedGb === void 0 || limitBytes < askedGb * 1e9) {
    return { text: hostMemoryText(what, limitBytes), code: HOST_MEMORY };
  }
  const where2 = limitBytes > askedGb * 1e9 ? "above" : "at";
  return {
    text: `The host ran out of memory at its limit of ${gibText(limitBytes)} GiB, ${where2} the ${askedGb} GB Codeman asked for, while ${what} loaded or ran: Codeman's estimate of the host memory it needs falls short, not a fault of this host, so another attempt would likely fail again.`,
    code: MEMORY_ESTIMATE
  };
}
function hostMemoryRefusal(model, sum, limitBytes, askedGb) {
  if (limitBytes === void 0 || askedGb === void 0 || limitBytes < askedGb * 1e9) {
    const limit = limitBytes === void 0 ? "its limit unknown" : `its limit: ${gibText(limitBytes)} GiB`;
    return {
      text: `The host ran out of memory (${limit}) before ${model} loaded: ${sum}. A fault of this host, so another attempt may land on a host with more memory.`,
      code: HOST_MEMORY
    };
  }
  const where2 = limitBytes > askedGb * 1e9 ? "above" : "at";
  return {
    text: `The host ran out of memory at its limit of ${gibText(limitBytes)} GiB, ${where2} the ${askedGb} GB Codeman asked for, before ${model} loaded: ${sum}. Codeman's estimate of the host memory falls short, not a fault of this host, so another attempt would likely fail again.`,
    code: MEMORY_ESTIMATE
  };
}
function gibText(bytes) {
  return (bytes / 2 ** 30).toFixed(1);
}

// src/gateway/server-code.ts
import { readdirSync, readFileSync as readFileSync2 } from "node:fs";
import { join as join2 } from "node:path";
import { fileURLToPath } from "node:url";
function serverSourcePaths(root) {
  const package_ = readdirSync(join2(root, "codeman_generators")).filter((name) => name.endsWith(".py")).sort().map((name) => `codeman_generators/${name}`);
  return ["main.py", ...package_];
}
function generatorServerFiles() {
  if (typeof define_CODEMAN_GENERATOR_SERVER_default !== "undefined") return define_CODEMAN_GENERATOR_SERVER_default;
  return readServerSources(fileURLToPath(new URL("../../generators/server/", import.meta.url)));
}
function readServerSources(root) {
  return Object.fromEntries(
    serverSourcePaths(root).map((path) => [path, readFileSync2(join2(root, path), "utf8")])
  );
}

// src/gateway/generators.ts
var SWAP_VARIABLE = GENERATORS_SWAP_VARIABLE;
var SHA2562 = /^[0-9a-f]{64}$/;
var MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,95}\/[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/;
function generatorsVariable(env) {
  const text = env[GENERATORS_VARIABLE];
  if (!text) return void 0;
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error(`${GENERATORS_VARIABLE} is not JSON.`);
  }
  const { manifest, models } = value ?? {};
  const { url, sha256: sha2562 } = manifest ?? {};
  if (typeof url !== "string" || !/^https?:\/\//.test(url) || !url.endsWith(`/${GENERATORS_MANIFEST}`) || typeof sha2562 !== "string" || !SHA2562.test(sha2562) || !Array.isArray(models) || models.length === 0 || !models.every((model) => typeof model === "string" && MODEL_ID.test(model))) {
    throw new Error(
      `${GENERATORS_VARIABLE} needs the manifest's URL, ending in ${GENERATORS_MANIFEST}, its SHA-256, and the models.`
    );
  }
  return { manifest: { url, sha256: sha2562 }, models: [...new Set(models)] };
}
function servicesSwap(env) {
  return env[SWAP_VARIABLE] !== "0";
}
function generatorsPeakBytes(env) {
  const text = env[GENERATORS_PEAK_VARIABLE] ?? "";
  const value = Number(text);
  return /^\d{1,16}$/.test(text) && Number.isSafeInteger(value) && value > 0 ? value : void 0;
}
function hostMemoryAskGb(env) {
  const text = env[HOST_MEMORY_VARIABLE] ?? "";
  const value = Number(text);
  return /^\d{1,6}$/.test(text) && value > 0 ? value : void 0;
}
async function startBeside(options) {
  const { beside, start, log } = options;
  if (beside === void 0) return { served: await start(void 0), swaps: true };
  const instead = "the generators swap with the model instead of running beside it";
  if ("refused" in beside) {
    log(`Generators: ${instead}, since ${beside.refused}.`);
    return { served: await start(void 0), swaps: true };
  }
  try {
    return { served: await start(beside.reserve), swaps: false };
  } catch (error3) {
    if (!options.fitFailure(error3)) throw error3;
    const why = error3 instanceof Error ? error3.message : String(error3);
    log(`Generators: ${instead}, since the model does not fit beside them: ${why}`);
    return { served: await start(void 0), swaps: true };
  }
}
function vllmSleeps(env) {
  return env[VLLM_SWAP_VARIABLE] !== "restart";
}
function gpuMemoryUsed(output) {
  const value = Number(output.split("\n")[0]?.trim());
  return output.trim() !== "" && Number.isFinite(value) && value >= 0 ? value : void 0;
}
function gpuMemory() {
  return gpuQuery("memory.used");
}
function gpuMemoryTotal() {
  return gpuQuery("memory.total");
}
function gpuQuery(field) {
  const run = (file) => new Promise(
    (resolve, reject) => execFile(
      file,
      [`--query-gpu=${field}`, "--format=csv,noheader,nounits"],
      { timeout: 1e4 },
      (error3, stdout) => error3 ? reject(error3) : resolve(stdout)
    )
  );
  return run("nvidia-smi").catch(() => run("/usr/lib/wsl/lib/nvidia-smi")).then(gpuMemoryUsed, () => void 0);
}
function servedGenerators(manifest, models) {
  const served = [];
  const sizes = generatorBytes(manifest, models);
  for (const model of models) {
    const entry = manifest.models[model];
    if (!entry) throw new Error(`${model} is not in Codeman's generators manifest.`);
    if (entry.kind === void 0) continue;
    served.push({ model, kind: entry.kind, family: entry.family, bytes: sizes.get(model) });
  }
  if (served.length === 0) throw new Error(`${GENERATORS_VARIABLE} names no generator.`);
  return served;
}
var TamperedFile = class extends Error {
};
var DiskFull = class extends Error {
};
var RESERVE_BYTES = 2 * 2 ** 30;
var MAX_TRIES = 20;
var IDLE_TRIES = 3;
var MAX_RETRY_WAIT_MS = 6e4;
var STALL_MS = 12e4;
async function readGeneratorsCatalog(options) {
  const { variable, home, variant } = options;
  await rm2(home, { recursive: true, force: true });
  await mkdir(join3(home, "downloads"), { recursive: true, mode: 448 });
  options.step?.("downloading the manifest");
  options.log("Generators: downloading the manifest.");
  const manifestFile = join3(home, "manifest.json");
  await download(
    options.fetch ?? fetch,
    variable.manifest.url,
    variable.manifest.sha256,
    manifestFile,
    options
  );
  const manifest = parseManifest(JSON.parse(await readText(manifestFile)));
  const served = servedGenerators(manifest, variable.models);
  for (const model of variable.models) {
    if (!manifest.models[model]) throw new Error(`${model} is not in the manifest.`);
  }
  for (const family of familiesOf(manifest, variable.models)) {
    const entry = manifest.families[family]?.locks[variant];
    if (!entry || !SHA2562.test(entry.sha256)) {
      throw new Error(`The manifest has no ${variant} lock for ${family}.`);
    }
    checkedPath(entry.path);
  }
  options.step?.(void 0);
  return {
    variable,
    variant,
    manifest,
    manifestFile,
    // The locks sit beside the manifest at Codeman's commit, by their paths in the repository.
    base: variable.manifest.url.slice(0, -GENERATORS_MANIFEST.length),
    served
  };
}
function familiesOf(manifest, models) {
  return [...new Set(models.map((model) => manifest.models[model]?.family))].filter((family) => family !== void 0).sort();
}
var PreparationError = class extends Error {
  code;
  constructor(failure) {
    super(failure.reason);
    this.code = failure.code;
  }
};
var GeneratorsPreparation = class {
  #catalog;
  #options;
  #families = /* @__PURE__ */ new Map();
  #models = /* @__PURE__ */ new Map();
  /** Each prepared family's Python. */
  #pythons = {};
  #python = "not requested";
  /** The interpreter, once installed. */
  #interpreter;
  #pod;
  #step;
  #chain = Promise.resolve();
  #batches = 0;
  constructor(catalog, options) {
    this.#catalog = catalog;
    this.#options = options;
  }
  /** What is prepared, for the supervisor to start a family's server with. */
  get prepared() {
    const { home } = this.#options;
    return {
      variant: this.#catalog.variant,
      python: { ...this.#pythons },
      server: join3(home, "server", "main.py"),
      models: join3(home, "models"),
      code: join3(home, "code"),
      manifest: this.#catalog.manifestFile,
      served: this.#catalog.served
    };
  }
  /**
   * Prepares, in the background, what the generators of `kinds` need, unless a run asked for it
   * already; kinds the pod does not serve are left out. Settles once all of it is prepared or failed.
   */
  request(kinds) {
    return this.#ensure(this.#catalog.served.filter((one) => kinds.includes(one.kind)));
  }
  /** Whether `model`'s generator may run now: its family, its files and its helpers' prepared. */
  isReady(model) {
    const generator = this.#catalog.served.find((one) => one.model === model);
    if (!generator || this.#pod) return false;
    return this.#partsOf(generator).every((part) => part?.state === "prepared");
  }
  /**
   * Resolves once `model`'s generator is prepared, and prepares it when no run asked for it yet;
   * rejects with a `PreparationError` that says why it cannot be.
   */
  async ready(model) {
    const generator = this.#catalog.served.find((one) => one.model === model);
    if (!generator) throw new Error(`${model} is not served here.`);
    await this.#ensure([generator]);
    if (this.#pod) throw new PreparationError(this.#pod);
    for (const part of this.#partsOf(generator)) {
      if (part?.failure) throw new PreparationError(part.failure);
    }
  }
  /** Where each part stands, for `/admin/status`. */
  status() {
    const { manifest, variable } = this.#catalog;
    const state = (part) => part?.state ?? "not requested";
    return {
      ...this.#step ? { step: this.#step } : {},
      python: this.#python,
      families: Object.fromEntries(
        familiesOf(manifest, variable.models).map((family) => [
          family,
          state(this.#families.get(family))
        ])
      ),
      models: Object.fromEntries(
        [...variable.models].sort().map((model) => [model, state(this.#models.get(model))])
      )
    };
  }
  /** A generator's parts: its family, its files and its family's helpers'. */
  #partsOf(generator) {
    return [
      this.#families.get(generator.family),
      ...this.#modelsOf(generator).map((model) => this.#models.get(model))
    ];
  }
  /** The models a generator needs on the disk: its own, and its family's helpers. */
  #modelsOf(generator) {
    const { manifest, variable } = this.#catalog;
    const helpers = variable.models.filter(
      (one) => manifest.models[one]?.kind === void 0 && manifest.models[one]?.family === generator.family
    );
    return [generator.model, ...helpers];
  }
  /** Schedules the parts of `generators` no run asked for yet; settles once all are done. */
  #ensure(generators) {
    const families = [...new Set(generators.map((one) => one.family))].sort();
    const models = [...new Set(generators.flatMap((one) => this.#modelsOf(one)))].sort();
    const fresh = { families: [], models: [] };
    for (const [names, parts2, list3] of [
      [families, this.#families, fresh.families],
      [models, this.#models, fresh.models]
    ]) {
      for (const name of names) {
        if (parts2.has(name)) continue;
        let settle = () => {
        };
        const done = new Promise((resolve) => {
          settle = resolve;
        });
        parts2.set(name, { state: "preparing", done, settle });
        list3.push(name);
      }
    }
    if (fresh.families.length > 0 || fresh.models.length > 0) {
      this.#chain = this.#chain.then(() => this.#batch(fresh.families, fresh.models));
    }
    const parts = [
      ...families.map((family) => this.#families.get(family)),
      ...models.map((model) => this.#models.get(model))
    ];
    return Promise.all(parts.map((part) => part?.done)).then(() => void 0);
  }
  /** One preparation: what one run asked for that no run had. Never rejects. */
  async #batch(families, models) {
    const parts = [
      ...families.map((family) => this.#families.get(family)),
      ...models.map((model) => this.#models.get(model))
    ];
    try {
      if (!this.#pod) await this.#prepare(families, models);
    } catch (error3) {
      this.#failPod(error3);
    } finally {
      for (const part of parts) {
        if (part.state === "preparing" && this.#pod) this.#fail(part, this.#pod);
      }
      this.#setStep(void 0);
    }
  }
  async #prepare(families, models) {
    const { manifest, variant, base } = this.#catalog;
    const { home, log } = this.#options;
    const fetchFn = this.#options.fetch ?? fetch;
    const run = this.#options.run ?? spawnRun(log);
    const free = this.#options.free ?? freeBytes;
    const started = Date.now();
    const downloads = join3(home, "downloads", String(++this.#batches));
    await mkdir(downloads, { recursive: true, mode: 448 });
    const family = (name) => this.#families.get(name);
    const model = (name) => this.#models.get(name);
    const names = [...families, ...models].join(", ");
    log(`Generators: a run asked for ${names}.`);
    this.#setStep(`downloading the ${variant} locks of ${families.join(", ")}`);
    const locks = /* @__PURE__ */ new Map();
    for (const name of families) {
      const entry = manifest.families[name]?.locks[variant];
      const file = join3(downloads, `${name}-${variant}.json`);
      try {
        await download(
          fetchFn,
          `${base}${checkedPath(entry.path)}`,
          entry.sha256,
          file,
          this.#options
        );
        const lock = parseLock(JSON.parse(await readText(file)));
        if (lock.family !== name || lock.variant !== variant) {
          throw new TamperedFile(`${entry.path} is not the ${variant} lock of ${name}.`);
        }
        locks.set(name, lock);
      } catch (error3) {
        if (error3 instanceof TamperedFile) throw error3;
        this.#fail(family(name), { family: name, reason: `its lock: ${message(error3)}`, error: error3 });
      }
    }
    const weights = join3(home, "models");
    const code = join3(home, "code");
    const files = [];
    const wheelFiles = /* @__PURE__ */ new Map();
    for (const [name, lock] of locks) {
      for (const one of lock.packages) {
        const known2 = wheelFiles.get(one.sha256);
        if (known2) {
          known2.parts.push(family(name));
          continue;
        }
        const wheel = decodeURIComponent(new URL(one.url).pathname.split("/").pop() ?? "");
        if (!/^[\w.+-]+\.whl$/.test(wheel)) throw new Error(`${one.url} does not name a wheel.`);
        const entry = {
          url: one.url,
          sha256: one.sha256,
          file: join3(downloads, "wheels", one.sha256.slice(0, 16), wheel),
          parts: [family(name)]
        };
        wheelFiles.set(one.sha256, entry);
        files.push(entry);
      }
    }
    for (const name of models) {
      const entry = manifest.models[name];
      for (const one of entry.files) files.push(placed(one, join3(weights, name), model(name)));
    }
    for (const name of locks.keys()) {
      for (const one of manifest.families[name]?.sources ?? []) {
        files.push(placed(one, join3(code, name), family(name)));
      }
    }
    const known = files.reduce((total, one) => total + (one.size ?? 0), 0);
    const available = await free(home);
    if (known + RESERVE_BYTES > available) {
      const error3 = new DiskFull(
        `The files of ${names} take ${gb(known)} GB and the pod's disk has ${gb(available)} GB free: give the pod more disk.`
      );
      log(`Generators: ${error3.message}`);
      for (const name of families)
        this.#fail(family(name), { family: name, reason: error3.message, error: error3 });
      for (const name of models)
        this.#fail(model(name), { model: name, reason: error3.message, error: error3 });
      return;
    }
    if (this.#interpreter === void 0) await this.#installPython(run);
    const interpreter = this.#interpreter;
    this.#setStep(`downloading ${files.length} files`);
    let done = 0;
    await inParallel(files, this.#options.parallel ?? 4, async (one) => {
      if (one.parts.every((part) => part.state === "failed")) return;
      try {
        await download(fetchFn, one.url, one.sha256, one.file, this.#options);
      } catch (error3) {
        if (error3 instanceof TamperedFile) throw error3;
        for (const part of one.parts)
          this.#fail(part, this.#failureOf(part, message(error3), error3));
      }
      done++;
      if (done % 25 === 0) {
        this.#step = `downloaded ${done} of ${files.length} files`;
        this.#options.step?.(this.#step);
      }
    });
    log(`Generators: checked the SHA-256 of ${done} files.`);
    for (const name of models) this.#prepared(model(name));
    const installed = [];
    for (const name of locks.keys()) {
      if (family(name).state === "failed") continue;
      this.#setStep(`installing the ${variant} wheels of ${name}`);
      const venv = join3(home, "venv", name);
      const lock = locks.get(name);
      try {
        await run(interpreter, ["-I", "-m", "venv", venv], bareEnvironment(home));
        const requirements = join3(downloads, `${name}-requirements.txt`);
        await writeFile(
          requirements,
          lock.packages.map((one) => `${wheelFiles.get(one.sha256)?.file} --hash=sha256:${one.sha256}
`).join("")
        );
        await run(
          join3(venv, "bin", "python"),
          [
            "-I",
            "-m",
            "pip",
            "install",
            "--no-index",
            "--no-deps",
            "--require-hashes",
            "--only-binary=:all:",
            "--no-cache-dir",
            "--disable-pip-version-check",
            "--no-input",
            "-q",
            "-r",
            requirements
          ],
          bareEnvironment(home)
        );
      } catch (error3) {
        this.#fail(family(name), { family: name, reason: `its install: ${message(error3)}`, error: error3 });
        continue;
      }
      this.#setStep(`checking the ${name} family's GPU`);
      const python = join3(venv, "bin", "python");
      const prepared = this.prepared;
      const failure = await this.#options.checkFamily?.(name, {
        ...prepared,
        python: { ...prepared.python, [name]: python }
      });
      if (failure !== void 0) {
        this.#fail(family(name), { family: name, reason: failure });
        continue;
      }
      this.#pythons[name] = python;
      installed.push(name);
    }
    await rm2(downloads, { recursive: true, force: true });
    for (const name of installed) this.#prepared(family(name));
    log(
      `Generators: prepared what a run asked for (${names}) after ${((Date.now() - started) / 6e4).toFixed(1)} minutes.`
    );
  }
  /** Python, downloaded alone, checked, unpacked; then the server's code, from the gateway. */
  async #installPython(run) {
    const { home } = this.#options;
    const { manifest } = this.#catalog;
    this.#python = "preparing";
    this.#setStep("downloading Python");
    const archive = join3(home, "downloads", "python.tar.gz");
    await download(
      this.#options.fetch ?? fetch,
      manifest.python.url,
      manifest.python.sha256,
      archive,
      this.#options
    );
    this.#setStep("installing Python");
    const runtime = join3(home, "python");
    await mkdir(runtime, { recursive: true });
    await run("tar", ["-xzf", archive, "-C", home, "--no-same-owner"], bareEnvironment(home));
    await rm2(archive);
    const interpreter = join3(runtime, "bin", "python3");
    await this.#options.installedPython?.(interpreter);
    const server = join3(home, "server");
    for (const [path, content] of Object.entries(generatorServerFiles())) {
      const file = join3(server, checkedPath(path));
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, content, { mode: 420 });
    }
    this.#interpreter = interpreter;
    this.#python = "prepared";
  }
  #setStep(step) {
    this.#step = step;
    this.#options.step?.(step);
    if (step) this.#options.log(`Generators: ${step}.`);
  }
  /** A part's failure, by whether it is a family's or a model's. */
  #failureOf(part, reason, error3) {
    for (const [family, one] of this.#families) {
      if (one === part) return { family, reason, error: error3 };
    }
    for (const [model, one] of this.#models) {
      if (one === part) return { model, reason, error: error3 };
    }
    return { reason, error: error3 };
  }
  #prepared(part) {
    if (part.state !== "preparing") return;
    part.state = "prepared";
    part.settle();
  }
  #fail(part, failure) {
    if (part.state !== "preparing") return;
    part.state = "failed";
    part.failure = failure;
    part.settle();
    if (failure !== this.#pod) this.#options.failed?.(failure);
  }
  /** Every generator fails, for what the whole pod shares: Python, the driver, a tampered file. */
  #failPod(error3) {
    if (this.#pod) return;
    if (this.#python === "preparing") this.#python = "failed";
    this.#pod = {
      reason: message(error3),
      code: error3 instanceof HostCudaTooOld ? error3.code : void 0,
      error: error3
    };
    this.#options.failed?.(this.#pod);
    for (const part of [...this.#families.values(), ...this.#models.values()]) {
      this.#fail(part, this.#pod);
    }
  }
};
function checkedPath(path) {
  const clean = normalize(path);
  if (isAbsolute(clean) || clean === ".." || clean.startsWith(`..${sep}`) || clean !== path) {
    throw new Error(`The manifest names a path outside its directory: ${path}.`);
  }
  return clean;
}
function placed(one, directory, part) {
  return {
    url: one.url,
    sha256: one.sha256,
    file: join3(directory, checkedPath(one.path)),
    size: one.size,
    parts: [part]
  };
}
async function download(fetchFn, url, sha2562, file, options) {
  const free = options.free ?? freeBytes;
  await mkdir(dirname(file), { recursive: true, mode: 448 });
  const partial = `${file}.${randomBytes(4).toString("hex")}.part`;
  let kept = 0;
  let hash = createHash2("sha256");
  let total;
  const restart = async () => {
    kept = 0;
    hash = createHash2("sha256");
    await rm2(partial, { force: true });
  };
  let lastError;
  let idle = 0;
  for (let attempt = 1; attempt <= MAX_TRIES; attempt++) {
    let added = 0;
    const stall = new AbortController();
    let timer = setTimeout(() => stall.abort(), STALL_MS);
    try {
      const asked = kept;
      const response = await fetchFn(url, {
        redirect: "follow",
        signal: stall.signal,
        ...asked > 0 ? { headers: { Range: `bytes=${asked}-` } } : {}
      });
      const contentRange = response.headers.get("content-range");
      if (response.status === 416 || response.status === 206 && contentRangeStart(contentRange) !== asked) {
        await response.body?.cancel().catch(() => {
        });
        await restart();
        throw new Error(
          `it answered ${response.status} ${contentRange ?? "without Content-Range"} to bytes=${asked}-`
        );
      }
      if (!response.ok || !response.body) throw new Error(`it answered ${response.status}`);
      if (response.status !== 206 && kept > 0) await restart();
      const length = Number(response.headers.get("content-length") ?? "");
      const known = Number.isFinite(length) && length > 0;
      total = response.status === 206 ? contentRangeTotal(contentRange) ?? total : known ? length : void 0;
      if (known) {
        const available = await free(dirname(file));
        if (length + RESERVE_BYTES > available) {
          await response.body.cancel().catch(() => {
          });
          throw new DiskFull(
            `${url} takes ${gb(length)} GB and the pod's disk has ${gb(available)} GB free: give the pod more disk.`
          );
        }
      }
      const out = await open(partial, kept > 0 ? "r+" : "w", 384);
      try {
        for await (const chunk of response.body) {
          clearTimeout(timer);
          timer = setTimeout(() => stall.abort(), STALL_MS);
          for (let offset = 0; offset < chunk.length; ) {
            const { bytesWritten } = await out.write(
              chunk,
              offset,
              chunk.length - offset,
              kept + offset
            );
            offset += bytesWritten;
          }
          hash.update(chunk);
          kept += chunk.length;
          added += chunk.length;
        }
      } finally {
        await out.close();
      }
      const actual = hash.digest("hex");
      if (actual !== sha2562) {
        throw new TamperedFile(`Refused ${url}: its SHA-256 is ${actual}, not ${sha2562}.`);
      }
      await rename(partial, file);
      return;
    } catch (error3) {
      if (error3 instanceof TamperedFile || error3 instanceof DiskFull) {
        await rm2(partial, { force: true });
        throw error3;
      }
      lastError = stall.signal.aborted ? new Error("it stalled") : error3;
      if (kept > 0 && await fileSize(partial) !== kept) await restart();
      idle = added > 0 ? 0 : idle + 1;
      if (idle >= IDLE_TRIES || attempt === MAX_TRIES) break;
      options.log(
        kept > 0 ? `Generators: downloading ${url} failed at ${progress(kept, total)} (${message(lastError)}); trying again from there.` : `Generators: downloading ${url} failed (${message(lastError)}); trying again.`
      );
      const wait = (options.retryMs ?? 5e3) * Math.max(1, idle);
      await new Promise((resolve) => setTimeout(resolve, Math.min(wait, MAX_RETRY_WAIT_MS)));
    } finally {
      clearTimeout(timer);
    }
  }
  await rm2(partial, { force: true });
  throw new Error(`Could not download ${url}: ${message(lastError)}.`);
}
function contentRangeStart(header2) {
  const match = /^bytes (\d+)-(\d+)\/(\d+|\*)$/.exec(header2?.trim() ?? "");
  if (!match || Number(match[2]) < Number(match[1])) return void 0;
  return Number(match[1]);
}
function contentRangeTotal(header2) {
  const match = /\/(\d+)$/.exec(header2?.trim() ?? "");
  return match ? Number(match[1]) : void 0;
}
async function fileSize(file) {
  try {
    return (await stat(file)).size;
  } catch {
    return -1;
  }
}
function progress(done, total) {
  const unit = (total ?? done) < 1e9 ? { name: "MB", size: 1e6 } : { name: "GB", size: 1e9 };
  const amount2 = (bytes) => (bytes / unit.size).toFixed(1);
  return total ? `${amount2(done)} of ${amount2(total)} ${unit.name}` : `${amount2(done)} ${unit.name}`;
}
async function inParallel(items, parallel, task) {
  let next = 0;
  let failed = false;
  const worker = async () => {
    while (!failed && next < items.length) {
      const item = items[next++];
      try {
        await task(item);
      } catch (error3) {
        failed = true;
        throw error3;
      }
    }
  };
  const results = await Promise.allSettled(
    Array.from({ length: Math.min(parallel, items.length) }, worker)
  );
  const rejected = results.find((result) => result.status === "rejected");
  if (rejected) throw rejected.reason;
}
async function freeBytes(directory) {
  const stats = await statfs(directory);
  return stats.bavail * stats.bsize;
}
function readText(file) {
  return readFile2(file, "utf8");
}
function bareEnvironment(home, base = process.env) {
  const kept = ["PATH", "LANG", "LC_ALL", "TZ", "LD_LIBRARY_PATH", "CUDA_VISIBLE_DEVICES"];
  const env = { HOME: home, PYTHONDONTWRITEBYTECODE: "1" };
  for (const name of kept) {
    const value = base[name];
    if (value) env[name] = value;
  }
  for (const [name, value] of Object.entries(base)) {
    if (value && name.startsWith("NVIDIA_")) env[name] = value;
  }
  env.PATH ??= "/usr/local/bin:/usr/bin:/bin";
  return env;
}
var ALLOCATOR_VARIABLE = "PYTORCH_ALLOC_CONF";
var EXPANDABLE_SEGMENTS = "expandable_segments:True";
function familyEnvironment(home, expandable) {
  return {
    ...bareEnvironment(home),
    ...expandable ? { [ALLOCATOR_VARIABLE]: EXPANDABLE_SEGMENTS } : {}
  };
}
function spawnRun(log) {
  return (command, args, env) => new Promise((resolve, reject) => {
    const child = spawn2(command, args, { env, stdio: ["ignore", "pipe", "pipe"] });
    let tail = "";
    const keep = (chunk) => {
      process.stdout.write(chunk);
      tail = (tail + chunk.toString("utf8")).slice(-2e3);
    };
    child.stdout.on("data", keep);
    child.stderr.on("data", keep);
    child.once("error", reject);
    child.once("exit", (code, signal) => {
      if (code === 0) resolve();
      else {
        const last = tail.trim().split("\n").slice(-5).join(" / ");
        log(`Generators: ${command} failed.`);
        reject(
          new Error(
            `${command.split("/").pop()} exited with ${signal ?? `code ${code}`}: ${last}`
          )
        );
      }
    });
  });
}
async function generatorVariant(read, libcuda) {
  let output;
  try {
    output = await read();
  } catch {
    return "cpu";
  }
  const refusal2 = generatorsCudaRefusal(output, await libcuda?.());
  if (refusal2) throw refusal2;
  return "cu130";
}
function generatorsCudaRefusal(output, libcuda) {
  const version = generatorsDriverCuda(output, libcuda);
  return version === void 0 ? void 0 : cudaRefusal(version, GENERATORS_MIN_CUDA, "the generators' torch");
}
var LIBCUDA_PROBE_MS = 3e4;
var LIBCUDA_PROBE_CODE = `import ctypes, os, sys
def say(key, value):
    print(f"libcuda.{key}={value}", flush=True)
try:
    cuda = ctypes.CDLL("libcuda.so.1")
except OSError as error:
    say("error", f"libcuda.so.1 could not be loaded: {error}")
    sys.exit(0)
try:
    with open("/proc/self/maps") as maps:
        seen = []
        for line in maps:
            fields = line.split(None, 5)
            path = fields[5].strip() if len(fields) == 6 else ""
            if os.path.basename(path).startswith("libcuda.so") and path not in seen:
                seen.append(path)
                say("path", path)
except OSError:
    pass
def name(result):
    text = ctypes.c_char_p()
    try:
        if cuda.cuGetErrorName(result, ctypes.byref(text)) == 0 and text.value:
            return f"{text.value.decode()} ({result})"
    except Exception:
        pass
    return str(result)
version = ctypes.c_int(0)
result = cuda.cuDriverGetVersion(ctypes.byref(version))
if result != 0:
    say("error", f"cuDriverGetVersion returned {name(result)}")
else:
    say("version", version.value)
result = cuda.cuInit(0)
say("init", "ok" if result == 0 else name(result))
`;
var PROBE_ERROR_CHARS = 200;
async function probeLibcuda(python, options) {
  const timeoutMs = options.timeoutMs ?? LIBCUDA_PROBE_MS;
  const end = await (options.run ?? spawnCheck)(
    python,
    [...PYTHON_ISOLATED, "-c", LIBCUDA_PROBE_CODE],
    bareEnvironment(options.home),
    timeoutMs
  );
  return libcudaReading(end, timeoutMs);
}
function libcudaReading(end, timeoutMs) {
  const printed = /* @__PURE__ */ new Map();
  for (const line of end.stdout.split("\n")) {
    const match = /^libcuda\.(\w+)=(.*)$/.exec(line.trim());
    if (match)
      printed.set(match[1], [
        ...printed.get(match[1]) ?? [],
        match[2]
      ]);
  }
  const paths = [...new Set(printed.get("path") ?? [])].filter((path) => path !== "");
  const version = cudaFromDriverVersion(Number(printed.get("version")?.[0] ?? ""));
  const init = printed.get("init")?.[0];
  const ended = end.timedOut ? `the probe did not end within ${timeoutMs / 1e3} s` : end.error !== void 0 ? `the probe could not start (${end.error})` : end.code !== 0 ? `the probe exited with ${end.signal ?? `code ${end.code}`}` : void 0;
  const error3 = printed.get("error")?.[0] ?? (init !== void 0 && init !== "ok" ? `cuInit returned ${init}` : void 0) ?? (ended && version !== void 0 && init === void 0 ? `cuInit did not return: ${ended}` : ended) ?? (version === void 0 ? "the probe printed no version" : void 0);
  return {
    ...version === void 0 ? {} : { version },
    paths,
    ...error3 === void 0 ? {} : {
      error: error3.length > PROBE_ERROR_CHARS ? `${error3.slice(0, PROBE_ERROR_CHARS - 1)}\u2026` : error3
    }
  };
}
function nvidiaSmiOutput() {
  const run = (file) => new Promise(
    (resolve, reject) => execFile(
      file,
      { timeout: 3e4 },
      (error3, stdout) => error3 ? reject(error3) : resolve(stdout)
    )
  );
  return run("nvidia-smi").catch(
    (error3) => run("/usr/lib/wsl/lib/nvidia-smi").catch(() => {
      throw error3;
    })
  );
}
var PYTHON_ISOLATED = ["-X", "faulthandler", "-I"];
function familyCommand(prepared, family, places, fakes = [], gpuCapBytes, expandable = false) {
  const python = prepared.python[family];
  if (!python) throw new Error(`The pod has no ${family} generators.`);
  const socket = join3(places.sockets, `${family}.sock`);
  const served = prepared.served.filter((one) => one.family === family);
  const faked = fakes.filter((kind) => served.some((one) => one.kind === kind));
  return {
    command: python,
    // `-X faulthandler`, since `-I` ignores `PYTHONFAULTHANDLER`: a crash prints each thread's
    // stack to its standard error.
    args: [
      ...PYTHON_ISOLATED,
      prepared.server,
      "--family",
      family,
      "--models",
      prepared.models,
      ...served.flatMap((one) => ["--serve", `${one.kind}:${one.model}`]),
      ...faked.flatMap((kind) => ["--fake", kind]),
      "--listen",
      `unix:${socket}`,
      "--code",
      prepared.code,
      "--manifest",
      prepared.manifest,
      "--device",
      prepared.variant === "cu130" ? "cuda" : "cpu",
      ...prepared.variant === "cu130" && gpuCapBytes !== void 0 ? ["--gpu-cap-bytes", String(gpuCapBytes)] : [],
      "--outputs",
      places.outputs
    ],
    env: familyEnvironment(places.home, prepared.variant === "cu130" && expandable),
    socket
  };
}
function familyGpuCap(served, family, pod) {
  if (pod.swaps || !pod.keptBytes) return void 0;
  return generatorCaps({ generators: served, keptBytes: pod.keptBytes }).get(family);
}
var GPU_CHECK_MS = 12e4;
var GPU_CHECK_CODE = String.raw`import torch; torch.zeros(1, device="cuda"); torch.cuda.synchronize(); block = torch.empty(64 << 20, dtype=torch.uint8, device="cuda"); torch.cuda.synchronize(); grows = any(one.get("is_expandable") for one in torch.cuda.memory_snapshot(include_traces=False)); print(torch.__version__, torch.version.cuda, torch.cuda.get_device_name(0), "expandable" if grows else "fixed", sep="\t")`;
async function checkGeneratorsGpu(prepared, options) {
  const failures = /* @__PURE__ */ new Map();
  if (prepared.variant !== "cu130") return failures;
  const run = options.run ?? spawnCheck;
  const timeoutMs = options.timeoutMs ?? GPU_CHECK_MS;
  const families = [...new Set(prepared.served.map((one) => one.family))].sort();
  for (const family of families) {
    const python = prepared.python[family];
    if (!python) continue;
    const known = options.expandable?.get(family);
    const check = (expandable2) => run(
      python,
      [...PYTHON_ISOLATED, "-c", GPU_CHECK_CODE],
      familyEnvironment(options.home, expandable2),
      timeoutMs
    );
    let end = await check(known ?? true);
    let expandable = known ?? true;
    if (known === void 0 && !passed(end)) {
      options.log(
        `Generators: the ${family} family's GPU check failed with expandable segments; it runs again without them.`
      );
      expandable = false;
      end = await check(false);
    }
    if (passed(end)) {
      const last = end.stdout.trim().split("\n").at(-1)?.trim() ?? "";
      const [torch, cuda, gpu, segments] = last.split("	");
      const grows = expandable && segments === "expandable";
      options.expandable?.set(family, grows);
      const allocator = grows ? " Its allocator grows one region per stream (expandable segments)." : expandable && segments === "fixed" ? " PyTorch does not support expandable segments here: it runs without them." : "";
      options.log(
        torch && cuda && gpu ? `Generators: the ${family} family's torch ${torch} (CUDA ${cuda}) runs on the GPU ${gpu}.${allocator}` : `Generators: the ${family} family's GPU check passed${last ? `: ${last}` : "."}${allocator}`
      );
      continue;
    }
    const how = end.timedOut ? `did not end within ${timeoutMs / 1e3} s` : end.error !== void 0 ? `could not start (${end.error})` : `exited with ${end.signal ?? `code ${end.code}`}`;
    const excerpt = outputExcerpt(end.lines);
    const failure = `its GPU check ${how} (nvidia-smi: ${options.driver})${excerpt ? `: ${excerpt}` : "."}`;
    options.log(`Generators: the ${family} family's GPU check failed.`);
    failures.set(family, failure);
  }
  if (failures.size > 0 && options.context) {
    const lines = await options.context().catch((error3) => [
      `could not read what the engine and nvidia-smi say: ${message(error3)}`
    ]);
    for (const line of lines) options.log(`Generators: ${line}`);
  }
  return failures;
}
function passed(end) {
  return end.code === 0 && !end.timedOut;
}
var SMI_MS = 3e4;
async function recheckGeneratorsGpu(prepared, family, options) {
  const { home, log, run, expandable } = options;
  const smiMs = options.smiMs ?? SMI_MS;
  let timer;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`no answer within ${smiMs / 1e3} s`)), smiMs);
  });
  const said = await Promise.race([(options.smi ?? nvidiaSmiOutput)(), late]).then(
    (text) => ({ text }),
    (error3) => ({ error: message(error3) })
  ).finally(() => clearTimeout(timer));
  log(`Generators: after a job's CUDA error, ${nvidiaSmiSaid(said)}`);
  const served = prepared.served.filter((one) => one.family === family);
  const failures = await checkGeneratorsGpu(
    { ...prepared, served },
    {
      home,
      log,
      run,
      expandable,
      driver: "text" in said ? driverText(driverVersions(said.text)) : "failed"
    }
  );
  const failure = failures.get(family);
  if (failure === void 0 || !gpuMemoryShort(failure)) return failure;
  log(`Generators: the ${family} family's GPU check found no GPU memory left: ${failure}`);
  return void 0;
}
var CHECK_LINES = 40;
var CHECK_END_MS = 5e3;
var CHECK_STDOUT_CHARS = 4096;
var spawnCheck = (command, args, env, timeoutMs) => new Promise((resolve) => {
  let lines = [];
  let stdout = "";
  let timedOut = false;
  const child = spawn2(command, args, { env, stdio: ["ignore", "pipe", "pipe"], detached: true });
  const keep = (stream, out) => {
    let rest = "";
    stream.on("data", (chunk) => {
      process.stdout.write(chunk);
      const text = chunk.toString("utf8");
      if (out) stdout = (stdout + text).slice(-CHECK_STDOUT_CHARS);
      const parts = (rest + text).split("\n");
      rest = parts.pop() ?? "";
      lines = keptLines(lines, parts, CHECK_LINES);
    });
    stream.on("end", () => {
      if (rest !== "") lines = keptLines(lines, [rest], CHECK_LINES);
      rest = "";
    });
  };
  keep(child.stdout, true);
  keep(child.stderr, false);
  const timer = setTimeout(() => {
    timedOut = true;
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {
      child.kill("SIGKILL");
    }
    setTimeout(
      () => resolve({ code: null, signal: null, timedOut, stdout, lines: kept() }),
      CHECK_END_MS
    ).unref();
  }, timeoutMs);
  const kept = () => lines.filter((line) => line.trim() !== "");
  child.once("error", (error3) => {
    clearTimeout(timer);
    resolve({ code: null, signal: null, timedOut, error: error3.message, stdout, lines: kept() });
  });
  child.once("close", (code, signal) => {
    clearTimeout(timer);
    resolve({ code: timedOut ? null : code, signal, timedOut, stdout, lines: kept() });
  });
});
function gb(bytes) {
  return (bytes / 1e9).toFixed(1);
}
function message(error3) {
  return error3 instanceof Error ? error3.message : String(error3);
}

// src/gateway/log.ts
import { StringDecoder } from "node:string_decoder";
var LOG_LINES = 5e3;
var LOG_BYTES = 4 * 2 ** 20;
var LOG_LINE_CHARS = 8192;
var REDACTED = "[redacted]";
var CUT = " [cut]";
var MIN_SECRET = 8;
var SECRET_VARIABLES = ["RUNPOD_API_KEY", "CODEMAN_ADMIN_SHA256", "CODEMAN_NONCE"];
var SECRET_NAME = /(?:^|_)(?:API_?KEY|KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIALS?|AUTH)(?:_|$)|^RUNPOD_SECRET_/i;
function podSecrets(env) {
  const values = /* @__PURE__ */ new Set();
  for (const [name, value] of Object.entries(env)) {
    if (value && (SECRET_VARIABLES.includes(name) || SECRET_NAME.test(name))) values.add(value);
  }
  return [...values];
}
var PodLog = class {
  #maxLines;
  #maxBytes;
  #maxLineChars;
  #now;
  /** Longest first, so that a secret holding another is replaced whole. */
  #secrets = [];
  #lines = [];
  #bytes = 0;
  #pending = /* @__PURE__ */ new Map();
  constructor(secrets = [], options = {}) {
    this.#maxLines = options.maxLines ?? LOG_LINES;
    this.#maxBytes = options.maxBytes ?? LOG_BYTES;
    this.#maxLineChars = options.maxLineChars ?? LOG_LINE_CHARS;
    this.#now = options.now ?? (() => /* @__PURE__ */ new Date());
    for (const secret of secrets) this.addSecret(secret);
  }
  /** Replaces `value` in every line kept from now on; a short one is ignored. */
  addSecret(value) {
    if (!value || value.length < MIN_SECRET || this.#secrets.includes(value)) return;
    this.#secrets = [...this.#secrets, value].sort((a, b) => b.length - a.length);
  }
  /** What a stream wrote, as many lines as it ends; the rest waits for its line break. */
  write(stream, chunk, encoding) {
    let pending = this.#pending.get(stream);
    if (!pending) {
      pending = { decoder: new StringDecoder("utf8"), text: "", skipping: false };
      this.#pending.set(stream, pending);
    }
    const text = typeof chunk === "string" ? encoding && encoding !== "utf8" && encoding !== "utf-8" ? Buffer.from(chunk, encoding).toString("utf8") : chunk : pending.decoder.write(Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength));
    let rest = pending.text + text;
    let end = rest.indexOf("\n");
    while (end >= 0) {
      const line = rest.slice(0, end);
      rest = rest.slice(end + 1);
      if (pending.skipping) pending.skipping = false;
      else this.#keep(line);
      end = rest.indexOf("\n");
    }
    if (pending.skipping) {
      pending.text = "";
      return;
    }
    const longest = this.#secrets[0]?.length ?? 0;
    if (rest.length > this.#maxLineChars + longest) {
      const redrawn = rest.lastIndexOf("\r");
      if (redrawn >= 0) rest = rest.slice(redrawn + 1);
    }
    if (rest.length > this.#maxLineChars + longest) {
      this.#keep(this.#safeStart(rest), true);
      pending.skipping = true;
      rest = "";
    }
    pending.text = rest;
  }
  /**
   * The lines kept, each ended by a line break, scrubbed again with every secret known now, such
   * as a token first matched after a line was kept.
   */
  text() {
    return this.scrub(this.#lines.map((line) => `${line}
`).join(""));
  }
  /** How many lines are kept. */
  get size() {
    return this.#lines.length;
  }
  /** `text` with each secret replaced. */
  scrub(text) {
    let clean = text;
    for (const secret of this.#secrets) clean = clean.split(secret).join(REDACTED);
    return clean;
  }
  /**
   * The start of a line still being written, without a secret it may end with: `text` holds more
   * than the longest secret after the cut, so a secret that starts before the cut ends within it,
   * and the cut moves before it.
   */
  #safeStart(text) {
    const longest = this.#secrets[0]?.length ?? 0;
    let cut = text.length - longest;
    let moved = true;
    while (moved) {
      moved = false;
      for (const secret of this.#secrets) {
        let at = cut > 0 ? text.lastIndexOf(secret, cut - 1) : -1;
        while (at >= 0 && at < cut && at + secret.length > cut) {
          cut = at;
          moved = true;
          at = text.lastIndexOf(secret, cut - 1);
        }
      }
    }
    return text.slice(0, cut);
  }
  /** Keeps a line: its last state after a carriage return, scrubbed, cut, then bounded. */
  #keep(raw, cut = false) {
    let line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    const redrawn = line.lastIndexOf("\r");
    if (redrawn >= 0) line = line.slice(redrawn + 1);
    line = this.scrub(line);
    if (cut || line.length > this.#maxLineChars)
      line = `${line.slice(0, this.#maxLineChars)}${CUT}`;
    line = `${this.#now().toISOString()} ${line}`;
    const bytes = Buffer.byteLength(line, "utf8") + 1;
    if (bytes > this.#maxBytes) return;
    this.#lines.push(line);
    this.#bytes += bytes;
    while (this.#lines.length > this.#maxLines || this.#bytes > this.#maxBytes) {
      const first = this.#lines.shift();
      this.#bytes -= Buffer.byteLength(first, "utf8") + 1;
    }
  }
};
function captureOutput(log, stream, name) {
  const write = stream.write.bind(stream);
  stream.write = ((...args) => {
    const [chunk, encoding] = args;
    try {
      if (typeof chunk === "string" || chunk instanceof Uint8Array) {
        log.write(
          name,
          chunk,
          typeof encoding === "string" ? encoding : void 0
        );
      }
    } catch {
    }
    return write(...args);
  });
}

// src/gateway/pod.ts
var GATEWAY_PORT = 8080;
var FAILURE_GRACE_MS = 2 * 6e4;
var ALIVE_IDLE_MS = 5 * 6e4;
var SILENT_IDLE_MS = 5 * 6e4;
function expiry(state, policy, now) {
  if (!state.ready) {
    if (now >= policy.startBy) return "the model was not served in time";
    const { startWithinMs, startedAt } = policy;
    if (startWithinMs !== void 0 && startedAt !== void 0 && now >= startedAt + startWithinMs) {
      return `the model was not served within ${Math.round(startWithinMs / 6e4)} minutes of the container's start`;
    }
    return void 0;
  }
  const wait = state.silent ? policy.silentIdleMs : policy.keptIdleMs;
  if (state.serving || now - state.lastActivity < wait) return void 0;
  if (state.silent) return "its runs' jobs gave no sign of life, and no key job ended them in time";
  return state.awaitingClose ? "it stopped its runs, and no key job ended them in time" : "no run came to use it";
}
function podSettings(env, startedAt = Date.now()) {
  const model = env.CODEMAN_MODEL;
  const adminSha256 = env.CODEMAN_ADMIN_SHA256;
  const startBy = Date.parse(env.CODEMAN_START_BY ?? "");
  const keptIdle = Number(env.CODEMAN_KEPT_IDLE_MINUTES ?? "15");
  const runIdle = Number(env.CODEMAN_RUN_IDLE_MINUTES ?? "30");
  if (!model || !adminSha256 || !/^[0-9a-f]{64}$/.test(adminSha256) || Number.isNaN(startBy)) {
    throw new Error("CODEMAN_MODEL, CODEMAN_ADMIN_SHA256 and CODEMAN_START_BY are required.");
  }
  if (!(keptIdle > 0) || !(runIdle > 0)) throw new Error("Idle limits must be positive.");
  const within = env.CODEMAN_START_WITHIN_MINUTES;
  const startWithin = within === void 0 || within === "" ? void 0 : Number(within);
  if (startWithin !== void 0 && !(startWithin > 0 && Number.isFinite(startWithin))) {
    throw new Error("CODEMAN_START_WITHIN_MINUTES must be a positive number of minutes.");
  }
  return {
    model,
    engine: env.CODEMAN_ENGINE || "ollama",
    adminSha256,
    policy: {
      startBy,
      keptIdleMs: keptIdle * 6e4,
      runIdleMs: runIdle * 6e4,
      aliveIdleMs: ALIVE_IDLE_MS,
      silentIdleMs: SILENT_IDLE_MS,
      ...startWithin === void 0 ? {} : { startWithinMs: startWithin * 6e4, startedAt }
    },
    ollama: parseOllamaVariables(env.CODEMAN_OLLAMA),
    vllm: parseVllmSettings(env.CODEMAN_VLLM),
    fitHint: parseFitHint(env.CODEMAN_FIT),
    contextHint: parseContextHint(env.CODEMAN_FIT),
    gpuMemoryGb: positive(Number(env.CODEMAN_GPU_MEMORY_GB ?? ""))
  };
}
function positive(value) {
  return Number.isFinite(value) && value > 0 ? value : void 0;
}
function parseFitHint(text) {
  if (!text) return void 0;
  try {
    const { contextLength, digest } = JSON.parse(text);
    return Number.isSafeInteger(contextLength) && (contextLength ?? 0) > 0 && typeof digest === "string" && digest !== "" ? { contextLength, digest } : void 0;
  } catch {
    return void 0;
  }
}
function parseContextHint(text) {
  if (!text) return void 0;
  try {
    const { contextLength } = JSON.parse(text);
    return Number.isSafeInteger(contextLength) && contextLength > 0 ? contextLength : void 0;
  } catch {
    return void 0;
  }
}
function fitOptions(variables, settings) {
  return {
    configured: positive(Number(variables.OLLAMA_CONTEXT_LENGTH ?? "")),
    parallel: positive(Number(variables.OLLAMA_NUM_PARALLEL ?? "")) ?? 1,
    kvCacheType: variables.OLLAMA_KV_CACHE_TYPE,
    gpuOverhead: Number(variables.OLLAMA_GPU_OVERHEAD ?? "") || 0,
    gpuMemoryGb: settings.gpuMemoryGb,
    hint: settings.fitHint
  };
}
function ollamaBeside(variables, peakBytes) {
  const own = Number(variables.OLLAMA_GPU_OVERHEAD ?? "") || 0;
  return { ...variables, OLLAMA_GPU_OVERHEAD: String(own + peakBytes) };
}
function ollamaServeEnvironment(base, variables, contextLength, roots) {
  const { RUNPOD_API_KEY: _, ...rest } = base;
  return {
    ...rest,
    ...variables,
    OLLAMA_HOST: "127.0.0.1:11434",
    OLLAMA_KEEP_ALIVE: "-1",
    ...contextLength ? { OLLAMA_CONTEXT_LENGTH: String(contextLength) } : {},
    ...roots
  };
}
var FitFailure = class extends Error {
};
async function prepareOllama(server, model, log, options = { parallel: 1 }) {
  const fetchFn = server.fetch ?? fetch;
  const call = async (path, body) => {
    const response = await fetchFn(`${server.url}${path}`, {
      method: body === void 0 ? "GET" : "POST",
      ...body === void 0 ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }
    });
    if (!response.ok) {
      const text = await response.text().catch(() => "");
      const error3 = /"error"\s*:\s*"([^"]*)"/.exec(text)?.[1];
      throw new Error(`Ollama ${path} failed with ${response.status}${error3 ? `: ${error3}` : ""}.`);
    }
    return response.json();
  };
  await untilUp(server);
  log(`Pulling ${model}.`);
  await pull(server, model);
  const show = await call("/api/show", { model });
  const modelContext = ollamaContextLength(show);
  const family = typeof show?.details?.family === "string" ? show.details.family : void 0;
  const vision = Array.isArray(show?.capabilities) && show.capabilities.includes("vision");
  const listed = modelEntry(await call("/api/tags"), model);
  const parallel = family && OLLAMA_SERIAL_FAMILIES.has(family) ? 1 : options.parallel;
  if (parallel < options.parallel) {
    log(
      `Warning: Ollama ${OLLAMA_VERSION} serves the ${family} family one request at a time, whatever num-parallel says: the requests of the runs on this pod wait for each other.`
    );
  }
  let current = options.configured;
  let loads = 0;
  let gpu;
  const checkGpu = async (placement2) => {
    gpu ??= options.gpu?.() ?? Promise.resolve(void 0);
    const read = await gpu;
    const gpuBytes = read?.totalBytes ?? (options.gpuMemoryGb === void 0 ? void 0 : options.gpuMemoryGb * 1e9);
    if (!offGpu(placement2, options.gpuOverhead ?? 0, gpuBytes)) return;
    throw gpuRefusal(
      model,
      placement2.size,
      gpuBytes,
      read?.said ?? "nvidia-smi was not read"
    );
  };
  const placements = /* @__PURE__ */ new Map();
  const load = async (context) => {
    if (current !== context) {
      await server.restart(context);
      current = context;
      await untilUp(server);
    }
    loads++;
    let error3;
    try {
      await call("/api/generate", { model, keep_alive: -1 });
    } catch (failure) {
      error3 = failure instanceof Error ? failure.message : String(failure);
    }
    const placement2 = error3 === void 0 ? placementOf(await call("/api/ps"), model, listed.digest) : void 0;
    placements.set(context, { placement: placement2, ...error3 ? { error: error3 } : {} });
    const off = placement2 ? placement2.size - placement2.sizeVram : 0;
    const outcome = !placement2 ? `not loaded${error3 ? ` (${error3})` : ""}` : onGpu(placement2) ? "wholly on the GPU" : `${(off / 1e9).toFixed(1)} GB off the GPU`;
    log(
      `Loaded ${model} with ${parallel} parallel request(s) and a context of ${context} tokens: ${outcome}.`
    );
    if (placement2?.sizeVram === 0 && placement2.size > 0) await checkGpu(placement2);
    return placement2;
  };
  const report = (context, placement2, source) => ({
    contextLength: placement2.contextLength ?? context,
    modelContextLength: modelContext,
    requestedParallel: options.parallel,
    parallel,
    source,
    loads,
    digest: listed.digest,
    size: placement2.size,
    sizeVram: placement2.sizeVram,
    family,
    vision
  });
  if (options.configured) {
    const context = options.configured;
    const placement2 = await load(context);
    if (!onGpu(placement2)) {
      const { error: error3 } = placements.get(context) ?? {};
      throw new FitFailure(explicitMessage(model, parallel, context, placement2, error3));
    }
    log(`Serving ${model} with a context length of ${context}, from the pod's settings.`);
    await firstPrompt(server, model, log);
    return report(context, placement2, "settings");
  }
  const candidates = contextCandidates(modelContext);
  const top = candidates.at(-1);
  const { hint } = options;
  const cached = hint && hint.digest === listed.digest && hint.contextLength <= top ? Math.max(hint.contextLength, candidates[0]) : void 0;
  const estimate = estimateContext(candidates, {
    info: show?.model_info ?? {},
    size: listed.size,
    gpuMemoryGb: options.gpuMemoryGb,
    parallel,
    kvCacheType: options.kvCacheType,
    gpuOverhead: options.gpuOverhead ?? 0
  });
  const start = cached ?? estimate ?? top;
  log(
    cached ? `Trying the context that fitted these settings before: ${cached} tokens.` : `Fitting ${model} to the GPU, from ${start} tokens (the model's own is ${modelContext ?? "unknown"}).`
  );
  const best = await searchContext(
    candidates,
    start,
    async (context) => onGpu(await load(context))
  );
  if (best === void 0) {
    const floor = candidates[0];
    const { placement: placement2, error: error3 } = placements.get(floor) ?? { placement: void 0 };
    throw new FitFailure(floorMessage(model, parallel, floor, placement2, error3));
  }
  const placement = current === best ? placements.get(best)?.placement : await load(best);
  if (!onGpu(placement)) {
    const { error: error3 } = placements.get(best) ?? {};
    throw new FitFailure(explicitMessage(model, parallel, best, placement, error3));
  }
  log(`Serving ${model} with a context length of ${best}.`);
  await firstPrompt(server, model, log);
  return report(best, placement, cached === best && loads === 1 ? "cache" : "search");
}
var FIRST_PROMPT_MS = 3e5;
async function firstPrompt(server, model, log) {
  const started = performance.now();
  const took = () => ((performance.now() - started) / 1e3).toFixed(1);
  try {
    const response = await (server.fetch ?? fetch)(`${server.url}/api/generate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model,
        prompt: "Hi",
        stream: false,
        keep_alive: -1,
        options: { num_predict: 2 }
      }),
      signal: AbortSignal.timeout(FIRST_PROMPT_MS)
    });
    const text = await response.text();
    if (!response.ok) {
      const error3 = /"error"\s*:\s*"([^"]*)"/.exec(text)?.[1];
      throw new Error(`it answered ${response.status}${error3 ? `: ${error3}` : ""}`);
    }
    log(`Ollama ran its first prompt in ${took()} s.`);
  } catch (failure) {
    const why = failure instanceof Error && failure.name === "TimeoutError" ? `no answer within ${FIRST_PROMPT_MS / 1e3} s` : failure instanceof Error ? failure.message : String(failure);
    log(
      `Warning: Ollama's first prompt failed after ${took()} s (${why}); the pod serves anyway, and its first request may be slower.`
    );
  }
}
function modelEntry(tags, model) {
  const models = tags?.models;
  if (!Array.isArray(models)) return {};
  const names = [model, `${model}:latest`];
  const entry = models.find((one) => names.some((name) => one.name === name || one.model === name));
  return {
    ...typeof entry?.digest === "string" ? { digest: entry.digest } : {},
    ...typeof entry?.size === "number" ? { size: entry.size } : {}
  };
}
async function pull(server, model) {
  const response = await (server.fetch ?? fetch)(`${server.url}/api/pull`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ model, stream: true })
  });
  if (!response.ok || !response.body)
    throw new Error(`Ollama /api/pull failed with ${response.status}.`);
  const decoder = new TextDecoder();
  let rest = "";
  let last = {};
  for await (const chunk of response.body) {
    const lines = (rest + decoder.decode(chunk, { stream: true })).split("\n");
    rest = lines.pop() ?? "";
    for (const line of lines) {
      if (line.trim() === "") continue;
      last = JSON.parse(line);
      if (last.error) throw new Error(`Ollama could not pull ${model}: ${last.error}`);
    }
  }
  if (rest.trim() !== "") last = JSON.parse(rest);
  if (last.error || last.status !== "success") {
    throw new Error(`Ollama could not pull ${model}: ${last.error ?? last.status ?? "no status"}`);
  }
}
async function untilUp(server) {
  const wait = server.wait ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  for (let attempt = 0; attempt < 120; attempt++) {
    try {
      if ((await (server.fetch ?? fetch)(`${server.url}/api/version`)).ok) return;
    } catch {
    }
    await wait(1e3);
  }
  throw new Error("Ollama did not start.");
}
function ollamaPrimary(server, model, log) {
  const fetchFn = server.fetch ?? fetch;
  const wait = server.wait ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const generate = async (keepAlive) => {
    const response = await fetchFn(`${server.url}/api/generate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model, keep_alive: keepAlive })
    });
    if (!response.ok) throw new Error(`Ollama /api/generate answered ${response.status}.`);
    await response.text();
  };
  const loaded = async () => {
    const response = await fetchFn(`${server.url}/api/ps`);
    if (!response.ok) throw new Error(`Ollama /api/ps answered ${response.status}.`);
    return placementOf(await response.json(), model, void 0);
  };
  let out = false;
  return {
    unload: async () => {
      if (out) return;
      await generate(0);
      for (let attempt = 0; attempt < 120; attempt++) {
        if (!await loaded()) {
          out = true;
          return;
        }
        await wait(500);
      }
      throw new Error(`Ollama still holds ${model} a minute after it was asked to unload it.`);
    },
    load: async () => {
      out = false;
      await generate(-1);
      const placement = await loaded();
      if (!onGpu(placement)) {
        log(`Warning: ${model} loaded again, but not wholly on the GPU: its requests are slower.`);
      }
    }
  };
}
var NO_ENGINE = "none";
var NO_PRIMARY = {
  absent: true,
  unload: async () => void 0,
  load: async () => void 0
};
function engineRefusal(engine, served, hasGenerators) {
  if (engine === NO_ENGINE) {
    return hasGenerators ? void 0 : "it serves generators only, and its environment names none";
  }
  return served.includes(engine) ? void 0 : `it was created for the engine ${engine}, which the gateway does not serve`;
}
async function serveGeneratorsOnly(prepared, gateway, supervisor, options) {
  const wait = options.wait ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  try {
    await prepared;
    if (supervisor) supervisor.primary = NO_PRIMARY;
    gateway.ready = true;
    gateway.lastActivity = (options.now ?? Date.now)();
    options.log("Ready: the pod serves its generators only.");
  } catch (error3) {
    const message3 = error3 instanceof Error ? error3.message : String(error3);
    gateway.failure = message3;
    if (error3 instanceof HostCudaTooOld) gateway.failureCode = error3.code;
    options.log(`Not serving its generators: ${message3}`);
    await wait(FAILURE_GRACE_MS);
    await options.terminate(`its generators could not be served: ${message3}`);
  }
}

// src/gateway/roots.ts
import { mkdir as mkdir2, rm as rm3, writeFile as writeFile2 } from "node:fs/promises";
import { join as join4 } from "node:path";
import { rootCertificates } from "node:tls";
var ROOTS_VARIABLES = [
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
  "REQUESTS_CA_BUNDLE",
  "CURL_CA_BUNDLE"
];
function rootsPem(roots = rootCertificates) {
  return roots.map((root) => `${root}
`).join("");
}
var HOME_VARIABLE = "CODEMAN_BOOTSTRAP_HOME";
function rootsDirectory(env) {
  return join4(env[HOME_VARIABLE] || "/tmp/codeman", "roots");
}
async function writeRoots(directory, roots = rootCertificates) {
  await rm3(directory, { recursive: true, force: true });
  await mkdir2(directory, { recursive: true, mode: 493 });
  const file = join4(directory, "roots.pem");
  await writeFile2(file, rootsPem(roots), { mode: 420 });
  return {
    SSL_CERT_FILE: file,
    SSL_CERT_DIR: directory,
    REQUESTS_CA_BUNDLE: file,
    CURL_CA_BUNDLE: file
  };
}
function replacedRoots(base, roots) {
  return ROOTS_VARIABLES.filter((name) => base[name] && base[name] !== roots[name]).map(
    (name) => `${name}=${base[name]}`
  );
}

// src/gateway/supervisor.ts
import { createHash as createHash3, randomBytes as randomBytes2 } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir as mkdir3, rm as rm4, stat as stat2 } from "node:fs/promises";
import { join as join5 } from "node:path";
var TASKS = {
  image: "image",
  edit: "image",
  video: "video",
  speech: "speech",
  music: "music",
  "3d": "3d"
};
var TIMEOUTS = {
  image: 600,
  edit: 600,
  video: 3600,
  speech: 900,
  music: 1800,
  "3d": 900
};
var MAX_BODY_BYTES2 = 24 * 1024 * 1024;
var MAX_OUTPUT_BYTES = 64 * 1024 * 1024;
var RUN_PENDING = 4;
var MAX_QUEUED = 16;
var RUN_KEPT = 16;
var KEEP_MS = 60 * 6e4;
var LOAD_GRACE_MS = 20 * 6e4;
var CRASHES = 3;
var CRASH_WINDOW_MS = 30 * 6e4;
var STOP_MS = 35e3;
var BEFORE_MS = 1e3;
var SETTLE_MS = 6e4;
var POLL_FAILURES = 5;
var JOB_PATH = /^\/generators\/jobs\/([0-9a-f]{32})(\/output)?$/;
var FINAL = /* @__PURE__ */ new Set(["succeeded", "failed", "cancelled"]);
var FAILED_CODES = {
  [HOST_MEMORY]: "host_memory",
  [MEMORY_ESTIMATE]: "memory_estimate"
};
var MEASURED_JOBS = 16;
var Supervisor = class {
  #options;
  #now;
  #state = "preparing";
  #step = "starting";
  #failure;
  /** A marker of the failure's cause: `host-cuda` for the host's driver (decision 20). */
  #failureCode;
  #served = [];
  #launch;
  #gpuCheck;
  /** What prepares the generators per run; without one, every generator is prepared. */
  #preparer;
  /** The kinds the runs asked for before the generators were known. */
  #requested = /* @__PURE__ */ new Set();
  #primary;
  /** Who has the GPU, when the services swap. */
  #gpu = "primary";
  /** Whether the services swap: the options', unless the primary could not start beside them. */
  #swaps;
  /** The GPU's total memory, in MiB, for the live checks; undefined until read. */
  #gpuTotalMib;
  #jobs = /* @__PURE__ */ new Map();
  /** The jobs waiting, of every family, oldest first. */
  #queue = [];
  #processes = /* @__PURE__ */ new Map();
  #stopped = /* @__PURE__ */ new WeakSet();
  /**
   * The servers that ran a job, and so may hold GPU memory until they exit; one started only to
   * check jobs holds none, and a swap leaves it up.
   */
  #used = /* @__PURE__ */ new WeakSet();
  #crashes = /* @__PURE__ */ new Map();
  #failedFamilies = /* @__PURE__ */ new Map();
  /** The cause's marker of a family's failure, when known: `host-memory`. */
  #failedCodes = /* @__PURE__ */ new Map();
  /** The models whose files could not be prepared, each with why. */
  #failedModels = /* @__PURE__ */ new Map();
  /** Each server's OOM kills before it started, and the model of its last job. */
  #oomBefore = /* @__PURE__ */ new WeakMap();
  #serving = /* @__PURE__ */ new WeakMap();
  /** The model each server keeps loaded, from its last job when that succeeded. */
  #loaded = /* @__PURE__ */ new WeakMap();
  /** Why each server stopped, worked out once. */
  #whyStopped = /* @__PURE__ */ new WeakMap();
  /** The jobs taken from the queue whose servers are not done with them (`#next`). */
  #active = /* @__PURE__ */ new Set();
  /** Whether the primary is out, or on its way out or back, for jobs (`#swapWorker`). */
  #swapping = false;
  /**
   * What each server held on the GPU once its last job ended, in MiB; undefined when it is not
   * known. A server without an entry ran no job, and holds nothing.
   */
  #held = /* @__PURE__ */ new WeakMap();
  /** The jobs measured, the newest last, and the last swap's measures. */
  #measured = [];
  #swap = {};
  /** The generator's bytes the primary's unload made room for, during a swap. */
  #madeRoom = 0;
  constructor(options) {
    this.#options = options;
    this.#now = options.now ?? Date.now;
    this.#swaps = options.swaps;
  }
  /**
   * Whether the services swap. Set before the primary serves: the gateway swaps instead when the
   * primary cannot start beside the generators (step 26 of the plan for generators).
   */
  get swaps() {
    return this.#swaps;
  }
  set swaps(swaps) {
    if (this.#primary) throw new Error("The services' sharing is set before the primary serves.");
    this.#swaps = swaps;
  }
  /** The GPU's total memory, in MiB, which `/admin/status` reports with the measures. */
  set gpuTotalMib(mib2) {
    this.#gpuTotalMib = mib2;
  }
  /** What the third stage is doing, for the status. */
  set step(text) {
    this.#step = text;
  }
  /**
   * The generators are known: jobs are taken, each family's server starts on demand. `gpuCheck`,
   * on a GPU only, is asked after a job's CUDA error. With `preparer`, each generator downloads
   * once a run asks for its kind, and its jobs wait for it; without, all are prepared already.
   */
  ready(served, launch, gpuCheck, preparer) {
    this.#served = [...served];
    this.#launch = launch;
    this.#gpuCheck = gpuCheck;
    this.#preparer = preparer;
    this.#state = "ready";
    this.#step = "ready";
    if (preparer && this.#requested.size > 0) preparer.request([...this.#requested]);
    this.#requested.clear();
    this.#pump();
  }
  /**
   * A run opened that may use the generators of `kinds` (decision 5 of the plan for media stages
   * in teams): what they need starts preparing, in the background, unless a run asked for it.
   */
  prepare(kinds) {
    if (kinds.length === 0 || this.#state === "failed") return;
    if (this.#preparer) this.#preparer.request(kinds);
    else if (this.#state === "preparing") for (const kind of kinds) this.#requested.add(kind);
  }
  /** A model's files could not be prepared: its jobs fail, and new ones get `503`. */
  failModel(model, failure) {
    this.#failedModels.set(model, failure);
    this.#options.log(`${model} serves no jobs: ${failure}`);
    for (const job of this.#queue.filter((one) => one.model === model)) {
      this.#queue.splice(this.#queue.indexOf(job), 1);
      this.#finish(job, "failed", `${model} failed: ${failure}`);
    }
  }
  /**
   * The third stage failed: the generators never serve, and the primary goes on. `code` marks a
   * cause the callers tell apart: `host-cuda` when the host's driver is too old.
   */
  fail(reason, code) {
    this.#state = "failed";
    this.#failure = reason;
    this.#failureCode = code;
    this.#options.log(`The generators will not serve: ${reason}`);
    for (const job of this.#queue.splice(0)) this.#finish(job, "failed", reason, code);
  }
  /** The primary serves: jobs may run, and swap it out when the services swap. */
  set primary(primary) {
    this.#primary = primary;
    this.#pump();
  }
  /** The supervisor's state, for `/admin/status`. */
  status() {
    const jobs = [...this.#jobs.values()];
    return {
      state: this.#state,
      step: this.#step,
      ...this.#failure ? { failure: this.#failure } : {},
      ...this.#failureCode ? { failureCode: this.#failureCode } : {},
      swaps: this.#swaps,
      ...this.#swaps || this.#gpu === "generators" ? { gpu: this.#gpu } : {},
      models: this.#served.map(({ model, kind, family }) => ({ model, kind, family })),
      families: [...this.#processes.keys()],
      ...this.#failedFamilies.size > 0 ? { failedFamilies: Object.fromEntries(this.#failedFamilies) } : {},
      ...this.#failedModels.size > 0 ? { failedModels: Object.fromEntries(this.#failedModels) } : {},
      ...this.#preparer ? { preparation: this.#preparer.status() } : {},
      queued: this.#queue.length,
      running: jobs.filter((job) => job.state === "running").length,
      measured: {
        jobs: [...this.#measured],
        swap: { ...this.#swap },
        ...this.#gpuTotalMib === void 0 ? {} : { gpu_total_mib: this.#gpuTotalMib }
      }
    };
  }
  /** Stops every family's server, as when the pod terminates. */
  async stop() {
    for (const job of [...this.#jobs.values()]) this.#delete(job);
    await Promise.all([...this.#processes.keys()].map((family) => this.#stopFamily(family)));
  }
  /** Cancels and deletes the jobs of a run that ended or stopped: its token opens nothing now. */
  endRun(run) {
    for (const job of [...this.#jobs.values()]) if (job.run === run) this.#delete(job);
  }
  /**
   * Serves a generators route for an authorized run:
   *
   * - `GET /generators`: the state and the models served;
   * - `POST /generators/jobs`: a job, checked by the family's server, then queued;
   * - `GET /generators/jobs/<id>` and `DELETE /generators/jobs/<id>`;
   * - `GET /generators/jobs/<id>/output`: the output, streamed from the gateway's copy.
   */
  async handle(caller, request, response, path) {
    this.#sweep();
    const method = request.method ?? "GET";
    if (path === "/generators" && method === "GET") {
      return send2(response, 200, {
        state: this.#state,
        ...this.#state === "ready" ? {} : { step: this.#step },
        ...this.#failure ? { failure: this.#failure } : {},
        ...this.#failureCode ? { failureCode: this.#failureCode } : {},
        swaps: this.#swaps,
        models: this.#served.map(({ model, kind }) => ({ model, kind }))
      });
    }
    if (path === "/generators/jobs" && method === "POST")
      return this.#submit(caller, request, response);
    const match = JOB_PATH.exec(path);
    const job = match ? this.#jobs.get(match[1]) : void 0;
    if (!match) return send2(response, 404, error2("Not found."));
    if (!job || job.run !== caller.run) return send2(response, 404, error2("No such job."));
    if (match[2]) {
      if (method !== "GET") return send2(response, 405, error2("Method not allowed."));
      return this.#output(job, response);
    }
    if (method === "GET") return send2(response, 200, describe(job));
    if (method === "DELETE") {
      this.#delete(job);
      return send2(response, 200, { deleted: job.id });
    }
    return send2(response, 405, error2("Method not allowed."));
  }
  async #submit(caller, request, response) {
    if (this.#state !== "ready") {
      const preparing2 = this.#state === "preparing";
      return send2(
        response,
        503,
        error2(
          preparing2 ? `The generators are not ready yet: ${this.#step}.` : `The generators failed: ${this.#failure}`,
          preparing2 ? "generators_preparing" : this.#failureCode === "host-cuda" ? "host_cuda" : "generators_failed"
        )
      );
    }
    const text = await readBody2(request, MAX_BODY_BYTES2);
    if (text === void 0) {
      return send2(response, 413, error2(`The body is larger than ${MAX_BODY_BYTES2} bytes.`));
    }
    let body;
    try {
      body = JSON.parse(text);
    } catch {
      body = void 0;
    }
    if (typeof body !== "object" || body === null || Array.isArray(body)) {
      return send2(response, 400, error2("The body must be a JSON object."));
    }
    const { model, task, timeout } = body;
    const served = this.#served.find((one) => one.model === model);
    if (!served) {
      const names = this.#served.map((one) => one.model).join(", ");
      return send2(response, 404, error2(`\`model\` is not served here; it serves ${names}.`));
    }
    if (typeof task !== "string" || TASKS[task] !== served.kind) {
      const tasks = Object.keys(TASKS).filter((one) => TASKS[one] === served.kind);
      return send2(response, 400, error2(`\`task\` must be ${tasks.join(" or ")} for this model.`));
    }
    const failed = this.#failedFamilies.get(served.family);
    if (failed) {
      return send2(
        response,
        503,
        error2(
          `The ${served.family} generators failed: ${failed}`,
          FAILED_CODES[this.#failedCodes.get(served.family) ?? ""]
        )
      );
    }
    const failedModel = this.#failedModels.get(served.model);
    if (failedModel) {
      return send2(
        response,
        503,
        error2(`${served.model} failed: ${failedModel}`, "generators_failed")
      );
    }
    const pending = [...this.#jobs.values()].filter(
      (job2) => job2.run === caller.run && !FINAL.has(job2.state)
    );
    if (pending.length >= RUN_PENDING) {
      return send2(
        response,
        429,
        error2(`This run has ${RUN_PENDING} jobs queued or running already.`)
      );
    }
    if (this.#queue.length >= MAX_QUEUED) {
      return send2(response, 429, error2(`${MAX_QUEUED} jobs wait already; try again later.`));
    }
    const preparing = this.#preparer !== void 0 && !this.#preparer.isReady(served.model);
    if (!preparing) {
      const refused = await this.#check(served.family, text);
      if (refused) {
        return send2(response, refused.status, error2(refused.reason));
      }
    }
    const now = this.#now();
    const record = caller.record();
    record.start = now;
    const job = {
      id: randomBytes2(16).toString("hex"),
      run: caller.run,
      model: served.model,
      task,
      family: served.family,
      body: text,
      timeout: typeof timeout === "number" ? timeout : TIMEOUTS[task] ?? 600,
      state: "queued",
      created: now,
      record,
      measured: {},
      cancel: new AbortController(),
      deleted: false,
      ...preparing ? { preparing: true } : {}
    };
    this.#jobs.set(job.id, job);
    this.#queue.push(job);
    if (preparing) void this.#prepared(job);
    this.#pump();
    response.writeHead(202, {
      "Content-Type": "application/json",
      Location: `/generators/jobs/${job.id}`
    });
    response.end(JSON.stringify(describe(job)));
  }
  /**
   * Has the family's server check a job's parameters (`POST /validate`), twice at most, since a swap
   * may stop the server between its start and the check. Gives the refusal's status and reason, or
   * undefined when the job may run.
   */
  async #check(family, text) {
    let checked;
    for (let attempt = 1; !checked; attempt++) {
      try {
        const server = await this.#process(family);
        checked = await readJson(await server.request("POST", "/validate", text));
      } catch (failure) {
        if (attempt < 2) continue;
        return {
          status: 503,
          reason: `The ${family} generator server could not check the job: ${message2(failure)}`
        };
      }
    }
    if (checked.status === 200) return void 0;
    const reason = checked.value?.error;
    return {
      status: checked.status >= 400 && checked.status < 500 ? checked.status : 502,
      reason: typeof reason === "string" ? reason : "The generator server refused the job."
    };
  }
  /**
   * Waits for a job's generator to be prepared, which asks for it when no run did, then has its
   * family's server check it; the job then takes its place in the queue, or fails with why.
   */
  async #prepared(job) {
    try {
      await this.#preparer?.ready(job.model);
    } catch (failure) {
      const code = failure.code;
      this.#unqueue(job);
      return this.#finish(
        job,
        "failed",
        `${job.model} could not be prepared: ${message2(failure)}`,
        typeof code === "string" ? code : void 0
      );
    }
    if (FINAL.has(job.state)) return;
    const refused = await this.#check(job.family, job.body);
    if (FINAL.has(job.state)) return;
    if (refused) {
      this.#unqueue(job);
      return this.#finish(job, "failed", refused.reason);
    }
    job.preparing = void 0;
    this.#pump();
  }
  /** Takes a job from the queue, when it is there. */
  #unqueue(job) {
    const at = this.#queue.indexOf(job);
    if (at >= 0) this.#queue.splice(at, 1);
  }
  /** Whether a job waits that may take its place now. */
  #waiting() {
    return this.#queue.filter((job) => !job.preparing);
  }
  /** Streams a succeeded job's output from the gateway's copy. */
  async #output(job, response) {
    if (job.state !== "succeeded" || !job.file) {
      return send2(response, 409, error2(`The job is ${job.state}.`));
    }
    const size = (await stat2(job.file)).size;
    response.writeHead(200, {
      "Content-Type": String(job.output?.media_type ?? "application/octet-stream"),
      "Content-Length": String(size),
      "Cache-Control": "no-store"
    });
    await new Promise((resolve, reject) => {
      const stream = createReadStream(job.file);
      stream.once("error", reject);
      response.once("close", resolve);
      stream.pipe(response);
    });
  }
  /** Starts the jobs that may run now, beside the primary or in its place. */
  #pump() {
    if (this.#state !== "ready" || !this.#primary) return;
    if (this.#swaps) {
      void this.#swapWorker();
      return;
    }
    for (let job = this.#next(); job; job = this.#next()) void this.#runBeside(job);
  }
  /**
   * Takes the next job from the queue, or nothing while none may start: the only place that
   * decides whether a job starts now. One runs at a time on the pod, whatever its family, the
   * oldest first (decision 36): PyTorch's cache in one family's process may grow into all the
   * memory left, which another's job could not take back. Whoever takes a job removes it from
   * `#active` once its server is done with it.
   */
  #next() {
    if (this.#active.size > 0) return void 0;
    const job = this.#waiting()[0];
    if (!job) return void 0;
    this.#unqueue(job);
    this.#active.add(job);
    return job;
  }
  /**
   * Runs a job beside the primary, then lets the next one start, however it ended. The primary
   * serves again first when the host's memory had no room for both (`#roomFor`).
   */
  async #runBeside(job) {
    try {
      await this.#run(job);
      await this.#settle(job.family);
    } finally {
      if (this.#gpu === "generators") await this.#toPrimary();
      this.#active.delete(job);
      this.#pump();
    }
  }
  /**
   * Waits until a family's server runs no job: a cancelled or late one, finished for its caller,
   * goes on until its pipeline's next step, with its memory. One that goes on too long loses its
   * server, which the family's next job starts again.
   */
  async #settle(family) {
    const started = this.#processes.get(family);
    const server = await started?.catch(() => void 0);
    if (!server) return;
    let gone = false;
    void server.exited.then(() => {
      gone = true;
    });
    const never = new AbortController().signal;
    const limit = this.#options.settleMs ?? SETTLE_MS;
    const deadline = this.#now() + limit;
    for (; ; ) {
      const health = await server.request("GET", "/health", void 0, AbortSignal.timeout(limit)).then(readJson).catch(() => void 0);
      if (gone) {
        if (this.#processes.get(family) === started) this.#processes.delete(family);
        return;
      }
      const jobs = health?.value?.jobs;
      if (health?.status === 200 && jobs?.queued === 0 && jobs.running === 0) return;
      if (this.#now() >= deadline) break;
      await this.#wait(this.#options.pollMs ?? 1e3, never, server);
    }
    this.#options.log(
      `The ${family} generator server still runs a job that ended ${limit / 1e3} s ago: it stops, for the next job.`
    );
    await this.#stopFamily(family);
  }
  /**
   * Runs the jobs one at a time, the oldest first, with the GPU to themselves: the primary
   * unloads before the first, each family's server stops before another's job and after the
   * last, and the primary loads again once none waits.
   */
  async #swapWorker() {
    if (this.#swapping) return;
    this.#swapping = true;
    try {
      for (let job = this.#next(); job; job = this.#next()) {
        try {
          await this.#runSwapped(job);
        } finally {
          this.#active.delete(job);
        }
      }
      if (this.#gpu === "generators") await this.#toPrimary();
    } finally {
      this.#swapping = false;
    }
    if (this.#waiting().length > 0) this.#pump();
  }
  /** Runs a job with the GPU to itself, the primary and the other families' servers out of it. */
  async #runSwapped(job) {
    job.record.forwarded ??= this.#now();
    if (this.#gpu === "primary") {
      const unload = await this.#toGenerators(job);
      if (unload !== void 0) job.measured.unload_s = unload;
    }
    for (const family of [...this.#processes.keys()]) {
      if (family !== job.family) await this.#stopFamily(family, true);
    }
    const need = this.#need([job]);
    if (need && need.bytes > this.#madeRoom) await this.#moreRoom(need);
    await this.#run(job);
    if (this.#waiting()[0]?.family !== job.family) await this.#stopFamily(job.family, true);
  }
  /**
   * Makes sure that the host's memory holds a job's generator before its server gets the job, in
   * every mode and beside any engine (decision 39 of the plan for generators), so that no job
   * loads into a memory the kernel would then take back by killing a process. The need is its
   * files and `HOST_MEMORY_MARGIN_BYTES`, or the margin alone when its server has it loaded.
   *
   * Without room, it frees what it can and reads the room again after each, so nothing is counted
   * by guess: its family's server when that holds another model, which would be unloaded anyway;
   * the other families' idle servers; then the primary, taken out for this job when the services
   * coexist, or stopped when it sleeps. Gives why the job must fail when the room still falls
   * short, and undefined when the job may go on, as when the room cannot be read.
   */
  async #roomFor(job) {
    const readers = this.#options.hostMemory;
    if (!readers?.room) return void 0;
    const { model, family } = job;
    const files = this.#served.find((one) => one.model === model)?.bytes ?? 0;
    const serverOf = async (one) => this.#processes.get(one)?.catch(() => void 0);
    const loadedBy = async (one) => {
      const server = await serverOf(one);
      return server && this.#loaded.get(server);
    };
    const short = async () => {
      const room = await readers.room?.().catch(() => void 0);
      if (!room) {
        this.#options.log(`The host's free memory could not be read: ${model} runs unchecked.`);
        return void 0;
      }
      const loaded = await loadedBy(family) === model;
      const need = (loaded ? 0 : files) + HOST_MEMORY_MARGIN_BYTES;
      job.measured.host_memory_need_mib = mib(need);
      job.measured.host_memory_room_mib = mib(room.bytes);
      const margin = `a margin of ${gibText(HOST_MEMORY_MARGIN_BYTES)} GiB`;
      const what = loaded ? `it is loaded, and ${margin} takes ${gibText(need)} GiB` : `its files (${gibText(files)} GiB) and ${margin} take ${gibText(need)} GiB`;
      const sum2 = `${what}, and ${roomText(room)}`;
      if (need > room.bytes) return sum2;
      this.#options.log(`The host's memory holds ${model}: ${sum2}.`);
      return void 0;
    };
    let sum = await short();
    if (sum === void 0) return void 0;
    const others = [...this.#processes.keys()].filter((one) => one !== family);
    const own = await loadedBy(family) === model ? [] : [family];
    for (const one of [...own, ...others]) {
      const server = await serverOf(one);
      if (!server || !this.#used.has(server)) continue;
      this.#options.log(
        `The host's memory has no room for ${model}: ${sum}. The idle ${one} generator server stops.`
      );
      await this.#stopFamily(one, true);
      job.measured.host_memory_action = "servers-stopped";
      sum = await short();
      if (sum === void 0) return void 0;
    }
    const primary = this.#primary;
    if (primary && !primary.absent) {
      if (this.#gpu === "primary") {
        this.#options.log(
          `The host's memory has no room for ${model} beside the primary: ${sum}. The primary goes out for this job.`
        );
        const unload = await this.#toGenerators(job);
        if (unload !== void 0) job.measured.unload_s = unload;
        job.measured.host_memory_action = "engine-out";
        sum = await short();
        if (sum === void 0) return void 0;
      }
      const stopped = await primary.stop?.(`the host's memory has no room for ${model}: ${sum}`).catch((failure) => {
        this.#options.log(`Could not stop the primary: ${message2(failure)}.`);
        return void 0;
      });
      if (stopped) {
        this.#swap = { ...this.#swap, ...wayOf(stopped) };
        job.measured.host_memory_action = "engine-out";
        sum = await short();
        if (sum === void 0) return void 0;
      }
    }
    job.measured.host_memory_action = "refused";
    const limit = await readers.limit().catch(() => void 0);
    return hostMemoryRefusal(model, sum, limit, readers.askedGb);
  }
  /** The largest generator of `jobs`, by its files' bytes. */
  #need(jobs) {
    let need;
    for (const job of jobs) {
      const bytes = this.#served.find((one) => one.model === job.model)?.bytes ?? 0;
      if (!need || bytes > need.bytes) need = { model: job.model, bytes };
    }
    return need;
  }
  /** Swaps the primary out for `job`, and gives the seconds its unload took. */
  async #toGenerators(job) {
    const started = this.#now();
    await this.#options.queue.hold();
    this.#gpu = "generators";
    const next = this.#need([job, ...this.#waiting()]);
    this.#madeRoom = next?.bytes ?? 0;
    try {
      const unloading = this.#now();
      const outcome = await this.#primary?.unload(next) ?? void 0;
      const unload = seconds(unloading, this.#now());
      this.#swap = {
        ...wayOf(outcome),
        unload_s: unload,
        gpu_after_unload_mib: await this.#gpuMemory()
      };
      this.#options.log(
        `Unloaded the primary for the generators in ${((this.#now() - started) / 1e3).toFixed(0)} s${outcome ? `, by ${outcome.way === "sleep" ? "sleeping" : "stopping it"}` : ""}.`
      );
      return unload;
    } catch (failure) {
      this.#options.log(
        `Could not unload the primary: ${message2(failure)}; the generators run anyway.`
      );
      return void 0;
    }
  }
  /** Asks the primary, out already, for room for a larger generator than its unload made. */
  async #moreRoom(next) {
    this.#madeRoom = next.bytes;
    try {
      const outcome = await this.#primary?.unload(next) ?? void 0;
      if (outcome) this.#swap = { ...this.#swap, ...wayOf(outcome) };
    } catch (failure) {
      this.#options.log(`Could not make more room for ${next.model}: ${message2(failure)}.`);
    }
  }
  /** The GPU's memory in use, in MiB, or undefined when it cannot be read. */
  async #gpuMemory() {
    try {
      return await this.#options.gpuMemory?.() ?? void 0;
    } catch {
      return void 0;
    }
  }
  /** The GPU's memory in use and the host's the pod uses, in MiB, each undefined when unread. */
  async #memory() {
    const host = async () => mib(await this.#options.hostMemoryUsed?.());
    const [gpu, used] = await Promise.all([this.#gpuMemory(), host().catch(() => void 0)]);
    return { gpu, host: used };
  }
  async #toPrimary() {
    await Promise.all([...this.#processes.keys()].map((family) => this.#stopFamily(family, true)));
    const started = this.#now();
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        const outcome = await this.#primary?.load() ?? void 0;
        if (outcome?.way === "restart") this.#swap = { ...this.#swap, ...wayOf(outcome) };
        this.#swap.load_s = seconds(started, this.#now());
        this.#swap.gpu_after_load_mib = await this.#gpuMemory();
        this.#options.log(
          `Loaded the primary again in ${((this.#now() - started) / 1e3).toFixed(0)} s.`
        );
        break;
      } catch (failure) {
        this.#options.log(`Could not load the primary again (try ${attempt}): ${message2(failure)}`);
      }
    }
    this.#gpu = "primary";
    this.#options.queue.release();
  }
  /** A family's server, started when it is not running. */
  #process(family) {
    let started = this.#processes.get(family);
    if (started) return started;
    const launch = this.#launch;
    if (!launch) return Promise.reject(new Error("the generators are not ready"));
    const before = this.#options.hostMemory?.kills().catch(() => void 0);
    started = launch(family);
    this.#processes.set(family, started);
    started.then(
      (server) => {
        if (before) this.#oomBefore.set(server, before);
        void server.exited.then(async () => this.#exited(family, server, await this.#why(server)));
      },
      (failure) => {
        if (this.#processes.get(family) === started) this.#processes.delete(family);
        this.#crashed(family, message2(failure));
      }
    );
    return started;
  }
  #exited(family, server, why) {
    const current = this.#processes.get(family);
    void current?.then((one) => {
      if (one === server && this.#processes.get(family) === current) this.#processes.delete(family);
    });
    if (this.#stopped.has(server)) return;
    this.#options.log(why.text);
    this.#crashed(family, why.text, why.code);
  }
  /**
   * Why a server stopped, once it did: when it was killed (`killed` in family.ts) and the cgroup's
   * OOM kills rose since it started, the host's memory, marked `HOST_MEMORY` (decision 23 of the
   * plan for generators), or `MEMORY_ESTIMATE` when the host gave what the pod asked for (step
   * 41). Otherwise its end, its signal first and, when killed, a short excerpt
   * of its output rather than its last lines, which loading fills with progress bars.
   */
  #why(server) {
    let why = this.#whyStopped.get(server);
    if (!why) {
      why = (async () => {
        const end = await server.ended;
        const { family } = server;
        if (!killed(end)) return { text: `The ${family} generator server stopped: ${end.reason}` };
        const model = this.#serving.get(server);
        const readers = this.#options.hostMemory;
        const before = await this.#oomBefore.get(server);
        const after = await readers?.kills().catch(() => void 0);
        if (before !== void 0 && after !== void 0 && after > before) {
          const limit = await readers?.limit().catch(() => void 0);
          return hostMemoryBlame(model ?? `the ${family} generators`, limit, readers?.askedGb);
        }
        const how = end.signal ?? `code ${end.code}`;
        const output = lastOutput(end.lines);
        return {
          text: `The ${family} generator server was killed with ${how}${model ? ` while ${model} loaded or ran` : ""}${output ? `; its last output: ${output}` : "."}`
        };
      })();
      this.#whyStopped.set(server, why);
    }
    return why;
  }
  /** Counts a server's unexpected end; too many in a while fail the family's jobs. */
  #crashed(family, reason, code) {
    const now = this.#now();
    const recent = [...this.#crashes.get(family) ?? [], now].filter(
      (at) => now - at < CRASH_WINDOW_MS
    );
    this.#crashes.set(family, recent);
    if (recent.length < CRASHES) return;
    this.retire(
      family,
      `its server stopped ${recent.length} times in ${CRASH_WINDOW_MS / 6e4} minutes, the last: ${reason}`,
      code
    );
  }
  /**
   * A family serves no more jobs, for `failure`: its queued jobs fail with it, and new ones get
   * `503`. The others and the primary go on. A family whose server stops too often is retired so,
   * and one whose GPU check failed (`checkGeneratorsGpu` in generators.ts), before it serves.
   */
  retire(family, failure, code) {
    this.#failedFamilies.set(family, failure);
    if (code) this.#failedCodes.set(family, code);
    this.#options.log(`The ${family} generators serve no more jobs: ${failure}`);
    for (const job of this.#queue.filter((one) => one.family === family)) {
      this.#queue.splice(this.#queue.indexOf(job), 1);
      this.#finish(job, "failed", `The ${family} generators failed: ${failure}`, code);
    }
  }
  /** Stops a family's server; with `used`, only one that ran a job, which may hold the GPU. */
  async #stopFamily(family, used = false) {
    const started = this.#processes.get(family);
    if (!started) return;
    const server = await started.catch(() => void 0);
    if (!server || used && !this.#used.has(server)) return;
    if (this.#processes.get(family) === started) this.#processes.delete(family);
    this.#stopped.add(server);
    await server.stop();
  }
  /** Runs a job on its family's server, from its submission to its output, or its end. */
  async #run(job) {
    const signal = job.cancel.signal;
    if (signal.aborted) return this.#finish(job, "cancelled");
    if (this.#failedFamilies.has(job.family)) {
      return this.#finish(
        job,
        "failed",
        `The ${job.family} generators failed: ${this.#failedFamilies.get(job.family)}`,
        this.#failedCodes.get(job.family)
      );
    }
    job.record.forwarded ??= this.#now();
    const refused = await this.#roomFor(job);
    if (refused) return this.#finish(job, "failed", refused.text, refused.code);
    if (signal.aborted) return this.#finish(job, "cancelled");
    let server;
    try {
      const starting = this.#now();
      server = await this.#process(job.family);
      job.measured.server_start_s = seconds(starting, this.#now());
      this.#used.add(server);
    } catch (failure) {
      return this.#finish(
        job,
        "failed",
        `The ${job.family} generator server did not start: ${message2(failure)}`
      );
    }
    let ended;
    void server.exited.then(async () => {
      ended = await this.#why(server);
    });
    this.#serving.set(server, job.model);
    this.#loaded.delete(server);
    const reading = this.#memory();
    await Promise.race([
      reading,
      new Promise((resolve) => setTimeout(resolve, BEFORE_MS).unref())
    ]);
    let id;
    try {
      const submitted = await readJson(await server.request("POST", "/jobs", job.body));
      const value = submitted.value;
      if (submitted.status !== 202 || typeof value?.id !== "string") {
        const reason = typeof value?.error === "string" ? value.error : `it answered ${submitted.status}`;
        return this.#finish(job, "failed", `The generator server refused the job: ${reason}`);
      }
      id = value.id;
    } catch (failure) {
      const stopped = await this.#stoppedSoon(server);
      return stopped ? this.#finish(job, "failed", stopped.text, stopped.code) : this.#finish(
        job,
        "failed",
        `The generator server did not take the job: ${message2(failure)}`
      );
    }
    job.state = "running";
    job.started = this.#now();
    const before = await reading;
    if (before.gpu !== void 0) {
      job.measured.gpu_before_mib = job.measured.gpu_peak_mib = before.gpu;
    }
    if (before.host !== void 0) {
      job.measured.host_memory_before_mib = job.measured.host_memory_peak_mib = before.host;
    }
    const held = this.#held.has(server) ? this.#held.get(server) : 0;
    this.#held.set(server, void 0);
    const deadline = job.started + job.timeout * 1e3 + LOAD_GRACE_MS;
    const forget = () => server.request("DELETE", `/jobs/${id}`).then(readJson).catch(() => void 0);
    let failures = 0;
    for (; ; ) {
      if (ended !== void 0) return this.#finish(job, "failed", ended.text, ended.code);
      if (signal.aborted) {
        await forget();
        return this.#finish(job, "cancelled");
      }
      if (this.#now() > deadline) {
        await forget();
        return this.#finish(
          job,
          "failed",
          `The job ran past its ${job.timeout} s and the load's grace.`
        );
      }
      let polled;
      try {
        const answer2 = await readJson(await server.request("GET", `/jobs/${id}`));
        if (answer2.status !== 200) throw new Error(`it answered ${answer2.status}`);
        polled = answer2.value;
        failures = 0;
      } catch (failure) {
        if (++failures >= POLL_FAILURES && ended === void 0) {
          const stopped = await this.#stoppedSoon(server);
          if (stopped) return this.#finish(job, "failed", stopped.text, stopped.code);
          await forget();
          return this.#finish(
            job,
            "failed",
            `The generator server did not answer: ${message2(failure)}`
          );
        }
      }
      const used = await this.#memory();
      if (used.gpu !== void 0) {
        job.measured.gpu_peak_mib = Math.max(job.measured.gpu_peak_mib ?? 0, used.gpu);
      }
      if (used.host !== void 0) {
        job.measured.host_memory_peak_mib = Math.max(
          job.measured.host_memory_peak_mib ?? 0,
          used.host
        );
      }
      if (polled) {
        if (FINAL.has(polled.state) && used.gpu !== void 0 && before.gpu !== void 0 && held !== void 0) {
          const idle = Math.max(0, used.gpu - before.gpu + held);
          job.measured.gpu_idle_mib = idle;
          this.#held.set(server, idle);
        }
        job.progress = polled.progress;
        if (typeof polled.load_seconds === "number") job.measured.load_s = polled.load_seconds;
        const allocated = mib(polled.gpu_allocated_peak_bytes);
        if (allocated !== void 0) job.measured.gpu_allocated_peak_mib = allocated;
        const reserved = mib(polled.gpu_reserved_peak_bytes);
        if (reserved !== void 0) job.measured.gpu_reserved_peak_mib = reserved;
        const state = polled.state;
        if (state === "succeeded") {
          this.#loaded.set(server, job.model);
          try {
            await this.#keep(job, server, id, polled.output);
          } catch (failure) {
            await forget();
            return this.#finish(job, "failed", `Its output could not be kept: ${message2(failure)}`);
          }
          await forget();
          return this.#finish(job, "succeeded");
        }
        if (state === "failed" || state === "cancelled") {
          await forget();
          const reason = typeof polled.error === "string" ? polled.error : void 0;
          if (state === "failed" && reason !== void 0 && cudaFailed(reason)) {
            job.measured.run_s = seconds(job.started, this.#now());
            const failure = await this.#gpuFailure(job.family);
            if (failure !== void 0) {
              this.#options.log(`Job ${job.id} of ${job.model} failed with: ${reason}`);
              const text = hostGpuText(job.model, reason, failure);
              return this.#finish(job, "failed", text, HOST_GPU);
            }
          }
          return this.#finish(job, state, reason);
        }
      }
      await this.#wait(this.#options.pollMs ?? 1e3, signal, server);
    }
  }
  /**
   * Why the GPU fails after a job's CUDA error, or undefined when it works, or cannot be asked
   * (decision 34 of the plan for generators). The family's server stops first: CUDA serves nothing
   * more to a process it failed, and its memory could starve the check.
   */
  async #gpuFailure(family) {
    const check = this.#gpuCheck;
    if (!check) return void 0;
    try {
      await Promise.race([
        this.#stopFamily(family),
        new Promise((resolve) => setTimeout(resolve, STOP_MS).unref())
      ]);
      return await check(family);
    } catch (failure) {
      this.#options.log(`The GPU could not be asked again: ${message2(failure)}`);
      return void 0;
    }
  }
  /** Why a server stopped, when it ends within a second, as after a failed request. */
  async #stoppedSoon(server) {
    const ended = await Promise.race([
      server.exited.then(() => true),
      new Promise((resolve) => setTimeout(() => resolve(false), 1e3).unref())
    ]);
    return ended ? this.#why(server) : void 0;
  }
  /** Waits between polls, waking at once when the job is cancelled or its server stops. */
  async #wait(ms, signal, server) {
    const wait = this.#options.wait ?? ((delay, abort) => new Promise((resolve) => {
      const timer = setTimeout(resolve, delay);
      abort?.addEventListener("abort", () => {
        clearTimeout(timer);
        resolve();
      });
    }));
    await Promise.race([wait(ms, signal), server.exited]);
  }
  /** Copies a succeeded job's output from its server, checking its size and SHA-256. */
  async #keep(job, server, id, output) {
    const bytes = Number(output?.bytes);
    if (!Number.isSafeInteger(bytes) || bytes > MAX_OUTPUT_BYTES) {
      throw new Error(`it has ${output?.bytes} bytes, more than ${MAX_OUTPUT_BYTES}`);
    }
    const answer2 = await server.request("GET", `/jobs/${id}/output`);
    if (answer2.statusCode !== 200) {
      answer2.resume();
      throw new Error(`the server answered ${answer2.statusCode}`);
    }
    await mkdir3(this.#options.outputs, { recursive: true, mode: 448 });
    const file = join5(this.#options.outputs, job.id);
    const hash = createHash3("sha256");
    let size = 0;
    const out = createWriteStream(file, { mode: 384 });
    const closed = new Promise((resolve, reject) => {
      out.once("close", resolve);
      out.once("error", reject);
    });
    try {
      for await (const chunk of answer2) {
        size += chunk.length;
        if (size > MAX_OUTPUT_BYTES) throw new Error(`it is larger than ${MAX_OUTPUT_BYTES} bytes`);
        hash.update(chunk);
        if (!out.write(chunk))
          await new Promise((resolve) => out.once("drain", () => resolve()));
      }
    } catch (failure) {
      answer2.destroy();
      out.end();
      await closed.catch(() => {
      });
      await rm4(file, { force: true });
      throw failure;
    }
    out.end();
    await closed;
    if (size !== bytes || hash.digest("hex") !== output.sha256) {
      await rm4(file, { force: true });
      throw new Error("its bytes are not the ones the server described");
    }
    job.file = file;
    job.output = output;
  }
  #finish(job, state, reason, code) {
    if (FINAL.has(job.state)) return;
    job.state = state;
    job.error = state === "failed" ? (reason ?? "The job failed.").slice(0, 500) : void 0;
    job.errorCode = state === "failed" ? code : void 0;
    job.finished = this.#now();
    job.record.end ??= job.finished;
    if (job.started !== void 0) job.measured.run_s ??= seconds(job.started, job.finished);
    if (job.started !== void 0 || job.measured.host_memory_action === "refused") {
      this.#measured.push({ model: job.model, task: job.task, ...job.measured });
      this.#measured.splice(0, Math.max(0, this.#measured.length - MEASURED_JOBS));
    }
    if (state === "failed") this.#options.log(`Job ${job.id} of ${job.model} failed: ${job.error}`);
    if (job.deleted) void this.#discard(job);
  }
  /** Deletes a job: no route finds it again; it is cancelled if it has not ended. */
  #delete(job) {
    job.deleted = true;
    this.#jobs.delete(job.id);
    const queued = this.#queue.indexOf(job);
    if (queued >= 0) {
      this.#queue.splice(queued, 1);
      this.#finish(job, "cancelled");
    } else if (!FINAL.has(job.state)) {
      job.cancel.abort();
    } else {
      void this.#discard(job);
    }
  }
  async #discard(job) {
    if (job.file) await rm4(job.file, { force: true });
    job.file = void 0;
  }
  /** Deletes the finished jobs past their hour, and those beyond each run's count. */
  #sweep() {
    const now = this.#now();
    const finished = [...this.#jobs.values()].filter((job) => FINAL.has(job.state));
    const byRun = /* @__PURE__ */ new Map();
    for (const job of finished) {
      if (now - (job.finished ?? now) >= KEEP_MS) this.#delete(job);
      else byRun.set(job.run, [...byRun.get(job.run) ?? [], job]);
    }
    for (const jobs of byRun.values()) {
      for (const job of jobs.slice(0, Math.max(0, jobs.length - RUN_KEPT))) this.#delete(job);
    }
  }
};
function describe(job) {
  const at = (time) => time === void 0 ? null : new Date(time).toISOString();
  return {
    id: job.id,
    model: job.model,
    task: job.task,
    state: job.state,
    created_at: at(job.created),
    started_at: at(job.started),
    finished_at: at(job.finished),
    progress: job.progress ?? null,
    error: job.error ?? null,
    // The host, not the job, when `host-memory` or `host-gpu` (decisions 23 and 34 of the plan for
    // generators).
    ...job.errorCode ? { error_code: job.errorCode } : {},
    // Its generator downloads first: once a run asks for its kind, or its first job comes.
    ...job.preparing ? { preparing: true } : {},
    output: job.state === "succeeded" ? job.output ?? null : null
  };
}
async function readBody2(request, max) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 2 * max) {
      request.destroy();
      return void 0;
    }
    if (size <= max) chunks.push(chunk);
  }
  return size > max ? void 0 : Buffer.concat(chunks).toString("utf8");
}
function send2(response, status, body) {
  response.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  response.end(JSON.stringify(body));
}
function error2(text, code) {
  return { error: { message: `Codeman gateway: ${text}`, ...code ? { code } : {} } };
}
function wayOf(outcome) {
  if (!outcome) return {};
  return { way: outcome.way, ...outcome.reason ? { reason: outcome.reason } : {} };
}
function mib(bytes) {
  return typeof bytes === "number" ? Math.ceil(bytes / 2 ** 20) : void 0;
}
function seconds(from, to) {
  return Math.round((to - from) / 100) / 10;
}
function message2(failure) {
  return failure instanceof Error ? failure.message : String(failure);
}

// src/gateway/vllm.ts
var VllmFitFailure = class extends Error {
};
var VllmStopped = class extends Error {
};
function vllmServeArguments(model, settings, maxModelLen, sleepMode = false, kvCacheBytes) {
  const { "max-model-len": _, ...rest } = settings;
  return [
    "serve",
    model,
    "--host",
    "127.0.0.1",
    "--port",
    "8000",
    "--served-model-name",
    model,
    "--enable-auto-tool-choice",
    ...vllmArguments(rest),
    "--max-model-len",
    String(maxModelLen),
    // Sleep mode, for a group's pod whose swaps put vLLM to sleep (`vllmSleeps`).
    ...sleepMode ? ["--enable-sleep-mode"] : [],
    // `CacheConfig.kv_cache_memory_bytes`, as `EngineArgs` writes a field: kebab-case.
    ...kvCacheBytes === void 0 ? [] : ["--kv-cache-memory-bytes", String(kvCacheBytes)]
  ];
}
function vllmKvCacheBytes(facts) {
  const { gpuTotalBytes, utilization, weightsBytes, peakBytes } = facts;
  if (gpuTotalBytes === void 0) return { refused: "the GPU's memory could not be read" };
  if (weightsBytes === void 0) return { refused: "the size of vLLM's weights is unknown" };
  const budget = Math.ceil(gpuTotalBytes * utilization);
  const bytes = budget - weightsBytes - peakBytes;
  if (bytes <= 0) {
    return {
      refused: `vLLM's budget of ${gib(budget)} GiB (the GPU's ${gib(gpuTotalBytes)} GiB \xD7 ${utilization}) less its weights' ${gib(weightsBytes)} GiB and the generators' peaks' ${gib(peakBytes)} GiB leaves its K/V cache nothing`
    };
  }
  return { reserve: Math.floor(bytes) };
}
var MIG_UUID = /^MIG-/;
function vllmServeEnvironment(base, roots, sleepMode = false) {
  const { RUNPOD_API_KEY: _, ...rest } = base;
  return {
    ...rest,
    // Sleep mode's `/sleep` and `/wake_up` are development endpoints. vLLM listens on the
    // loopback, and the gateway forwards only `/v1/` routes, so none of them leaves the pod.
    ...sleepMode ? { VLLM_SERVER_DEV_MODE: "1" } : {},
    VLLM_NO_USAGE_STATS: "1",
    DO_NOT_TRACK: "1",
    ...roots,
    ...MIG_UUID.test(base.CUDA_VISIBLE_DEVICES ?? "") ? { CUDA_VISIBLE_DEVICES: "0" } : {}
  };
}
function cacheCapacity(metrics) {
  const line = metrics.split("\n").find((one) => one.startsWith("vllm:cache_config_info{"));
  if (!line) return void 0;
  const labels = new Map(
    [...line.matchAll(/([A-Za-z_][A-Za-z0-9_]*)="((?:[^"\\]|\\.)*)"/g)].map((match) => [
      match[1],
      match[2]
    ])
  );
  const cacheTokens = Number(labels.get("kv_cache_size_tokens"));
  const concurrency = Number(labels.get("kv_cache_max_concurrency"));
  return Number.isFinite(cacheTokens) && cacheTokens > 0 && Number.isFinite(concurrency) ? { cacheTokens, concurrency } : void 0;
}
function servedContext(models, model) {
  const data = models?.data;
  if (!Array.isArray(data)) return void 0;
  const entries = data;
  const entry = entries.find((one) => one.id === model) ?? entries[0];
  const length = entry?.max_model_len;
  return typeof length === "number" && Number.isSafeInteger(length) && length > 0 ? length : void 0;
}
function autoFitModelContext(lines) {
  for (const line of [...lines].reverse()) {
    const match = /Auto-fit max_model_len: full model context length (\d+) fits/.exec(line) ?? /Auto-fit max_model_len: reduced from (\d+) to \d+/.exec(line);
    if (match) return Number(match[1]);
  }
  return void 0;
}
function vllmError(lines, exit) {
  const errors = lines.filter((line) => /\b[A-Za-z]*(Error|Exception):/.test(line)).map((line) => line.replace(/^.*?\b([A-Za-z]*(Error|Exception):)/, "$1").trim());
  const text = errors.findLast((error3) => !/root cause above|initialization failed/i.test(error3)) ?? errors.at(-1);
  return text ? text.length > 600 ? `${text.slice(0, 599)}\u2026` : text : exit;
}
async function checkDriverCuda(read, log) {
  const output = await read().catch((error3) => {
    log(
      `Could not read the driver's CUDA version (${error3 instanceof Error ? error3.message : error3}); starting vLLM anyway.`
    );
    return void 0;
  });
  if (output === void 0) return;
  const version = driverCudaVersion(output);
  if (!version) return;
  const refusal2 = cudaRefusal(version, VLLM_MIN_CUDA, "vLLM's image");
  if (refusal2) throw refusal2;
}
var MAX_RESTARTS = 2;
function nextContext(measures, n) {
  const last = measures.at(-1);
  const step = (tokens) => Math.floor(tokens / CONTEXT_STEP) * CONTEXT_STEP;
  let target = step(last.cacheTokens / n);
  const before = measures.at(-2);
  if (before && before.contextLength !== last.contextLength) {
    const slope = (1 / last.concurrency - 1 / before.concurrency) / (last.contextLength - before.contextLength);
    const base = 1 / last.concurrency - slope * last.contextLength;
    if (slope > 0) target = step((1 / n - base) / slope);
  }
  return Math.min(target, last.contextLength - CONTEXT_STEP);
}
function requests2(n) {
  return `${n} parallel request${n === 1 ? "" : "s"}`;
}
function holds(measure) {
  return `vLLM's K/V cache holds ${measure.concurrency.toFixed(2)} of them (${Math.round(measure.cacheTokens)} tokens)`;
}
function vllmExplicitMessage(model, n, measure) {
  return `\`${model}\` does not fit the GPU with ${requests2(n)} and a context of ${measure.contextLength} tokens: ${holds(measure)}. Lower \`max-model-len\` or \`max-num-seqs\` in the \`vllm\` settings, set \`kv-cache-dtype: fp8\` or \`language-model-only: true\`, or use a GPU with more memory.`;
}
function vllmFloorMessage(model, n, floor, measure) {
  return `\`${model}\` does not fit the GPU with ${requests2(n)} and a context of ${floor} tokens, the least Codeman gives an agent: with a context of ${measure.contextLength} tokens, ${holds(measure)}. Give the profile fewer tasks (\`tasks\` or \`max-tasks\`) or set a smaller \`max-num-seqs\`, set \`kv-cache-dtype: fp8\` or \`language-model-only: true\` in the \`vllm\` settings, or use a GPU with more memory.`;
}
function vllmUnfitMessage(model, n, loads, measure) {
  return `vLLM found no context of \`${model}\` for ${requests2(n)} in ${loads} starts: with a context of ${measure.contextLength} tokens, ${holds(measure)}. Set \`max-model-len\` in the \`vllm\` settings, give the profile fewer tasks, or use a GPU with more memory.`;
}
function vllmStartMessage(model, context, reason, explicit) {
  const with_ = context === "auto" ? "" : ` with a context of ${context} tokens`;
  const fix = explicit ? " Lower `max-model-len` in the `vllm` settings, set `kv-cache-dtype: fp8` or `language-model-only: true`, or use a GPU with more memory." : "";
  return `vLLM did not start \`${model}\`${with_}: ${reason}${fix}`;
}
function vllmProbeMessage(model, parser, detail) {
  return `vLLM did not return a tool call with the parser \`${parser}\`: it may not match \`${model}\` (${detail}). Set the \`tool-call-parser\` that the model's card or vLLM's recipe gives in the \`vllm\` settings.`;
}
async function prepareVllm(server, model, log, options) {
  const fetchFn = server.fetch ?? fetch;
  const now = server.now ?? Date.now;
  const n = options.maxNumSeqs;
  let loads = 0;
  const get = async (path) => {
    const response = await fetchFn(`${server.url}${path}`);
    if (!response.ok) throw new Error(`vLLM ${path} answered ${response.status}.`);
    return response;
  };
  const launch = async (context) => {
    loads++;
    const started = now();
    log(
      context === "auto" ? `Starting vLLM for ${model}, with the largest context that fits the GPU for one request.` : `Starting vLLM for ${model}, with a context of ${context} tokens.`
    );
    await server.start(context);
    await untilVllmServes(server);
    const contextLength = servedContext(await (await get("/v1/models")).json(), model);
    const capacity = cacheCapacity(await (await get("/metrics")).text());
    if (contextLength === void 0 || capacity === void 0) {
      throw new Error("vLLM did not report its context and its cache's capacity.");
    }
    const measure2 = { contextLength, ...capacity };
    log(
      `vLLM serves ${model} after ${((now() - started) / 1e3).toFixed(0)} s, with a context of ${contextLength} tokens: its K/V cache holds ${capacity.concurrency.toFixed(2)} requests of it (${Math.round(capacity.cacheTokens)} tokens).`
    );
    return measure2;
  };
  const failed = (error3, context, explicit) => {
    if (error3 instanceof VllmStopped) {
      throw new VllmFitFailure(vllmStartMessage(model, context, error3.message, explicit));
    }
    throw error3;
  };
  let measure;
  let source;
  let modelContext;
  if (options.configured) {
    const context = options.configured;
    measure = await launch(context).catch((error3) => failed(error3, context, true));
    if (measure.concurrency < n) throw new VllmFitFailure(vllmExplicitMessage(model, n, measure));
    source = "settings";
  } else {
    const measures = [];
    if (options.hint) {
      const hint = options.hint;
      log(`Trying the context that fitted these settings before: ${hint} tokens.`);
      try {
        measures.push(await launch(hint));
      } catch (error3) {
        if (!(error3 instanceof VllmStopped)) throw error3;
        log(`vLLM did not start with the cached context (${error3.message}); fitting again.`);
      }
    }
    if (measures.length === 0) {
      measures.push(await launch("auto").catch((error3) => failed(error3, "auto", false)));
      modelContext = autoFitModelContext(server.output());
    }
    measure = measures.at(-1);
    source = options.hint && measures.length === 1 && loads === 1 ? "cache" : "search";
    const floor = floorContext(modelContext);
    for (let restarts = 0; measure.concurrency < n; restarts++) {
      const target = nextContext(measures, n);
      if (target < floor) throw new VllmFitFailure(vllmFloorMessage(model, n, floor, measure));
      if (restarts === MAX_RESTARTS) {
        throw new VllmFitFailure(vllmUnfitMessage(model, n, loads, measure));
      }
      log(
        `vLLM's cache holds ${measure.concurrency.toFixed(2)} requests of ${measure.contextLength} tokens, fewer than ${n}: restarting it with ${target}.`
      );
      measure = await launch(target).catch((error3) => failed(error3, target, false));
      measures.push(measure);
      source = "search";
    }
    if (measure.contextLength < floor) {
      throw new VllmFitFailure(vllmFloorMessage(model, n, floor, measure));
    }
  }
  await probe(server, model, options.toolCallParser, log, measure.contextLength);
  return {
    engine: "vllm",
    contextLength: measure.contextLength,
    modelContextLength: modelContext,
    requestedParallel: n,
    parallel: n,
    concurrency: measure.concurrency,
    cacheTokens: measure.cacheTokens,
    source,
    loads,
    toolCallParser: options.toolCallParser
  };
}
async function untilVllmServes(server) {
  const fetchFn = server.fetch ?? fetch;
  const wait = server.wait ?? ((ms) => new Promise((done) => setTimeout(done, ms)));
  for (; ; ) {
    const reason = server.stopped();
    if (reason !== void 0) throw new VllmStopped(reason);
    const healthy = await fetchFn(`${server.url}/health`).then((response) => response.ok).catch(() => false);
    if (healthy) return;
    await wait(2e3);
  }
}
var PROBE_TRIES = 2;
var PROBE_TRY_MS = 10 * 6e4;
var postPatiently = async (url, init) => {
  const answer2 = await forward(url, init);
  const chunks = [];
  for await (const chunk of answer2) chunks.push(chunk);
  return new Response(Buffer.concat(chunks), { status: answer2.statusCode ?? 502 });
};
var PROBE_MAX_TOKENS = 4096;
function probeMaxTokens(contextLength) {
  return Math.max(1, Math.min(PROBE_MAX_TOKENS, Math.floor(contextLength / 2)));
}
async function probe(server, model, parser, log, contextLength) {
  const post = server.fetch ?? postPatiently;
  let detail = "no answer";
  for (let attempt = 1; attempt <= PROBE_TRIES; attempt++) {
    try {
      const response = await post(`${server.url}/v1/chat/completions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model,
          messages: [{ role: "user", content: "Call the ping tool now, with no arguments." }],
          tools: [
            {
              type: "function",
              function: {
                name: "ping",
                description: "Checks that tools work. Takes no arguments.",
                parameters: { type: "object", properties: {} }
              }
            }
          ],
          tool_choice: "auto",
          max_tokens: probeMaxTokens(contextLength),
          temperature: 0
        }),
        signal: AbortSignal.timeout(PROBE_TRY_MS)
      });
      const text = await response.text();
      const body = (() => {
        try {
          return JSON.parse(text);
        } catch {
          return {};
        }
      })();
      const calls = body.choices?.[0]?.message?.tool_calls ?? [];
      if (response.ok && calls.some((call) => call.function?.name === "ping")) {
        log(`vLLM returned a tool call with the parser ${parser}.`);
        return;
      }
      detail = response.ok ? "it answered without a parsed tool call" : `it answered ${response.status}${text.trim() ? `: ${text.trim().slice(0, 300)}` : ""}`;
    } catch (error3) {
      detail = error3 instanceof Error ? error3.message : String(error3);
    }
    log(`The probe of tool calls failed (try ${attempt} of ${PROBE_TRIES}): ${detail}.`);
  }
  throw new VllmFitFailure(vllmProbeMessage(model, parser, detail));
}
async function vllmControl(server, path) {
  const response = await (server.fetch ?? fetch)(`${server.url}${path}`, {
    method: "POST",
    signal: AbortSignal.timeout(10 * 6e4)
  });
  await response.body?.cancel();
  if (!response.ok) throw new Error(`vLLM answered ${response.status} to ${path}`);
}
function gib(bytes) {
  return (bytes / 2 ** 30).toFixed(1);
}
function vllmPrimary(options) {
  const { server, log } = options;
  let state = "serving";
  let admitted = 0;
  const sleepRefusal = async (next) => {
    const weights = options.weightsBytes;
    if (weights === void 0) return "the size of vLLM's weights is unknown";
    const room = await options.room().catch(() => void 0);
    if (!room) return "the host's free memory could not be read";
    const files = next?.bytes ?? 0;
    const need = (state === "asleep" ? 0 : weights) + files + HOST_MEMORY_MARGIN_BYTES;
    const parts = [
      ...state === "asleep" ? [] : [`vLLM's weights (${gib(weights)} GiB)`],
      `${next ? `${next.model}'s files` : "the generator's files"} (${gib(files)} GiB)`,
      `a margin of ${gib(HOST_MEMORY_MARGIN_BYTES)} GiB`
    ];
    const sum = `${parts.join(", ")} take ${gib(need)} GiB, and ${roomText(room)}`;
    if (need > room.bytes) return sum;
    log(`vLLM may sleep: ${sum}.`);
    return void 0;
  };
  const stopFor = async (reason) => {
    log(`Stopping vLLM for the generators instead of putting it to sleep: ${reason}.`);
    state = "stopped";
    await options.stop();
    return { way: "restart", reason };
  };
  const restartFor = async (reason) => {
    log(`Starting vLLM again instead of waking it up: ${reason}.`);
    state = "stopped";
    await options.stop();
    await server.start(options.contextLength);
    await untilVllmServes(server);
    state = "serving";
    return { way: "restart", reason };
  };
  return {
    // Called again before a job of a larger generator while vLLM is out: it then checks again.
    unload: async (next) => {
      if (state === "stopped") return void 0;
      if (!options.sleepMode) {
        state = "stopped";
        await options.stop();
        return { way: "restart" };
      }
      if (state === "asleep" && (next?.bytes ?? 0) <= admitted) return void 0;
      const refusal2 = await sleepRefusal(next);
      if (refusal2) return stopFor(refusal2);
      admitted = next?.bytes ?? 0;
      if (state === "asleep") return void 0;
      try {
        await vllmControl(server, "/sleep?level=1");
      } catch (error3) {
        return stopFor(`its sleep failed: ${error3 instanceof Error ? error3.message : error3}`);
      }
      state = "asleep";
      return { way: "sleep" };
    },
    stop: async (reason) => state === "asleep" ? stopFor(reason) : void 0,
    load: async () => {
      if (state === "serving") return void 0;
      if (state === "stopped") {
        await server.start(options.contextLength);
        await untilVllmServes(server);
        state = "serving";
        return void 0;
      }
      const exited = server.stopped();
      if (exited !== void 0) return restartFor(`it exited while asleep: ${exited}`);
      try {
        await vllmControl(server, "/wake_up");
        await untilVllmServes(server);
      } catch (error3) {
        return restartFor(`its wake-up failed: ${error3 instanceof Error ? error3.message : error3}`);
      }
      state = "serving";
      return { way: "sleep" };
    }
  };
}

// src/gateway/main.ts
var ENGINES = {
  ollama: { engine: ollama, url: OLLAMA_URL, command: "ollama" },
  vllm: { engine: vllm, url: VLLM_URL, command: "vllm" }
};
var KEPT_LINES2 = 400;
async function main() {
  const podLog = new PodLog(podSecrets(process.env));
  captureOutput(podLog, process.stdout, "stdout");
  captureOutput(podLog, process.stderr, "stderr");
  const settings = podSettings(process.env, Date.now());
  const log = (message3) => console.log(`[codeman] ${message3}`);
  let engineProcess;
  let supervisor;
  const providerTerminate = providerTermination(process.env);
  const terminate = async (reason) => {
    log(`Terminating the pod: ${reason}.`);
    await providerTerminate?.().catch((error3) => {
      log(`Could not terminate the pod: ${error3 instanceof Error ? error3.message : error3}`);
    });
    await supervisor?.stop();
    await stop(engineProcess);
    process.exit(0);
  };
  if (Date.now() >= settings.policy.startBy) await terminate("it started after its start limit");
  const generatorsOnly = settings.engine === NO_ENGINE;
  if (!settings.ollama.ok) {
    await terminate(`its Ollama settings cannot be applied: ${settings.ollama.error}`);
  }
  if (!settings.vllm.ok) {
    await terminate(`its vLLM settings cannot be applied: ${settings.vllm.error}`);
  }
  let generators;
  try {
    generators = generatorsVariable(process.env);
  } catch (error3) {
    await terminate(
      `its generators cannot be read: ${error3 instanceof Error ? error3.message : error3}`
    );
  }
  const refusal2 = engineRefusal(settings.engine, Object.keys(ENGINES), generators !== void 0);
  if (refusal2) await terminate(refusal2);
  const served = generatorsOnly ? ENGINES.ollama : ENGINES[settings.engine];
  const { engine, url, command } = served;
  const gateway = new Gateway({
    upstream: `${url}/v1`,
    engine,
    adminSha256: settings.adminSha256,
    // The bundle's own file: the bootstrap runs it as `node <file>`, which is this module's URL.
    build: gatewayBuild(fileURLToPath2(import.meta.url)),
    log,
    podLog
  });
  await listenEverywhere((host) => gateway.listen(host, GATEWAY_PORT));
  log(`Gateway listening on port ${GATEWAY_PORT}.`);
  const smi = readOnce(nvidiaSmiOutput);
  const libcuda = generators ? settled() : void 0;
  void smi().then(
    async (output) => log(driverLine(driverVersions(output), await libcuda?.value)),
    () => void 0
  );
  let prepared;
  if (generators && libcuda) {
    ({ supervisor, prepared } = startGenerators(generators, gateway, log, {
      smi,
      libcuda,
      enginePid: () => engineProcess?.pid
    }));
    const measuring = supervisor;
    void gpuMemoryTotal().then((mib2) => {
      if (mib2 !== void 0) measuring.gpuTotalMib = mib2;
    });
  }
  setInterval(() => {
    gateway.expireRuns(settings.policy.runIdleMs, settings.policy.aliveIdleMs);
    const reason = expiry(gateway, settings.policy, Date.now());
    if (reason) void terminate(reason);
  }, 15e3).unref();
  if (generatorsOnly) {
    await serveGeneratorsOnly(prepared, gateway, supervisor, { log, terminate });
    return;
  }
  try {
    if (!await findCommand(command, process.env)) {
      throw new Error(
        `the pod's image has no \`${command}\` command on its PATH, so it cannot serve with ${settings.engine}`
      );
    }
    const roots = await writeRoots(rootsDirectory(process.env));
    const replaced = replacedRoots(process.env, roots);
    if (replaced.length > 0) log(`The engine's roots replace the image's ${replaced.join(", ")}.`);
    log(`The engine trusts Node.js's ${rootCertificates2.length} roots, in ${roots.SSL_CERT_FILE}.`);
    const peakBytes = generators !== void 0 && !servicesSwap(process.env) ? generatorsPeakBytes(process.env) ?? 0 : void 0;
    const running = (child) => {
      engineProcess = child;
    };
    const { fit, primary, swaps } = settings.engine === "vllm" ? await serveVllm(
      settings,
      gateway,
      log,
      roots,
      running,
      generators !== void 0,
      peakBytes,
      smi
    ) : await serveOllama(settings, gateway, log, roots, running, peakBytes, smi);
    gateway.fit = fit;
    gateway.contextLength = fit.contextLength;
    gateway.parallel = fit.parallel;
    gateway.ready = true;
    gateway.lastActivity = Date.now();
    if (supervisor) {
      supervisor.swaps = swaps;
      supervisor.primary = primary;
    }
    log("Ready.");
  } catch (error3) {
    const message3 = error3 instanceof Error ? error3.message : String(error3);
    const reason = `the model could not be served: ${message3}`;
    gateway.failure = message3;
    gateway.failureCode = hostFaultCode(error3);
    log(`Not serving ${settings.model}: ${message3}`);
    await new Promise((resolve) => setTimeout(resolve, FAILURE_GRACE_MS));
    await terminate(reason);
  }
}
function settled() {
  let set = () => {
  };
  const value = new Promise((resolve) => {
    set = resolve;
  });
  return { value, set };
}
function startGenerators(variable, gateway, log, host) {
  const { smi, libcuda } = host;
  const base = process.env[HOME_VARIABLE] || "/tmp/codeman";
  const home = join6(base, "generators");
  const supervisor = new Supervisor({
    swaps: servicesSwap(process.env),
    gpuMemory,
    hostMemoryUsed: () => hostMemoryUsed(),
    // The cgroup's OOM kills tell a server the host's memory killed (decision 23).
    hostMemory: {
      kills: () => oomKills(),
      limit: () => memoryLimit(),
      // Whether a job's generator fits what is left, before it loads (decision 39).
      room: () => memoryRoom(),
      askedGb: hostMemoryAskGb(process.env)
    },
    outputs: join6(base, "outputs"),
    queue: gateway.primaryQueue,
    log
  });
  gateway.generators = supervisor;
  let reading;
  const probe2 = async (python) => {
    reading = await probeLibcuda(python, { home });
    return reading;
  };
  const fetchFn = E2E?.fetch ?? fetch;
  const expandable = /* @__PURE__ */ new Map();
  let contextLogged = false;
  const context = async () => {
    if (contextLogged) return [];
    contextLogged = true;
    return gpuCheckContext({ enginePid: host.enginePid(), smi });
  };
  const start = async () => {
    const python3 = await findCommand("python3", process.env);
    const variant = await generatorVariant(
      smi,
      python3 ? async () => {
        const read = await probe2(python3);
        libcuda.set(read);
        return read;
      } : void 0
    );
    libcuda.set(reading);
    log(
      `Generators: ${variant} builds of ${variable.models.join(", ")}, each prepared once a run asks for its kind.`
    );
    const catalog = await readGeneratorsCatalog({
      variable,
      home,
      variant,
      fetch: fetchFn,
      log,
      step: (text) => {
        supervisor.step = text ?? "starting";
      }
    });
    return new GeneratorsPreparation(catalog, {
      home,
      fetch: fetchFn,
      log,
      // Without the image's `python3`, the generators' own reads the driver, and refuses an old
      // one before the wheels and the models download.
      installedPython: variant === "cu130" && !python3 ? async (python) => {
        const output = await smi();
        const read = await probe2(python);
        log(`Generators: ${driverLine(driverVersions(output), read)}`);
        const refusal2 = generatorsCudaRefusal(output, read);
        if (refusal2) throw refusal2;
      } : void 0,
      // Before the family's server starts, beside the primary, which holds the GPU: a family whose
      // check fails serves no jobs, and the others and the primary go on (decision 28).
      checkFamily: variant === "cu130" ? async (family, prepared) => {
        const said = await smi().then(
          (output) => driverText(driverVersions(output)),
          () => "unread"
        );
        const failures = await checkGeneratorsGpu(
          { ...prepared, served: prepared.served.filter((one) => one.family === family) },
          {
            home,
            driver: `${said}; ${libcudaText(reading)}`,
            log,
            context,
            expandable
          }
        ).catch((error3) => {
          log(
            `Generators: the GPU check could not run: ${error3 instanceof Error ? error3.message : error3}`
          );
          return /* @__PURE__ */ new Map();
        });
        return failures.get(family);
      } : void 0,
      failed: (failure) => {
        if (failure.family) supervisor.retire(failure.family, failure.reason);
        else if (failure.model) supervisor.failModel(failure.model, failure.reason);
        else supervisor.fail(failure.reason, failure.code);
      }
    });
  };
  const done = start().then(
    (preparation) => {
      const places = {
        home,
        sockets: join6(base, "sockets"),
        outputs: join6(base, "server-outputs")
      };
      supervisor.ready(
        preparation.prepared.served,
        async (family) => {
          await mkdir4(places.sockets, { recursive: true, mode: 448 });
          await mkdir4(places.outputs, { recursive: true, mode: 448 });
          const prepared = preparation.prepared;
          const cap = familyGpuCap(prepared.served, family, {
            swaps: supervisor.swaps,
            keptBytes: generatorsPeakBytes(process.env)
          });
          if (cap !== void 0) {
            log(
              `The ${family} generators may reserve ${(cap / 2 ** 30).toFixed(2)} GiB of the GPU, beside the model.`
            );
          }
          return startFamily(
            family,
            familyCommand(
              prepared,
              family,
              places,
              E2E?.fakeGenerators,
              cap,
              expandable.get(family) ?? false
            ),
            { log }
          );
        },
        preparation.prepared.variant === "cu130" ? (family) => recheckGeneratorsGpu(preparation.prepared, family, { home, log, expandable }) : void 0,
        preparation
      );
    },
    (error3) => {
      libcuda.set(void 0);
      supervisor.fail(
        error3 instanceof Error ? error3.message : String(error3),
        error3 instanceof HostCudaTooOld ? error3.code : void 0
      );
      throw error3;
    }
  );
  done.catch(() => void 0);
  return { supervisor, prepared: done };
}
async function serveOllama(settings, gateway, log, roots, running, peakBytes, smi) {
  const variables = settings.ollama.ok ? settings.ollama.value : {};
  const names = Object.entries(variables).map(([name, value]) => `${name}=${value}`);
  if (names.length > 0) log(`Ollama settings: ${names.join(", ")}.`);
  gateway.ollama = variables;
  let child;
  const beside = peakBytes === void 0 ? void 0 : peakBytes > 0 ? { reserve: ollamaBeside(variables, peakBytes) } : { refused: "the pod got no generators' peaks" };
  const { served, swaps } = await startBeside({
    beside,
    start: async (reserved) => {
      const applied = reserved ?? variables;
      if (reserved) {
        log(
          `Ollama keeps ${reserved.OLLAMA_GPU_OVERHEAD} bytes of the GPU free (OLLAMA_GPU_OVERHEAD), its settings' and the generators' peaks.`
        );
      }
      await stop(child);
      child = serveOllamaProcess(applied, void 0, roots);
      running(child);
      return prepareOllama(
        {
          url: OLLAMA_URL,
          restart: async (contextLength) => {
            await stop(child);
            child = serveOllamaProcess(applied, contextLength, roots);
            running(child);
          }
        },
        settings.model,
        log,
        // `nvidia-smi` says why, should Ollama put none of the model on the GPU (decision 24).
        { ...fitOptions(applied, settings), gpu: () => hostGpu(smi, gpuMemoryTotal) }
      );
    },
    fitFailure: (error3) => error3 instanceof FitFailure,
    log
  });
  return { fit: served, primary: ollamaPrimary({ url: OLLAMA_URL }, settings.model, log), swaps };
}
async function serveVllm(settings, gateway, log, roots, running, group, peakBytes, smi) {
  const values = settings.vllm.ok ? settings.vllm.value : {};
  const names = Object.entries(values).map(([key, value]) => `${key}=${value}`);
  log(`vLLM settings: ${names.join(", ")}.`);
  gateway.vllm = values;
  const toolCallParser = values["tool-call-parser"];
  if (!toolCallParser) throw new Error("CODEMAN_VLLM has no `tool-call-parser`.");
  await checkDriverCuda(smi, log);
  let child;
  let lines = [];
  let stopped;
  const configured = Number(values["max-model-len"] ?? "") || void 0;
  const vllmServer = (sleepMode2, kvCacheBytes) => ({
    url: VLLM_URL,
    start: async (maxModelLen) => {
      await stop(child);
      lines = [];
      stopped = void 0;
      const started = spawn3(
        "vllm",
        vllmServeArguments(settings.model, values, maxModelLen, sleepMode2, kvCacheBytes),
        {
          env: vllmServeEnvironment(process.env, roots, sleepMode2),
          stdio: ["ignore", "pipe", "pipe"],
          // Its own process group, so stopping it stops the engine's processes too.
          detached: true
        }
      );
      const keep = (stream, out) => {
        let rest = "";
        stream.on("data", (chunk) => {
          out.write(chunk);
          const text = rest + chunk.toString("utf8");
          const parts = text.split("\n");
          rest = parts.pop() ?? "";
          lines.push(...parts);
          if (lines.length > KEPT_LINES2) lines = lines.slice(-KEPT_LINES2);
        });
      };
      keep(started.stdout, process.stdout);
      keep(started.stderr, process.stderr);
      started.once("exit", (code, signal) => {
        setTimeout(() => {
          if (child !== started) return;
          stopped = vllmError(lines, `it exited with ${signal ?? `code ${code}`}`);
        }, 1e3);
      });
      started.once("error", (error3) => {
        if (child === started) stopped = `it could not start: ${error3.message}`;
      });
      child = started;
      running(started);
    },
    stopped: () => stopped,
    output: () => lines
  });
  const weights = Number(process.env[VLLM_WEIGHTS_VARIABLE] ?? "");
  const weightsBytes = Number.isSafeInteger(weights) && weights > 0 ? weights : void 0;
  const beside = peakBytes === void 0 ? void 0 : peakBytes > 0 ? vllmKvCacheBytes({
    gpuTotalBytes: await gpuMemoryTotal().then(
      (mib2) => mib2 === void 0 ? void 0 : mib2 * 2 ** 20
    ),
    utilization: Number(values["gpu-memory-utilization"] ?? "") || VLLM_GPU_MEMORY_UTILIZATION,
    weightsBytes,
    peakBytes
  }) : { refused: "the pod got no generators' peaks" };
  let server;
  let sleepMode = false;
  const { served: fit, swaps } = await startBeside({
    beside,
    start: (kvCacheBytes) => {
      sleepMode = group && kvCacheBytes === void 0 && vllmSleeps(process.env);
      if (kvCacheBytes !== void 0) {
        log(
          `vLLM's K/V cache gets ${(kvCacheBytes / 2 ** 30).toFixed(2)} GiB, so that the generators' peaks, ${((peakBytes ?? 0) / 2 ** 30).toFixed(2)} GiB, stay free beside it.`
        );
      }
      server = vllmServer(sleepMode, kvCacheBytes);
      return prepareVllm(server, settings.model, log, {
        configured,
        maxNumSeqs: Number(values["max-num-seqs"] ?? "") || 1,
        hint: configured ? void 0 : settings.contextHint,
        toolCallParser
      });
    },
    // A cache below the floor, or a start vLLM refused: the whole budget may serve.
    fitFailure: (error3) => error3 instanceof VllmFitFailure,
    log
  });
  if (sleepMode) log("vLLM swaps out by sleeping at level 1, when the host's memory holds it.");
  const primary = vllmPrimary({
    server,
    contextLength: fit.contextLength,
    sleepMode,
    weightsBytes,
    stop: () => stop(child),
    room: () => memoryRoom(),
    log
  });
  return { fit, primary, swaps };
}
function serveOllamaProcess(variables, contextLength, roots) {
  const child = spawn3("ollama", ["serve"], {
    // Passed on to the gateway's own output, which the pod's log keeps (log.ts).
    stdio: ["ignore", "pipe", "pipe"],
    env: ollamaServeEnvironment(process.env, variables, contextLength, roots)
  });
  child.stdout?.on("data", (chunk) => process.stdout.write(chunk));
  child.stderr?.on("data", (chunk) => process.stderr.write(chunk));
  child.once("error", (error3) => console.log(`[codeman] Ollama could not start: ${error3.message}`));
  return child;
}
async function stop(child) {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
  const group = (signal) => {
    try {
      process.kill(-child.pid, signal);
    } catch {
      child.kill(signal);
    }
  };
  const exited = new Promise((resolve) => child.once("exit", () => resolve()));
  group("SIGTERM");
  const killed2 = setTimeout(() => group("SIGKILL"), 3e4);
  await exited;
  clearTimeout(killed2);
  try {
    process.kill(-child.pid, "SIGKILL");
    await new Promise((resolve) => setTimeout(resolve, 2e3));
  } catch {
  }
}
await main();
