import unittest

from codeman_generators.triposr_family import DINO_VITB16, rename_vit_keys


class Patches(unittest.TestCase):
    def test_the_vit_keys_take_transformers_5s_names(self):
        old = "image_tokenizer.model.encoder.layer.11."
        state = {
            f"{old}attention.attention.query.weight": 1,
            f"{old}attention.attention.key.bias": 2,
            f"{old}attention.attention.value.weight": 3,
            f"{old}attention.output.dense.weight": 4,
            f"{old}intermediate.dense.bias": 5,
            f"{old}output.dense.weight": 6,
            f"{old}layernorm_before.weight": 7,
            "image_tokenizer.model.embeddings.cls_token": 8,
            "backbone.transformer_blocks.0.attn1.to_q.weight": 9,
        }
        new = "image_tokenizer.model.layers.11."
        self.assertEqual(
            rename_vit_keys(state),
            {
                f"{new}attention.q_proj.weight": 1,
                f"{new}attention.k_proj.bias": 2,
                f"{new}attention.v_proj.weight": 3,
                f"{new}attention.o_proj.weight": 4,
                f"{new}mlp.fc1.bias": 5,
                f"{new}mlp.fc2.weight": 6,
                f"{new}layernorm_before.weight": 7,
                "image_tokenizer.model.embeddings.cls_token": 8,
                "backbone.transformer_blocks.0.attn1.to_q.weight": 9,
            },
        )

    def test_the_vit_is_dino_b16(self):
        self.assertEqual((DINO_VITB16["hidden_size"], DINO_VITB16["num_hidden_layers"], DINO_VITB16["patch_size"]), (768, 12, 16))


if __name__ == "__main__":
    unittest.main()
