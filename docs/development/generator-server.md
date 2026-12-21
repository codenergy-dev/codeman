# The generator server's tests

How to test the [generator server](../inference/generator-server.md), `generators/server/`.

## Unit tests

They use Python's standard library only, with fake pipelines and a stand-in for FFmpeg: the server's routes over a Unix socket and over TCP, the jobs' queue, cancellation and timeouts, each task's caps, the encoder's pipe, the fake music, TripoSR's key renames, each job's GPU memory on a stand-in for torch, the process's one model at a time, what each adapter lets go when it unloads, and Wan2.2's load on stand-ins for torch and diffusers, whose components keep the dtype they loaded with.

- `npm test` runs them through [`src/inference/generator-server.test.ts`](../../src/inference/generator-server.test.ts) with the system's `python3` (3.12 or later). Without `python3` they are skipped, except on CI, where they fail.
- To run them alone:

  ```sh
  cd generators/server && python3 -I -B -m unittest discover -s tests -t .
  ```

## Spot tests on CPU

They run the real server and models in Docker, on CPU, with the tiny checkpoints of the e2e suite, a tiny random VoxCPM2, the fake music, and the real TripoSR at a low resolution. They are not part of `npm test` or CI: run them when the server or a lock changes. They need Docker, about 3 GB of downloads and 10 GB of memory for Docker.

1. Build the image, each family's `cpu` lock in its own virtual environment ([`spot/Dockerfile`](../../generators/server/spot/Dockerfile)):

   ```sh
   docker build --platform linux/amd64 -f generators/server/spot/Dockerfile \
     -t codeman-generators-spot generators
   ```

2. Download the models and TripoSR's code from the manifest, each file checked by SHA-256 ([`spot/fetch.py`](../../generators/server/spot/fetch.py)); `SPOT` is any directory outside the repository:

   ```sh
   python3 -I generators/server/spot/fetch.py generators/manifest.json "$SPOT/weights" "$SPOT/code" \
     optimum-intel-internal-testing/tiny-random-flux.2-klein Erland/tiny-wan2.1-t2v-debug \
     "openbmb/VoxCPM2=config.json,tokenizer.json,tokenizer_config.json,special_tokens_map.json" \
     ZhengPeng7/BiRefNet stabilityai/TripoSR
   ```

3. Generate the tiny random VoxCPM2 from VoxCPM2's pinned configuration, as the e2e image will ([`tiny_voxcpm2.py`](../../generators/server/tiny_voxcpm2.py)):

   ```sh
   mkdir -p "$SPOT/weights/codeman" "$SPOT/out" && chmod 777 "$SPOT/weights/codeman" "$SPOT/out"
   docker run --rm --platform linux/amd64 --network none \
     -v "$SPOT/weights:/models" -v "$PWD/generators/server:/opt/codeman/server:ro" \
     codeman-generators-spot /opt/codeman/venv/diffusers/bin/python -I -B \
     /opt/codeman/server/tiny_voxcpm2.py /models/openbmb/VoxCPM2 /models/codeman/tiny-random-voxcpm2
   ```

4. Run each family's spot test, offline, on 4 CPUs ([`spot/run.py`](../../generators/server/spot/run.py)):

   ```sh
   for family in diffusers triposr; do
     docker run --rm --platform linux/amd64 --network none --cpus 4 --memory 10g \
       -v "$SPOT/weights:/models:ro" -v "$SPOT/code:/code:ro" -v "$SPOT/out:/out" \
       -v "$PWD/generators/manifest.json:/manifest.json:ro" \
       -v "$PWD/generators/server:/opt/codeman/server:ro" \
       codeman-generators-spot /opt/codeman/venv/$family/bin/python -I -B \
       /opt/codeman/server/spot/run.py $family
   done
   ```

Each job prints its time and its output's metadata; the outputs stay in `$SPOT/out`. The test fails on any job that does not succeed, on an output FFmpeg cannot decode, or on a mesh without vertex colours. The `triposr` run first checks the marching cubes' patch through TripoSR's own helper: a ball off the centre must land at its centre, with its faces outwards.

### Measured

On 2026-12-09, Docker Desktop on a 4-core Intel Core i7-8559U Mac, `linux/amd64`, `--cpus 4`, 4 torch threads. A model's first job includes its load.

| Job | Seconds |
| --- | --- |
| Image, 64 × 64, 2 steps: first, then again | 11.1, 0.2 |
| Edit of a 256 × 256 image, 2 steps | 1.1 |
| Video, 64 × 64, 9 frames, 2 steps: from text (first), from an image | 5.3, 0.3 |
| Speech, VoxCPM2 tiny, 2 steps: Opus (first), MP3 | 1.6, 0.1 |
| Music, fake, 10 s | 0.4 |
| 3D, TripoSR, resolution 64, an image with alpha: first, then again | 48.0, 13.6 |
| 3D, TripoSR, resolution 64, an image without alpha (BiRefNet's first load) | 110.3 |
| 3D, TripoSR, resolution 256 | 88.8 |

The tiny random VoxCPM2 takes about 5 s to generate, and its files' SHA-256 are the same on every run with the same seed.
