"""The `triposr` family: TripoSR (3D from an image), with Codeman's patches, and BiRefNet to
remove an image's background when it has no alpha channel.

TripoSR's code (`<code>/triposr/tsr/`) and BiRefNet's (`birefnet.py`, beside its weights) are
the files pinned by SHA-256 in Codeman's manifest. They are imported as they are; the patches of
docs/development/dependencies.md#triposrs-patches are applied around them, at run time:

1. marching cubes from scikit-image, in place of `torchmcubes`;
2. `model.ckpt` loaded with `weights_only=True`, its ViT keys renamed for transformers 5;
3. the ViT-B/16 configuration built here, not downloaded from the Hub;
4. no `rembg`: BiRefNet, or the image's own alpha channel;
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
    (re.compile(r"^(image_tokenizer\.model\.)encoder\.layer\.(\d+)\."), r"\1layers.\2."),
    (re.compile(r"(\.layers\.\d+\.attention\.)attention\.query\."), r"\1q_proj."),
    (re.compile(r"(\.layers\.\d+\.attention\.)attention\.key\."), r"\1k_proj."),
    (re.compile(r"(\.layers\.\d+\.attention\.)attention\.value\."), r"\1v_proj."),
    (re.compile(r"(\.layers\.\d+\.attention\.)output\.dense\."), r"\1o_proj."),
    (re.compile(r"(\.layers\.\d+\.)intermediate\.dense\."), r"\1mlp.fc1."),
    (re.compile(r"(\.layers\.\d+\.)output\.dense\."), r"\1mlp.fc2."),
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
    """`torchmcubes.marching_cubes` on scikit-image: vertices in (x, y, z) for a volume indexed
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
    """Makes TripoSR's package importable from `code` with the patches' stand-ins."""
    torchmcubes = types.ModuleType("torchmcubes")
    torchmcubes.marching_cubes = marching_cubes
    sys.modules["torchmcubes"] = torchmcubes
    rembg = types.ModuleType("rembg")
    rembg.remove = rembg.new_session = _refuse
    sys.modules["rembg"] = rembg
    if code not in sys.path:
        sys.path.insert(0, code)


def import_birefnet(directory):
    """BiRefNet's `birefnet.py` from its weights' directory, as a package of its own, without
    transformers' `trust_remote_code`: the same pinned file, imported by Codeman."""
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
