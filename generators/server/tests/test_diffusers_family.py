import sys
import types
import unittest
from unittest import mock

from codeman_generators.diffusers_family import Wan

from .helpers import FakeRuntime

BFLOAT16, FLOAT32 = "bfloat16", "float32"


class FakeModel:
    """A model with a dtype; `to(dtype=...)` casts it in place, as torch's modules do."""

    def __init__(self, dtype):
        self.dtype = dtype
        self.casts = []

    def to(self, *args, dtype=None, **kwargs):
        if dtype is not None:
            self.casts.append(dtype)
            self.dtype = dtype
        return self


class FakePipeline:
    def __init__(self, **modules):
        self.modules = modules
        self.config = {}

    @property
    def components(self):
        return dict(self.modules)

    def set_progress_bar_config(self, **options):
        pass

    def to(self, *args, dtype=None, **kwargs):
        for module in self.modules.values():
            if isinstance(module, FakeModel):
                module.to(dtype=dtype)
        return self


class FakeWanPipeline(FakePipeline):
    @classmethod
    def from_pretrained(cls, directory, vae, dtype, **options):
        pipe = cls(
            tokenizer=object(),
            text_encoder=FakeModel(dtype),
            vae=vae,
            scheduler=object(),
            transformer=FakeModel(dtype),
            transformer_2=None,
        )
        pipe.config = {"boundary_ratio": None, "expand_timesteps": True}
        return pipe


class FakeWanImageToVideoPipeline(FakePipeline):
    """diffusers 0.43.0's signature, and its `from_pipe`'s cast to float32 by default."""

    def __init__(
        self,
        tokenizer,
        text_encoder,
        vae,
        scheduler,
        image_processor=None,
        image_encoder=None,
        transformer=None,
        transformer_2=None,
        boundary_ratio=None,
        expand_timesteps=False,
    ):
        super().__init__(
            tokenizer=tokenizer,
            text_encoder=text_encoder,
            vae=vae,
            scheduler=scheduler,
            image_processor=image_processor,
            image_encoder=image_encoder,
            transformer=transformer,
            transformer_2=transformer_2,
        )
        self.config = {"boundary_ratio": boundary_ratio, "expand_timesteps": expand_timesteps}

    @classmethod
    def from_pipe(cls, pipeline, dtype=None, **options):
        new = cls(**pipeline.components, **options)
        return new.to(dtype=dtype or FLOAT32)


class FakeVae:
    @staticmethod
    def from_pretrained(directory, subfolder, dtype, **options):
        return FakeModel(dtype)


def fake_modules():
    torch = types.ModuleType("torch")
    torch.bfloat16, torch.float32 = BFLOAT16, FLOAT32
    diffusers = types.ModuleType("diffusers")
    diffusers.AutoencoderKLWan = FakeVae
    diffusers.WanPipeline = FakeWanPipeline
    diffusers.WanImageToVideoPipeline = FakeWanImageToVideoPipeline
    return {"torch": torch, "diffusers": diffusers}


def load_wan(device):
    runtime = FakeRuntime()
    runtime.device = device
    wan = Wan("Wan-AI/Wan2.2-TI2V-5B-Diffusers", runtime)
    with mock.patch.dict(sys.modules, fake_modules()):
        wan.load()
    return wan


class WanLoad(unittest.TestCase):
    def test_the_video_stays_in_bfloat16_on_a_gpu(self):
        wan = load_wan("cuda")
        text, image = wan.pipes["text"], wan.pipes["image"]
        self.assertEqual(text.modules["transformer"].dtype, BFLOAT16)
        self.assertEqual(text.modules["text_encoder"].dtype, BFLOAT16)
        self.assertEqual(text.modules["vae"].dtype, FLOAT32)
        for name in ("transformer", "text_encoder", "vae"):
            self.assertIs(image.modules[name], text.modules[name])
            self.assertEqual(image.modules[name].casts, [], name)

    def test_the_image_pipeline_animates_wan22s_way(self):
        image = load_wan("cuda").pipes["image"]
        self.assertEqual(image.config, {"boundary_ratio": None, "expand_timesteps": True})
        self.assertIsNone(image.modules["image_encoder"])
        self.assertIsNone(image.modules["image_processor"])
        self.assertIsNone(image.modules["transformer_2"])

    def test_a_cpu_loads_float32(self):
        wan = load_wan("cpu")
        text = wan.pipes["text"]
        for name in ("transformer", "text_encoder", "vae"):
            self.assertEqual(text.modules[name].dtype, FLOAT32, name)
            self.assertEqual(text.modules[name].casts, [], name)


if __name__ == "__main__":
    unittest.main()
