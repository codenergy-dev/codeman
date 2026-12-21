"""Generates the e2e suite's tiny random VoxCPM2 (decision 11 and decision 18, revised).

    python -I generators/server/tiny_voxcpm2.py <VoxCPM2 directory> <output directory> [--seed 0]

No tiny VoxCPM2 is on the Hub, and Codeman hosts none: the e2e image runs this while it is
built, with the diffusers family's Python (voxcpm, torch, safetensors). It reads `config.json`
and the tokenizer files of `openbmb/VoxCPM2` at its pinned revision, which the manifest pins by
SHA-256, shrinks the model's widths and depths, and writes random weights from a fixed seed:
`config.json`, `model.safetensors`, `audiovae.safetensors` and the tokenizer, about 25 MB. Its
voice is noise; the suite checks the path, not the speech. It prints each file's SHA-256.
"""

import argparse
import copy
import hashlib
import json
import os
import shutil

TOKENIZER = ("tokenizer.json", "tokenizer_config.json", "special_tokens_map.json")

# The widths and depths that change; everything else is VoxCPM2's own, the vocabulary and the
# audio VAE's rates (48 kHz out, 6.25 patches a second) included.
HEAD = 32
LM = {
    "hidden_size": 64,
    "intermediate_size": 128,
    "num_attention_heads": 2,
    "num_key_value_heads": 1,
    "num_hidden_layers": 2,
    "kv_channels": HEAD,
}
BLOCK = {"hidden_dim": 64, "ffn_dim": 128, "num_heads": 2, "num_layers": 1, "kv_channels": HEAD}
VAE = {"encoder_dim": 16, "decoder_dim": 64}


def tiny_config(config):
    """VoxCPM2's configuration, shrunk."""
    tiny = copy.deepcopy(config)
    tiny["lm_config"].update(LM)
    # Rotary scaling has one factor per pair of a head's channels.
    for key in ("long_factor", "short_factor"):
        tiny["lm_config"]["rope_scaling"][key] = tiny["lm_config"]["rope_scaling"][key][: HEAD // 2]
    tiny["residual_lm_num_layers"] = 1
    tiny["scalar_quantization_latent_dim"] = 32
    tiny["encoder_config"].update(BLOCK)
    tiny["dit_config"].update(BLOCK)
    tiny["audio_vae_config"].update(VAE)
    tiny["max_length"] = 1024
    tiny["device"] = "cpu"
    return tiny


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("source", help="openbmb/VoxCPM2's directory, with config.json and its tokenizer")
    parser.add_argument("output", help="the tiny model's directory, created")
    parser.add_argument("--seed", type=int, default=0)
    arguments = parser.parse_args(argv)

    import torch
    from safetensors.torch import save_file
    from transformers import LlamaTokenizerFast
    from voxcpm.model.voxcpm2 import VoxCPM2Model, VoxCPMConfig
    from voxcpm.modules.audiovae import AudioVAEV2

    with open(os.path.join(arguments.source, "config.json"), encoding="utf-8") as file:
        config = tiny_config(json.load(file))
    os.makedirs(arguments.output, exist_ok=False)
    for name in TOKENIZER:
        shutil.copyfile(os.path.join(arguments.source, name), os.path.join(arguments.output, name))
    with open(os.path.join(arguments.output, "config.json"), "w", encoding="utf-8") as file:
        json.dump(config, file, indent=2, sort_keys=True)
        file.write("\n")

    torch.manual_seed(arguments.seed)
    settings = VoxCPMConfig.model_validate(config)
    tokenizer = LlamaTokenizerFast.from_pretrained(arguments.output)
    model = VoxCPM2Model(settings, tokenizer, AudioVAEV2(config=settings.audio_vae_config), None, device="cpu")
    weights, vae = {}, {}
    for key, value in model.state_dict().items():
        tensor = value.detach().to(torch.float32).contiguous().clone()
        if key.startswith("audio_vae."):
            vae[key[len("audio_vae.") :]] = tensor
        else:
            weights[key] = tensor
    save_file(weights, os.path.join(arguments.output, "model.safetensors"))
    save_file(vae, os.path.join(arguments.output, "audiovae.safetensors"))

    for name in sorted(os.listdir(arguments.output)):
        with open(os.path.join(arguments.output, name), "rb") as file:
            print(f"{hashlib.sha256(file.read()).hexdigest()}  {name}")


if __name__ == "__main__":
    main()
