"""The `diffusers` family: FLUX.2 klein (image and edit), Wan2.2 TI2V (video from text or an
image), ACE-Step 1.5 (music) and, in the same environment, VoxCPM2 (speech; decision 18, revised).

Each adapter loads its pipeline from the model's local directory only, with safetensors, and
imports torch, diffusers and voxcpm when it loads, so the server starts without them.
"""

import gc
import io
import random

from . import encode, tasks
from .jobs import Output


def decode_image(data, mode="RGB"):
    """An input image, refused above `tasks.MAX_IMAGE_PIXELS` before it is decoded."""
    from PIL import Image

    Image.MAX_IMAGE_PIXELS = tasks.MAX_IMAGE_PIXELS
    try:
        image = Image.open(io.BytesIO(data))
        image.load()
    except (Image.DecompressionBombError, OSError, ValueError) as error:
        raise ValueError(f"the input image cannot be read: {error}") from None
    return image if mode is None else image.convert(mode)


def seed_of(params):
    return params["seed"] if params["seed"] is not None else random.randrange(2**32)


def free(device):
    gc.collect()
    if device == "cuda":
        import torch

        torch.cuda.empty_cache()


class Pipeline:
    """A diffusers pipeline: bfloat16 with CPU offload on a GPU, float32 on a CPU."""

    kind = None

    def __init__(self, model, runtime):
        self.model = model
        self.runtime = runtime
        self.directory = runtime.model_directory(model)
        self.pipe = None

    @property
    def loaded(self):
        return self.pipe is not None

    def unload(self):
        self.pipe = None
        free(self.runtime.device)

    def options(self):
        import torch

        return {
            "dtype": torch.bfloat16 if self.runtime.device == "cuda" else torch.float32,
            "local_files_only": True,
            "use_safetensors": True,
        }

    def place(self, pipe):
        pipe.set_progress_bar_config(disable=True)
        if self.runtime.device == "cuda":
            pipe.enable_model_cpu_offload()
        else:
            pipe.to("cpu")
        return pipe

    @staticmethod
    def generator(seed):
        import torch

        return torch.Generator(device="cpu").manual_seed(seed)

    @staticmethod
    def callback(job, steps):
        def on_step_end(pipe, step, timestep, tensors):
            job.progress(step + 1, steps)
            return tensors

        return on_step_end


class FluxKlein(Pipeline):
    """`image` from a prompt, and `edit` from a prompt and an image (Flux2KleinPipeline)."""

    kind = "image"
    SIZE = 1024

    def load(self):
        from diffusers import Flux2KleinPipeline

        self.pipe = self.place(Flux2KleinPipeline.from_pretrained(self.directory, **self.options()))

    def run(self, job):
        params = job.params
        source = decode_image(job.inputs["image"]) if job.task == "edit" else None
        if source is not None and not (params["width"] and params["height"]):
            width, height = tasks.fit(source.width, source.height, self.SIZE, 16)
        else:
            width, height = params["width"] or self.SIZE, params["height"] or self.SIZE
        seed = seed_of(params)
        result = self.pipe(
            image=[source] if source is not None else None,
            prompt=params["prompt"],
            width=width,
            height=height,
            num_inference_steps=params["steps"],
            guidance_scale=1.0,
            generator=self.generator(seed),
            callback_on_step_end=self.callback(job, params["steps"]),
        )
        image = result.images[0]
        path = job.output_path(".webp")
        image.save(path, "WEBP", quality=90, method=4)
        return Output(path, "image/webp", {"width": image.width, "height": image.height, "seed": seed})


class Wan(Pipeline):
    """`video` from a prompt, or from a prompt and its first frame: WanPipeline, and
    WanImageToVideoPipeline on the same components with `expand_timesteps`, as Wan2.2 TI2V-5B
    animates an image."""

    kind = "video"
    LONG, SHORT = 1280, 704

    def load(self):
        import torch
        from diffusers import AutoencoderKLWan, WanImageToVideoPipeline, WanPipeline

        options = self.options()
        # The card keeps the VAE in float32.
        vae = AutoencoderKLWan.from_pretrained(
            self.directory, subfolder="vae", **{**options, "dtype": torch.float32}
        )
        text = WanPipeline.from_pretrained(self.directory, vae=vae, **options)
        text.set_progress_bar_config(disable=True)
        image = self.image_pipeline(WanImageToVideoPipeline, text)
        image.set_progress_bar_config(disable=True)
        self.pipes = {"text": text, "image": image}
        self.placed = None
        self.pipe = text

    @staticmethod
    def image_pipeline(cls, text):
        """The image-to-video pipeline on the text pipeline's own components, as they are.

        Not `from_pipe`: in diffusers 0.43.0 it ends with `to(dtype=...)`, float32 when no dtype
        is given, which casts the shared transformer and text encoder in place, keep-in-fp32
        modules included. Wan2.2 TI2V-5B has no image encoder and one transformer."""
        return cls(
            **text.components,
            image_encoder=None,
            image_processor=None,
            boundary_ratio=text.config.get("boundary_ratio"),
            expand_timesteps=True,
        )

    def unload(self):
        self.pipes = None
        self.placed = None
        super().unload()

    def use(self, which):
        pipe = self.pipes[which]
        # Offload hooks follow one pipeline's order; place the one that runs.
        if self.placed != which:
            self.place(pipe)
            self.placed = which
        return pipe

    def run(self, job):
        import numpy as np

        params = job.params
        source = decode_image(job.inputs["image"]) if "image" in job.inputs else None
        if params["width"] and params["height"]:
            width, height = params["width"], params["height"]
        elif source is not None and source.height > source.width:
            width, height = self.SHORT, self.LONG
        else:
            width, height = self.LONG, self.SHORT
        seed = seed_of(params)
        arguments = {
            "prompt": params["prompt"],
            "width": width,
            "height": height,
            "num_frames": params["frames"],
            "num_inference_steps": params["steps"],
            "guidance_scale": 5.0,
            "generator": self.generator(seed),
            "output_type": "np",
            "callback_on_step_end": self.callback(job, params["steps"]),
        }
        if source is not None:
            pipe = self.use("image")
            arguments["image"] = source
        else:
            pipe = self.use("text")
        frames = pipe(**arguments).frames[0]
        frames = (np.clip(frames, 0.0, 1.0) * 255.0).round().astype(np.uint8)
        count, height, width = frames.shape[:3]
        path = job.output_path(".mp4")
        command = encode.video_command(self.runtime.ffmpeg(), width, height, params["fps"], path)
        encode.pipe(command, encode.frames_in_chunks(frames.tobytes(), width * height * 3), job.check)
        return Output(
            path,
            "video/mp4",
            {
                "width": width,
                "height": height,
                "frames": count,
                "fps": params["fps"],
                "seconds": round(count / params["fps"], 3),
                "seed": seed,
            },
        )


class AceStep(Pipeline):
    """`music` from a prompt and optional lyrics (AceStepPipeline, the turbo checkpoint)."""

    kind = "music"

    def load(self):
        from diffusers import AceStepPipeline

        self.pipe = self.place(AceStepPipeline.from_pretrained(self.directory, **self.options()))

    def run(self, job):
        params = job.params
        seed = seed_of(params)
        audio = self.pipe(
            prompt=params["prompt"],
            lyrics=params["lyrics"],
            audio_duration=float(params["seconds"]),
            num_inference_steps=params["steps"],
            guidance_scale=1.0,
            bpm=params["bpm"],
            generator=self.generator(seed),
            callback_on_step_end=self.callback(job, params["steps"]),
        ).audios
        samples = audio[0].float().cpu().numpy()
        return write_audio(job, self.runtime, samples, int(self.pipe.sample_rate), {"seed": seed})


class VoxCPM2:
    """`speech` from text, with an optional voice description (voxcpm's VoxCPM).

    voxcpm builds the model in float32 before it casts it to the checkpoint's bfloat16, about
    9 GB of host memory for VoxCPM2; torch's default dtype is bfloat16 while it builds.
    """

    kind = "speech"

    def __init__(self, model, runtime):
        self.model = model
        self.runtime = runtime
        self.directory = runtime.model_directory(model)
        self.tts = None

    @property
    def loaded(self):
        return self.tts is not None

    def load(self):
        import torch
        from voxcpm import VoxCPM

        default = torch.get_default_dtype()
        torch.set_default_dtype(torch.bfloat16)
        try:
            self.tts = VoxCPM(
                voxcpm_model_path=self.directory,
                zipenhancer_model_path=None,
                enable_denoiser=False,
                optimize=False,
                device=self.runtime.device,
            )
        finally:
            torch.set_default_dtype(default)

    def unload(self):
        self.tts = None
        free(self.runtime.device)

    def run(self, job):
        import numpy as np
        import torch

        params = job.params
        seed = seed_of(params)
        torch.manual_seed(seed)
        text = f"({params['voice']}){params['text']}" if params["voice"] else params["text"]
        job.check()
        samples = self.tts.generate(
            text=text,
            cfg_value=2.0,
            inference_timesteps=params["steps"],
            max_len=tasks.speech_patches(params["max_seconds"]),
            normalize=False,
            denoise=False,
            retry_badcase=True,
            retry_badcase_max_times=2,
        )
        job.check()
        samples = np.asarray(samples, dtype=np.float32).reshape(1, -1)
        return write_audio(job, self.runtime, samples, int(self.tts.tts_model.sample_rate), {"seed": seed})


def write_audio(job, runtime, samples, rate, metadata):
    """Encodes `samples`, channels first, as the job's format."""
    import numpy as np

    channels, count = samples.shape
    interleaved = np.ascontiguousarray(np.clip(samples, -1.0, 1.0).T, dtype="<f4").tobytes()
    extension, media_type = encode.AUDIO[job.params["format"]]
    path = job.output_path(extension)
    command = encode.audio_command(runtime.ffmpeg(), rate, channels, job.params["format"], path)
    encode.pipe(command, encode.samples_in_chunks(interleaved), job.check)
    return Output(
        path,
        media_type,
        {"seconds": round(count / rate, 3), "sample_rate": rate, "channels": channels, **metadata},
    )


ADAPTERS = {"image": FluxKlein, "video": Wan, "music": AceStep, "speech": VoxCPM2}
