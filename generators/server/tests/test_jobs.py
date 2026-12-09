import hashlib
import os
import tempfile
import threading
import time
import unittest

from codeman_generators.jobs import Busy, Jobs
from codeman_generators.tasks import validate

from .helpers import FakeImage


def params(**body):
    return validate("image", {"prompt": "a cat", **body})[0]


def wait(jobs, job_id, states=("succeeded", "failed", "cancelled"), seconds=5):
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        job = jobs.describe(job_id)
        if job is None or job["state"] in states:
            return job
        time.sleep(0.01)
    raise AssertionError(f"job {job_id} did not reach {states}")


class JobsTest(unittest.TestCase):
    def setUp(self):
        self.outputs = tempfile.mkdtemp()
        self.logged = []
        self.jobs = None

    def tearDown(self):
        if self.jobs:
            self.jobs.stop()

    def start(self, adapter, **options):
        self.adapter = adapter

        def run(job):
            if not adapter.loaded:
                adapter.load()
            return adapter.run(job)

        self.jobs = Jobs(run, self.outputs, log=self.logged.append, **options)
        self.jobs.start()
        return self.jobs

    def test_a_job_runs_and_its_output_is_described(self):
        jobs = self.start(FakeImage("a/b"))
        job = jobs.submit("a/b", "image", params(steps=3), {})
        self.assertEqual(job["state"], "queued")
        self.assertRegex(job["id"], r"^[0-9a-f]{32}$")
        done = wait(jobs, job["id"])
        self.assertEqual(done["state"], "succeeded")
        self.assertEqual(done["progress"], {"step": 3, "steps": 3})
        self.assertEqual(done["output"]["media_type"], "image/webp")
        self.assertEqual(done["output"]["bytes"], len(b"a cat"))
        self.assertEqual(done["output"]["sha256"], hashlib.sha256(b"a cat").hexdigest())
        path, media_type, size = jobs.output(job["id"])
        self.assertEqual(os.path.dirname(path), os.path.realpath(self.outputs))
        self.assertEqual((media_type, size), ("image/webp", 5))
        self.assertTrue(done["created_at"].endswith("Z"))
        self.assertTrue(jobs.delete(job["id"]))
        self.assertIsNone(jobs.describe(job["id"]))
        self.assertEqual(os.listdir(self.outputs), [])

    def test_jobs_run_one_at_a_time_in_order_and_the_queue_is_capped(self):
        gate = threading.Event()
        jobs = self.start(FakeImage("a/b", gate=gate), max_queued=2)
        first = jobs.submit("a/b", "image", params(prompt="1"), {})
        self.adapter.started.wait(5)
        second = jobs.submit("a/b", "image", params(prompt="2"), {})
        third = jobs.submit("a/b", "image", params(prompt="3"), {})
        with self.assertRaisesRegex(Busy, "2 jobs are already waiting"):
            jobs.submit("a/b", "image", params(prompt="4"), {})
        self.assertEqual(jobs.counts(), {"queued": 2, "running": 1})
        self.assertEqual(jobs.describe(second["id"])["state"], "queued")
        gate.set()
        finished = [wait(jobs, one["id"]) for one in (first, second, third)]
        self.assertEqual([one["state"] for one in finished], ["succeeded"] * 3)
        self.assertLessEqual(finished[0]["finished_at"], finished[1]["started_at"])
        self.assertEqual(self.adapter.loads, 1)

    def test_deleting_a_queued_or_running_job_cancels_it(self):
        gate = threading.Event()
        jobs = self.start(FakeImage("a/b", gate=gate))
        running = jobs.submit("a/b", "image", params(steps=50), {})
        self.adapter.started.wait(5)
        queued = jobs.submit("a/b", "image", params(), {})
        self.assertTrue(jobs.delete(queued["id"]))
        self.assertIsNone(jobs.describe(queued["id"]))
        self.assertTrue(jobs.delete(running["id"]))
        gate.set()
        deadline = time.monotonic() + 5
        while jobs.describe(running["id"]) is not None and time.monotonic() < deadline:
            time.sleep(0.01)
        self.assertIsNone(jobs.describe(running["id"]))
        self.assertEqual(jobs.counts(), {"queued": 0, "running": 0})
        self.assertEqual(os.listdir(self.outputs), [])
        self.assertFalse(jobs.delete("0" * 32))

    def test_a_job_past_its_timeout_fails(self):
        now = [1000.0]
        gate = threading.Event()
        jobs = self.start(FakeImage("a/b", gate=gate), clock=lambda: now[0])
        job = jobs.submit("a/b", "image", params(steps=5, timeout=10), {})
        self.adapter.started.wait(5)
        now[0] += 11
        gate.set()
        done = wait(jobs, job["id"])
        self.assertEqual(done["state"], "failed")
        self.assertEqual(done["error"], "The job ran past its timeout of 10 seconds.")
        self.assertIsNone(done["output"])
        self.assertEqual(jobs.output(job["id"]), "failed")

    def test_a_failing_adapter_fails_its_job_not_the_server(self):
        jobs = self.start(FakeImage("a/b", fail="out of memory"))
        done = wait(jobs, jobs.submit("a/b", "image", params(), {})["id"])
        self.assertEqual((done["state"], done["error"]), ("failed", "RuntimeError: out of memory"))
        self.assertTrue(any("Traceback" in line for line in self.logged))
        self.adapter.fail = None
        self.assertEqual(wait(jobs, jobs.submit("a/b", "image", params(), {})["id"])["state"], "succeeded")

    def test_an_output_outside_the_job_file_fails(self):
        elsewhere = os.path.join(tempfile.mkdtemp(), "x.webp")
        jobs = self.start(FakeImage("a/b", escape=elsewhere))
        done = wait(jobs, jobs.submit("a/b", "image", params(), {})["id"])
        self.assertEqual(done["state"], "failed")
        self.assertIn("outside the job's file", done["error"])

    def test_finished_jobs_expire(self):
        now = [1000.0]
        jobs = self.start(FakeImage("a/b"), clock=lambda: now[0], keep_seconds=60)
        job = jobs.submit("a/b", "image", params(), {})
        wait(jobs, job["id"])
        self.assertEqual(len(os.listdir(self.outputs)), 1)
        now[0] += 61
        self.assertIsNone(jobs.describe(job["id"]))
        self.assertEqual(os.listdir(self.outputs), [])


if __name__ == "__main__":
    unittest.main()
