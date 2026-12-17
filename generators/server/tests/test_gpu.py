import sys
import tempfile
import types
import unittest
from unittest import mock

from codeman_generators.gpu import Cap, Memory, free
from codeman_generators.jobs import Jobs

from .helpers import FakeImage
from .test_jobs import params, wait

MIB = 2**20


class FakeCuda:
    """torch.cuda's counters, as torch 2.14's caching allocator keeps them."""

    def __init__(self):
        self.started = False
        self.allocated = self.reserved = 0
        self.allocated_peak = self.reserved_peak = 0
        self.broken = ()
        self.fractions = []

    def is_initialized(self):
        return self.started

    def use(self, allocated, reserved):
        self.started = True
        self.allocated, self.reserved = allocated, max(self.reserved, reserved)
        self.allocated_peak = max(self.allocated_peak, allocated)
        self.reserved_peak = max(self.reserved_peak, self.reserved)

    def _call(self, name):
        if not self.started:
            raise RuntimeError("Invalid device argument 0: did you call init?")
        if name in self.broken:
            raise RuntimeError("CUDA error: unspecified launch failure")

    def reset_peak_memory_stats(self):
        self._call("reset")
        self.allocated_peak, self.reserved_peak = self.allocated, self.reserved

    def max_memory_allocated(self):
        self._call("read")
        return self.allocated_peak

    def max_memory_reserved(self):
        self._call("read")
        return self.reserved_peak

    def get_device_properties(self, device):
        self.started = True
        return types.SimpleNamespace(total_memory=100 * MIB)

    def set_per_process_memory_fraction(self, fraction, device):
        self.fractions.append((fraction, device))

    def empty_cache(self):
        self._call("empty")
        self.reserved = self.allocated


class Painter(FakeImage):
    """Holds 4 MiB of weights once loaded, and allocates `peak` MiB more while it runs."""

    def __init__(self, cuda, peak=10):
        super().__init__("a/b")
        self.cuda = cuda
        self.peak = peak

    def load(self):
        super().load()
        self.cuda.use(6 * MIB, 8 * MIB)
        self.cuda.use(4 * MIB, 8 * MIB)

    def run(self, job):
        self.cuda.use((4 + self.peak) * MIB, (8 + self.peak) * MIB)
        self.cuda.use(4 * MIB, 0)
        return super().run(job)


class Peaks(unittest.TestCase):
    def setUp(self):
        self.cuda = FakeCuda()
        self.logged = []
        torch = types.ModuleType("torch")
        torch.cuda = self.cuda
        patch = mock.patch.dict(sys.modules, {"torch": torch})
        patch.start()
        self.addCleanup(patch.stop)

    def start(self, adapter, device="cuda", **options):
        def run(job):
            if not adapter.loaded:
                adapter.load()
            return adapter.run(job)

        log = self.logged.append
        jobs = Jobs(run, tempfile.mkdtemp(), log=log, memory=Memory(device, log), **options)
        jobs.start()
        self.addCleanup(jobs.stop)

        def one():
            done = wait(jobs, jobs.submit("a/b", "image", params(), {})["id"])
            peaks = (done["gpu_allocated_peak_bytes"], done["gpu_reserved_peak_bytes"])
            return done["state"], peaks

        return one

    def test_each_job_gives_its_own_peaks_the_load_included(self):
        painter = Painter(self.cuda, peak=1)
        one = self.start(painter)
        # The load's 6 MiB is above the 5 MiB of the job's run.
        self.assertEqual(one(), ("succeeded", (6 * MIB, 9 * MIB)))
        self.assertEqual(one(), ("succeeded", (5 * MIB, 9 * MIB)))
        painter.peak = 20
        self.assertEqual(one(), ("succeeded", (24 * MIB, 28 * MIB)))
        painter.peak = 1
        self.assertEqual(one(), ("succeeded", (5 * MIB, 9 * MIB)))

    def test_the_peaks_leave_out_the_model_unloaded_for_the_job(self):
        self.cuda.use(50 * MIB, 50 * MIB)

        def prepare(model):
            self.cuda.use(0, 0)
            self.cuda.empty_cache()

        self.assertEqual(self.start(Painter(self.cuda), prepare=prepare)(), ("succeeded", (14 * MIB, 18 * MIB)))

    def test_a_failed_job_gives_its_peaks(self):
        painter = Painter(self.cuda)
        painter.fail = "CUDA error: unspecified launch failure"
        self.assertEqual(self.start(painter)(), ("failed", (14 * MIB, 18 * MIB)))

    def test_the_cache_is_released_after_each_job(self):
        painter = Painter(self.cuda)
        one = self.start(painter)
        for fail in (None, "no"):
            painter.fail = fail
            one()
            self.assertEqual((self.cuda.allocated, self.cuda.reserved), (4 * MIB, 4 * MIB))

    def test_nothing_on_a_cpu_or_without_cuda_started(self):
        self.assertEqual(self.start(Painter(self.cuda), device="cpu")(), ("succeeded", (None, None)))
        self.cuda.started = False
        self.assertEqual(self.start(FakeImage("a/b"))(), ("succeeded", (None, None)))
        with mock.patch.dict(sys.modules):
            del sys.modules["torch"]
            self.assertEqual(self.start(FakeImage("a/b"))(), ("succeeded", (None, None)))
            free("cuda")
            self.assertNotIn("torch", sys.modules)

    def test_a_measure_that_fails_never_fails_the_job(self):
        self.cuda.broken = ("reset", "read", "empty")
        one = self.start(Painter(self.cuda))
        one()
        self.assertEqual(one(), ("succeeded", (None, None)))
        for what in ("reset the peaks of", "read the peaks of", "release"):
            line = f"could not {what} the GPU's memory: RuntimeError: CUDA error: unspecified launch failure"
            self.assertIn(line, self.logged)

    def test_the_cap_is_set_once_before_the_first_load_on_a_gpu_only(self):
        cap = Cap("cuda", 25 * MIB)
        cap.apply()
        cap.apply()
        self.assertEqual(self.cuda.fractions, [(0.25, 0)])
        # One above the GPU's memory is none, as torch takes 1.
        Cap("cuda", 200 * MIB).apply()
        self.assertEqual(self.cuda.fractions[1:], [(1.0, 0)])
        Cap("cpu", 25 * MIB).apply()
        Cap("cuda").apply()
        self.assertEqual(len(self.cuda.fractions), 2)

    def test_a_job_that_reaches_the_cap_fails_alone_and_says_so(self):
        class OutOfMemoryError(RuntimeError):
            pass

        painter = Painter(self.cuda)
        cap = Cap("cuda", 3 * 2**30)
        jobs = Jobs(painter.run, tempfile.mkdtemp(), log=self.logged.append, memory=Memory("cuda", self.logged.append), explain=cap.explain)
        jobs.start()
        self.addCleanup(jobs.stop)

        def error(failure):
            with mock.patch.object(painter, "run", side_effect=failure), mock.patch.object(jobs, "_run", lambda job: painter.run(job)):
                return wait(jobs, jobs.submit("a/b", "image", params(), {})["id"])["error"]

        full = OutOfMemoryError("CUDA out of memory. Tried to allocate 2.60 GiB.")
        self.assertEqual(error(full), "OutOfMemoryError: CUDA out of memory. Tried to allocate 2.60 GiB.")
        cap.apply()
        self.assertEqual(
            error(full),
            "OutOfMemoryError: the job needs more GPU memory than the 3.0 GiB its pod keeps for it beside the language "
            "model: ask for a smaller one, such as fewer pixels or frames. (CUDA out of memory. Tried to allocate 2.60 GiB.)",
        )
        self.assertEqual(error(RuntimeError("no")), "RuntimeError: no")
        painter.loaded = True
        self.assertEqual(wait(jobs, jobs.submit("a/b", "image", params(), {})["id"])["state"], "succeeded")


if __name__ == "__main__":
    unittest.main()
