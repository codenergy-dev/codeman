"""Codeman's generator server: one process per family, serving that family's models over HTTP on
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
        """Unloads every other model, before `model` loads."""
        for other, adapter in self.adapters.items():
            if other != model and adapter.loaded:
                self.discard(other)

    def discard(self, model):
        """Unloads a model, whatever is left of it; one that failed to load stays `failed`."""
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
            raise RequestError(HTTPStatus.NOT_FOUND, "`model` is not served here.")
        if tasks.TASKS.get(task) != kind:
            served = [name for name, of in tasks.TASKS.items() if of == kind]
            raise RequestError(HTTPStatus.BAD_REQUEST, f"`task` must be {' or '.join(served)} for this model.")
        params, inputs = tasks.validate(task, body)
        return model, task, params, inputs

    def validate(self):
        """Checks a job as `POST /jobs` would, without queueing it: the gateway asks before it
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
    """A server on `unix:<path>`, `127.0.0.1:<port>` or `[::1]:<port>`: nowhere else."""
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
    match = re.match(r"^(127\.0\.0\.1|\[::1\]):(\d{1,5})$", address)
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
