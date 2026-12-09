"""The generator server's spot tests on CPU, in the spot image (docs/development/generator-server.md).

    python -I -B /opt/codeman/server/spot/run.py diffusers|triposr

Run with the family's Python. It starts the real server on a Unix socket with the tiny
checkpoints (diffusers) or the real TripoSR at low resolution (triposr), sends it each task, polls
the jobs, fetches and checks the outputs, and prints the time each job took. Outputs are kept in
/out when it is mounted.
"""

import http.client
import io
import json
import os
import socket
import subprocess
import sys
import tempfile
import time

SERVER = os.path.join(os.path.dirname(os.path.dirname(os.path.realpath(__file__))), "main.py")
MODELS = "/models"
CODE = "/code"
MANIFEST = "/manifest.json"
OUT = "/out" if os.path.isdir("/out") else tempfile.mkdtemp()

FLUX = "optimum-intel-internal-testing/tiny-random-flux.2-klein"
WAN = "Erland/tiny-wan2.1-t2v-debug"
VOXCPM2 = "codeman/tiny-random-voxcpm2"
ACE = "ACE-Music/acestep-v15-xl-turbo-diffusers"
TRIPOSR = "stabilityai/TripoSR"

MAGIC = {
    "image/webp": lambda data: data[:4] == b"RIFF" and data[8:12] == b"WEBP",
    "video/mp4": lambda data: data[4:8] == b"ftyp",
    "audio/ogg": lambda data: data[:4] == b"OggS" and b"OpusHead" in data[:100],
    "audio/mpeg": lambda data: data[:3] == b"ID3" or data[:2] in (b"\xff\xfb", b"\xff\xf3"),
    "model/gltf-binary": lambda data: data[:4] == b"glTF",
}


class Unix(http.client.HTTPConnection):
    def __init__(self, path):
        super().__init__("localhost", timeout=60)
        self.path_ = path

    def connect(self):
        self.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.sock.settimeout(60)
        self.sock.connect(self.path_)


class Client:
    def __init__(self, path):
        self.path = path

    def call(self, method, route, body=None):
        connection = Unix(self.path)
        data = json.dumps(body).encode() if body is not None else None
        connection.request(method, route, body=data, headers={"Content-Type": "application/json"} if data else {})
        response = connection.getresponse()
        payload = response.read()
        connection.close()
        if response.getheader("Content-Type") == "application/json":
            payload = json.loads(payload)
        return response.status, payload


def start(family, serve, fake=()):
    socket_path = os.path.join(tempfile.mkdtemp(), f"{family}.sock")
    command = [sys.executable, "-I", "-B", SERVER, "--family", family, "--models", MODELS, "--listen", f"unix:{socket_path}", "--device", "cpu"]
    # os.cpu_count() sees the host's CPUs, not Docker's --cpus.
    command += ["--threads", os.environ.get("SPOT_THREADS", "4")]
    for kind, model in serve:
        command += ["--serve", f"{kind}:{model}"]
    for kind in fake:
        command += ["--fake", kind]
    if family == "triposr":
        command += ["--code", CODE, "--manifest", MANIFEST]
    process = subprocess.Popen(command)
    client = Client(socket_path)
    deadline = time.monotonic() + 60
    while time.monotonic() < deadline:
        if os.path.exists(socket_path):
            try:
                status, health = client.call("GET", "/health")
                if status == 200:
                    return process, client, health
            except OSError:
                pass
        if process.poll() is not None:
            raise SystemExit(f"the server exited with {process.returncode}")
        time.sleep(0.1)
    raise SystemExit("the server did not answer /health")


def job(client, name, body, media_type, check=None):
    started = time.monotonic()
    status, submitted = client.call("POST", "/jobs", body)
    assert status == 202, (status, submitted)
    while True:
        status, described = client.call("GET", f"/jobs/{submitted['id']}")
        if described["state"] in ("succeeded", "failed", "cancelled"):
            break
        time.sleep(0.1)
    seconds = time.monotonic() - started
    assert described["state"] == "succeeded", described
    status, data = client.call("GET", f"/jobs/{submitted['id']}/output")
    assert status == 200 and len(data) == described["output"]["bytes"], status
    assert described["output"]["media_type"] == media_type, described["output"]
    assert MAGIC[media_type](data), f"{name}: not {media_type}"
    extension = {"image/webp": "webp", "video/mp4": "mp4", "audio/ogg": "opus", "audio/mpeg": "mp3", "model/gltf-binary": "glb"}[media_type]
    path = os.path.join(OUT, f"{name}.{extension}")
    with open(path, "wb") as file:
        file.write(data)
    if check:
        check(path, described["output"])
    assert client.call("DELETE", f"/jobs/{submitted['id']}")[0] == 200
    metadata = {key: value for key, value in described["output"].items() if key not in ("sha256", "media_type")}
    print(f"{name}: {seconds:.1f} s, {metadata}", flush=True)
    return seconds


def decodes(path, output):
    """FFmpeg decodes the whole file without an error."""
    import imageio_ffmpeg

    result = subprocess.run([imageio_ffmpeg.get_ffmpeg_exe(), "-v", "error", "-i", path, "-f", "null", "-"], capture_output=True, text=True)
    assert result.returncode == 0 and not result.stderr.strip(), result.stderr


def picture(alpha):
    """A red ball, on white or on transparency, in PNG and base64."""
    import base64

    from PIL import Image, ImageDraw

    image = Image.new("RGBA" if alpha else "RGB", (256, 256), (255, 255, 255, 0) if alpha else (255, 255, 255))
    ImageDraw.Draw(image).ellipse((48, 48, 208, 208), fill=(200, 30, 30, 255) if alpha else (200, 30, 30))
    buffer = io.BytesIO()
    image.save(buffer, "PNG")
    return base64.b64encode(buffer.getvalue()).decode()


def diffusers():
    process, client, health = start("diffusers", [("image", FLUX), ("video", WAN), ("speech", VOXCPM2), ("music", ACE)], fake=["music"])
    try:
        print(json.dumps(health["models"]), flush=True)
        job(client, "image-first", {"model": FLUX, "task": "image", "prompt": "a red fox in the snow", "width": 64, "height": 64, "steps": 2, "seed": 1}, "image/webp")
        job(client, "image", {"model": FLUX, "task": "image", "prompt": "a red fox in the snow", "width": 64, "height": 64, "steps": 2, "seed": 1}, "image/webp")
        job(client, "edit", {"model": FLUX, "task": "edit", "prompt": "make it blue", "image": picture(False), "steps": 2}, "image/webp")
        job(client, "video-first", {"model": WAN, "task": "video", "prompt": "waves on a beach", "width": 64, "height": 64, "frames": 9, "fps": 8, "steps": 2, "seed": 1}, "video/mp4", decodes)
        job(client, "video-from-image", {"model": WAN, "task": "video", "prompt": "the ball bounces", "image": picture(False), "width": 64, "height": 64, "frames": 9, "fps": 8, "steps": 2}, "video/mp4", decodes)
        job(client, "speech-first", {"model": VOXCPM2, "task": "speech", "text": "Hello from Codeman.", "max_seconds": 3, "steps": 2, "seed": 1}, "audio/ogg", decodes)
        job(client, "speech-mp3", {"model": VOXCPM2, "task": "speech", "text": "Olá do Codeman.", "voice": "a calm voice", "max_seconds": 3, "steps": 2, "format": "mp3"}, "audio/mpeg", decodes)
        job(client, "music-fake", {"model": ACE, "task": "music", "prompt": "calm piano", "seconds": 10}, "audio/ogg", decodes)
        status, unloaded = client.call("POST", "/unload", {})
        assert status == 200 and sorted(unloaded["unloaded"]) == sorted([FLUX, WAN, VOXCPM2, ACE]), unloaded
    finally:
        process.terminate()
        process.wait(30)


def marching_cubes():
    """The patch's marching cubes, through TripoSR's own helper: a ball off the centre lands
    where it is, and its faces point outwards (positive volume)."""
    sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.realpath(__file__))))
    import torch
    import trimesh
    from codeman_generators.triposr_family import install_patches

    install_patches(os.path.join(CODE, "triposr"))
    from tsr.models.isosurface import MarchingCubeHelper

    helper = MarchingCubeHelper(32)
    points = helper.grid_vertices
    centre = torch.tensor([0.7, 0.5, 0.3])
    level = 0.2 - (points - centre).norm(dim=-1)  # positive inside, as TripoSR's density minus its threshold
    vertices, faces = helper(-level)
    mesh = trimesh.Trimesh(vertices=vertices.numpy(), faces=faces.numpy())
    assert mesh.is_watertight and mesh.volume > 0, (mesh.is_watertight, mesh.volume)
    assert (abs(mesh.centroid - centre.numpy()) < 0.02).all(), mesh.centroid
    print(f"marching cubes: volume {mesh.volume:.4f} > 0, centroid {mesh.centroid.round(3).tolist()}", flush=True)


def triposr():
    marching_cubes()
    import trimesh

    def mesh(path, output):
        loaded = trimesh.load(path, force="mesh")
        assert len(loaded.vertices) == output["vertices"] and len(loaded.faces) == output["faces"] > 0
        assert loaded.visual.kind == "vertex", loaded.visual.kind

    process, client, health = start("triposr", [("3d", TRIPOSR)])
    try:
        job(client, "mesh-alpha-first", {"model": TRIPOSR, "task": "3d", "image": picture(True), "resolution": 64, "seed": 1}, "model/gltf-binary", mesh)
        job(client, "mesh-alpha", {"model": TRIPOSR, "task": "3d", "image": picture(True), "resolution": 64, "seed": 1}, "model/gltf-binary", mesh)
        job(client, "mesh-birefnet", {"model": TRIPOSR, "task": "3d", "image": picture(False), "resolution": 64}, "model/gltf-binary", mesh)
        job(client, "mesh-256", {"model": TRIPOSR, "task": "3d", "image": picture(True), "resolution": 256}, "model/gltf-binary", mesh)
    finally:
        process.terminate()
        process.wait(30)


if __name__ == "__main__":
    {"diffusers": diffusers, "triposr": triposr}[sys.argv[1]]()
