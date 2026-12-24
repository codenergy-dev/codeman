import base64
import hashlib
import http.client
import json
import os
import socket
import stat
import tempfile
import threading
import time
import unittest
import unittest.mock

from codeman_generators import server as generators
from codeman_generators.jobs import MAX_QUEUED, Refused
from codeman_generators.server import Models, Runtime, build, check_code, listen

from .helpers import FakeImage


class UnixConnection(http.client.HTTPConnection):
    def __init__(self, path):
        super().__init__("localhost", timeout=10)
        self.unix = path

    def connect(self):
        self.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.sock.settimeout(10)
        self.sock.connect(self.unix)


def _prompted(job):
    job.params["prompt"] = job.params["text"]
    return job


class Server(unittest.TestCase):
    unix = True

    def setUp(self):
        self.folder = tempfile.mkdtemp()
        self.gate = threading.Event()
        self.gate.set()
        runtime = Runtime("diffusers", self.folder, device="cpu")
        self.models = Models(runtime, [])
        self.adapter = FakeImage("org/painter", gate=self.gate)
        self.models.adapters["org/painter"] = self.adapter
        self.models.states["org/painter"] = "unloaded"
        self.outputs = tempfile.mkdtemp(dir=self.folder)
        if self.unix:
            self.address = os.path.join(self.folder, "g.sock")
            self.server = listen(f"unix:{self.address}")
        else:
            self.server = listen("127.0.0.1:0")
        build(self.server, runtime, self.models, self.outputs)
        self.thread = threading.Thread(target=self.server.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True)
        self.thread.start()

    def tearDown(self):
        self.gate.set()
        self.server.shutdown()
        self.server.jobs.stop()
        self.server.server_close()

    def request(self, method, path, body=None, headers=None, raw=None):
        if self.unix:
            connection = UnixConnection(self.address)
        else:
            connection = http.client.HTTPConnection(*self.server.server_address[:2], timeout=10)
        data = raw if raw is not None else (json.dumps(body).encode() if body is not None else None)
        all_headers = {"Content-Type": "application/json"} if data is not None else {}
        all_headers.update(headers or {})
        connection.request(method, path, body=data, headers=all_headers)
        response = connection.getresponse()
        payload = response.read()
        connection.close()
        kind = response.getheader("Content-Type")
        return response.status, (json.loads(payload) if kind == "application/json" else payload), response

    def wait(self, job_id):
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline:
            status, job, _ = self.request("GET", f"/jobs/{job_id}")
            if job["state"] in ("succeeded", "failed", "cancelled"):
                return job
            time.sleep(0.02)
        raise AssertionError("the job did not finish")

    def test_a_job_is_submitted_polled_fetched_and_deleted(self):
        status, health, _ = self.request("GET", "/health")
        self.assertEqual(status, 200)
        self.assertEqual(health["models"], {"org/painter": {"kind": "image", "state": "unloaded"}})
        status, job, response = self.request("POST", "/jobs", {"model": "org/painter", "task": "image", "prompt": "a red fox", "steps": 2})
        self.assertEqual(status, 202)
        self.assertEqual(response.getheader("Location"), f"/jobs/{job['id']}")
        done = self.wait(job["id"])
        self.assertEqual(done["state"], "succeeded")
        self.assertEqual(done["output"]["sha256"], hashlib.sha256(b"a red fox").hexdigest())
        status, data, response = self.request("GET", f"/jobs/{job['id']}/output")
        self.assertEqual((status, data, response.getheader("Content-Type")), (200, b"a red fox", "image/webp"))
        self.assertEqual(self.request("GET", "/health")[1]["models"]["org/painter"]["state"], "loaded")
        # The job that loaded its model says how long that took; the next one, loaded, does not.
        self.assertIsInstance(done["load_seconds"], float)
        _, again, _ = self.request("POST", "/jobs", {"model": "org/painter", "task": "image", "prompt": "a cat"})
        self.assertIsNone(self.wait(again["id"])["load_seconds"])
        self.request("DELETE", f"/jobs/{again['id']}")
        self.assertEqual(self.request("DELETE", f"/jobs/{job['id']}")[0], 200)
        self.assertEqual(self.request("GET", f"/jobs/{job['id']}")[0], 404)
        self.assertEqual(self.request("GET", f"/jobs/{job['id']}/output")[0], 404)
        self.assertEqual(os.listdir(self.outputs), [])

    def test_requests_it_refuses(self):
        for body, status, message in [
            ({"model": "org/other", "task": "image", "prompt": "a"}, 404, "not served here"),
            ({"task": "image", "prompt": "a"}, 404, "not served here"),
            ({"model": "org/painter", "task": "video", "prompt": "a"}, 400, "image or edit"),
            ({"model": "org/painter", "task": "image", "prompt": "a", "width": 8192}, 400, "between 64 and 2048"),
            ({"model": "org/painter", "task": "image", "prompt": "a", "output": "/tmp/x"}, 400, "Unknown parameters"),
            ([1, 2], 400, "JSON object"),
        ]:
            with self.subTest(body=body):
                got, answer, _ = self.request("POST", "/jobs", body)
                self.assertEqual(got, status)
                self.assertIn(message, answer["error"])
        self.assertEqual(self.request("POST", "/jobs", raw=b"{not json")[0], 400)
        self.assertEqual(self.request("POST", "/jobs", raw=b"{}", headers={"Content-Type": "text/plain"})[0], 415)
        too_large = {"Content-Length": str(30 * 1024 * 1024)}
        self.assertEqual(self.request("POST", "/jobs", raw=b"", headers=too_large)[0], 413)

    def test_validate_checks_a_job_without_queueing_it(self):
        status, answer, _ = self.request("POST", "/validate", {"model": "org/painter", "task": "image", "prompt": "a fox"})
        self.assertEqual(status, 200)
        self.assertEqual((answer["model"], answer["task"], answer["params"]["steps"]), ("org/painter", "image", 4))
        self.assertEqual(self.request("GET", "/health")[1]["jobs"], {"queued": 0, "running": 0})
        for body, code in [
            ({"model": "org/painter", "task": "image", "prompt": "a", "width": 8192}, 400),
            ({"model": "org/other", "task": "image", "prompt": "a"}, 404),
        ]:
            with self.subTest(body=body):
                self.assertEqual(self.request("POST", "/validate", body)[0], code)

    def test_routes_take_no_paths(self):
        for method, path, status in [
            ("GET", "/", 404),
            ("GET", "/jobs/../health", 404),
            ("GET", "/jobs/%2e%2e/output", 404),
            ("GET", "/jobs/" + "0" * 32, 404),
            ("GET", "/jobs/" + "A" * 32, 404),
            ("GET", "/jobs/../../etc/passwd/output", 404),
            ("PUT", "/jobs", 501),
            ("GET", "/jobs", 405),
            ("DELETE", "/health", 405),
        ]:
            with self.subTest(method=method, path=path):
                self.assertEqual(self.request(method, path)[0], status)

    def test_unload_waits_for_no_job(self):
        status, job, _ = self.request("POST", "/jobs", {"model": "org/painter", "task": "image", "prompt": "a"})
        self.wait(job["id"])
        self.assertEqual(self.request("POST", "/unload", {}), (200, {"unloaded": ["org/painter"]}, unittest.mock.ANY))
        self.assertFalse(self.adapter.loaded)
        self.gate.clear()
        self.request("POST", "/jobs", {"model": "org/painter", "task": "image", "prompt": "b"})
        self.adapter.started.wait(5)
        while not self.server.jobs.running.locked():
            time.sleep(0.01)
        self.assertEqual(self.request("POST", "/unload", {})[0], 409)
        self.gate.set()

    def run_job(self, model, **body):
        task = "image" if model != "org/speaker" else "speech"
        prompt = {"prompt": "a"} if task == "image" else {"text": "a"}
        _, job, _ = self.request("POST", "/jobs", {"model": model, "task": task, **prompt, **body})
        return self.wait(job["id"])

    def states(self):
        return {model: one["state"] for model, one in self.request("GET", "/health")[1]["models"].items()}

    def test_the_process_holds_one_model_at_a_time(self):
        order = []
        speaker = FakeImage("org/speaker")
        speaker.kind = "speech"
        self.models.adapters["org/speaker"] = speaker
        self.models.states["org/speaker"] = "unloaded"
        for adapter in (self.adapter, speaker):
            load, unload = adapter.load, adapter.unload

            def loading(load=load, model=adapter.model):
                self.assertFalse(any(one.loaded for one in (self.adapter, speaker)))
                order.append(f"load {model}")
                load()

            def unloading(unload=unload, model=adapter.model):
                order.append(f"unload {model}")
                time.sleep(0.3)
                unload()

            adapter.load, adapter.unload = loading, unloading
        speaker.run = lambda job: FakeImage.run(speaker, _prompted(job))
        self.assertEqual(self.run_job("org/speaker")["state"], "succeeded")
        self.assertEqual(self.states(), {"org/painter": "unloaded", "org/speaker": "loaded"})
        painted = self.run_job("org/painter")
        self.assertEqual(painted["state"], "succeeded")
        self.assertEqual(self.states(), {"org/painter": "loaded", "org/speaker": "unloaded"})
        # The unload's 0.3 s are not the load's.
        self.assertLess(painted["load_seconds"], 0.2)
        # The same model again stays loaded.
        self.assertIsNone(self.run_job("org/painter")["load_seconds"])
        self.run_job("org/speaker")
        self.assertEqual(
            order,
            ["load org/speaker", "unload org/speaker", "load org/painter", "unload org/painter", "load org/speaker"],
        )

    def test_a_failed_job_unloads_its_model_and_ends_as_it_did(self):
        self.adapter.fail = "no"
        self.assertEqual(self.run_job("org/painter")["error"], "RuntimeError: no")
        self.assertFalse(self.adapter.loaded)
        self.assertEqual(self.states(), {"org/painter": "unloaded"})
        # An unload that fails changes nothing of the job.
        with unittest.mock.patch.object(self.adapter, "unload", side_effect=RuntimeError("CUDA error")):
            self.assertEqual(self.run_job("org/painter")["error"], "RuntimeError: no")
        self.adapter.fail = None
        self.assertEqual(self.run_job("org/painter")["state"], "succeeded")
        # A load that fails is cleaned up too, and its model still says so.
        self.adapter.unload()
        with unittest.mock.patch.object(self.adapter, "load", side_effect=RuntimeError("no weights")):
            self.assertEqual(self.run_job("org/painter")["error"], "RuntimeError: no weights")
        self.assertEqual(self.states(), {"org/painter": "failed"})

    def test_a_cancelled_job_unloads_its_model(self):
        self.gate.clear()
        _, job, _ = self.request("POST", "/jobs", {"model": "org/painter", "task": "image", "prompt": "a"})
        self.adapter.started.wait(5)
        self.request("DELETE", f"/jobs/{job['id']}")
        self.gate.set()
        while self.request("GET", "/health")[1]["jobs"]["running"]:
            time.sleep(0.01)
        self.assertFalse(self.adapter.loaded)

    def test_an_input_refused_before_the_model_runs_keeps_it_loaded(self):
        self.run_job("org/painter")
        with unittest.mock.patch.object(self.adapter, "run", side_effect=Refused("the input image cannot be read: x")):
            self.assertEqual(self.run_job("org/painter")["error"], "ValueError: the input image cannot be read: x")
        self.assertTrue(self.adapter.loaded)

    def test_a_body_a_route_does_not_take_keeps_the_connection_in_step(self):
        if self.unix:
            connection = UnixConnection(self.address)
        else:
            connection = http.client.HTTPConnection(*self.server.server_address[:2], timeout=10)
        connection.request("POST", "/unload", body=b'{"x": 1}', headers={"Content-Type": "application/json"})
        self.assertEqual(connection.getresponse().read(), b'{"unloaded": []}')
        connection.request("GET", "/health")
        self.assertEqual(json.loads(connection.getresponse().read())["status"], "ok")
        connection.close()

    def test_an_output_not_ready_is_a_conflict(self):
        self.gate.clear()
        status, job, _ = self.request("POST", "/jobs", {"model": "org/painter", "task": "image", "prompt": "a"})
        status, answer, _ = self.request("GET", f"/jobs/{job['id']}/output")
        self.assertEqual(status, 409)
        self.gate.set()

    def test_a_full_queue_answers_429(self):
        self.gate.clear()
        body = {"model": "org/painter", "task": "image", "prompt": "a"}
        statuses = [self.request("POST", "/jobs", body)[0] for _ in range(MAX_QUEUED + 2)]
        self.assertEqual(statuses[-1], 429)
        self.gate.set()


class ServerOnTcp(Server):
    unix = False


class Listen(unittest.TestCase):
    def test_only_localhost_or_a_unix_socket(self):
        for address in ["0.0.0.0:8000", "localhost:8000", "10.0.0.1:80", "127.0.0.1", "unix:relative.sock", "[::]:80", "127.0.0.1:99999"]:
            with self.subTest(address=address), self.assertRaises(SystemExit):
                listen(address)

    def test_the_unix_socket_is_the_owners_only(self):
        path = os.path.join(tempfile.mkdtemp(), "g.sock")
        server = listen(f"unix:{path}")
        try:
            self.assertEqual(stat.S_IMODE(os.stat(path).st_mode) & 0o077, 0)
            with self.assertRaises(SystemExit):
                listen(f"unix:{path}")
        finally:
            server.server_close()


class Arguments(unittest.TestCase):
    def test_serve_and_families(self):
        arguments = generators.parse(["--family", "diffusers", "--models", "/m", "--listen", "unix:/s", "--serve", "image:org/painter", "--serve", "music:org/band", "--fake", "music"])
        self.assertEqual(arguments.served, [("image", "org/painter"), ("music", "org/band")])
        with self.assertRaises(SystemExit):
            generators.parse(["--family", "diffusers", "--models", "/m", "--listen", "unix:/s", "--serve", "image:../../etc"])
        with self.assertRaisesRegex(ValueError, "serves 3d, not image"):
            Models(Runtime("triposr", "/m"), [("image", "org/painter")])

    def test_the_gpu_cap(self):
        base = ["--family", "diffusers", "--models", "/m", "--listen", "unix:/s", "--serve", "image:org/painter"]
        self.assertIsNone(generators.parse(base).gpu_cap_bytes)
        self.assertEqual(generators.parse([*base, "--gpu-cap-bytes", "1024"]).gpu_cap_bytes, 1024)
        with self.assertRaises(SystemExit):
            generators.parse([*base, "--gpu-cap-bytes", "0"])

    def test_the_gpu_cap_is_applied_before_a_model_loads(self):
        runtime = Runtime("diffusers", "/m")
        models = Models(runtime, [])
        order = []
        adapter = FakeImage("org/painter")
        load = adapter.load
        adapter.load = lambda: (order.append("load"), load())
        runtime.gpu_cap.apply = lambda: order.append("cap")
        models.adapters["org/painter"] = adapter
        models.states["org/painter"] = "unloaded"
        models.ensure("org/painter")
        self.assertEqual(order, ["cap", "load"])

    def test_a_model_not_downloaded_yet_fails_its_load_alone(self):
        folder = tempfile.mkdtemp()
        runtime = Runtime("diffusers", folder)
        models = Models(runtime, [("image", "org/painter")])
        with self.assertRaisesRegex(RuntimeError, "org/painter is not in .*: the gateway has not downloaded it"):
            models.ensure("org/painter")
        self.assertEqual(models.states["org/painter"], "unloaded")

    def test_model_directories_stay_inside(self):
        runtime = Runtime("diffusers", "/models")
        self.assertEqual(runtime.model_directory("org/painter"), os.path.realpath("/models") + "/org/painter")
        for model in ["../x", "org/..", "/etc/passwd", "org/a/b", "org/.."]:
            with self.subTest(model=model), self.assertRaises(ValueError):
                runtime.model_directory(model)

    def test_offline_environment(self):
        self.assertEqual(generators.OFFLINE["HF_HUB_OFFLINE"], "1")
        self.assertEqual(generators.OFFLINE["TRANSFORMERS_OFFLINE"], "1")
        self.assertEqual(generators.OFFLINE["USE_HUB_KERNELS"], "NO")


class CheckCode(unittest.TestCase):
    def test_the_code_a_family_imports_must_match_the_manifest(self):
        root = tempfile.mkdtemp()
        code, models = os.path.join(root, "code"), os.path.join(root, "models")
        files = {
            os.path.join(code, "triposr", "tsr", "system.py"): b"tsr",
            os.path.join(models, "ZhengPeng7", "BiRefNet", "birefnet.py"): b"net",
            os.path.join(models, "ZhengPeng7", "BiRefNet", "BiRefNet_config.py"): b"config",
        }
        for path, data in files.items():
            os.makedirs(os.path.dirname(path), exist_ok=True)
            with open(path, "wb") as file:
                file.write(data)
        digest = lambda data: hashlib.sha256(data).hexdigest()  # noqa: E731
        manifest = {
            "families": {"triposr": {"sources": [{"path": "tsr/system.py", "sha256": digest(b"tsr")}]}},
            "models": {"ZhengPeng7/BiRefNet": {"files": [{"path": "birefnet.py", "sha256": digest(b"net")}, {"path": "BiRefNet_config.py", "sha256": digest(b"config")}]}},
        }
        path = os.path.join(root, "manifest.json")
        with open(path, "w", encoding="utf-8") as file:
            json.dump(manifest, file)
        runtime = Runtime("triposr", models, code)
        self.assertEqual(check_code(runtime, path), 3)
        with open(os.path.join(models, "ZhengPeng7", "BiRefNet", "birefnet.py"), "ab") as file:
            file.write(b"# changed")
        with self.assertRaisesRegex(SystemExit, "birefnet.py does not match"):
            check_code(runtime, path)


if __name__ == "__main__":
    unittest.main()
