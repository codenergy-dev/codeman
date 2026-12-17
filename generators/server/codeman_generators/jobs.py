"""Jobs: submitted, run one at a time in submission order, polled, then fetched and deleted.

Standard library only. A job's output is a file in the server's own directory, named after the
job's random ID; no request names a path.
"""

import collections
import hashlib
import os
import secrets
import sys
import threading
import time
import traceback

QUEUED, RUNNING, SUCCEEDED, FAILED, CANCELLED = "queued", "running", "succeeded", "failed", "cancelled"
FINISHED = frozenset((SUCCEEDED, FAILED, CANCELLED))

# Jobs waiting at most: the gateway keeps its own queue per service (plan step 9).
MAX_QUEUED = 8
# A finished job, and its output, is kept this long unless deleted first.
KEEP_SECONDS = 3600
# What a failed job's error may hold.
MAX_ERROR = 500


class Busy(Exception):
    """The queue is full."""


class Cancelled(Exception):
    """The job was cancelled, or ran past its timeout."""


class Refused(ValueError):
    """The job's input is refused before its model runs on it: the model stays as it was."""


class Output:
    """A job's result: its file, media type and metadata (width, seconds, vertices...)."""

    def __init__(self, path, media_type, metadata=None):
        self.path = path
        self.media_type = media_type
        self.metadata = dict(metadata or {})


class Job:
    def __init__(self, model, task, params, inputs, clock):
        self.id = secrets.token_hex(16)
        self.model = model
        self.task = task
        self.params = params
        self.inputs = inputs
        self.state = QUEUED
        self.error = None
        self.output = None
        self.size = None
        self.sha256 = None
        self.steps = None
        self.created_at = clock()
        self.started_at = None
        self.finished_at = None
        # Seconds its model took to load, when this job loaded it: the live checks measure it.
        self.load_seconds = None
        # PyTorch's peaks on the GPU during the job, its model's load included, once it ended.
        self.gpu_allocated_peak_bytes = None
        self.gpu_reserved_peak_bytes = None
        self._clock = clock
        self._cancel = threading.Event()
        self._timed_out = False
        self.output_base = None

    def progress(self, step, steps):
        """Records the step a pipeline finished, and stops the job when cancelled or late.

        Adapters call it between steps; it raises `Cancelled` to stop the pipeline.
        """
        self.steps = (step, steps)
        self.check()

    def check(self):
        if self._cancel.is_set():
            raise Cancelled("cancelled")
        if self.started_at is not None and self._clock() - self.started_at > self.params["timeout"]:
            self._timed_out = True
            raise Cancelled(f"ran past its timeout of {self.params['timeout']} seconds")

    def output_path(self, extension):
        """The path of this job's output file, with `extension` such as `.webp`."""
        return f"{self.output_base}{extension}"

    def describe(self):
        return {
            "id": self.id,
            "model": self.model,
            "task": self.task,
            "state": self.state,
            "created_at": _iso(self.created_at),
            "started_at": _iso(self.started_at),
            "finished_at": _iso(self.finished_at),
            "progress": {"step": self.steps[0], "steps": self.steps[1]} if self.steps else None,
            "error": self.error,
            "load_seconds": self.load_seconds,
            "gpu_allocated_peak_bytes": self.gpu_allocated_peak_bytes,
            "gpu_reserved_peak_bytes": self.gpu_reserved_peak_bytes,
            "output": (
                {
                    "media_type": self.output.media_type,
                    "bytes": self.size,
                    "sha256": self.sha256,
                    **self.output.metadata,
                }
                if self.output
                else None
            ),
        }


def _iso(seconds):
    if seconds is None:
        return None
    return time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime(seconds)) + f".{int(seconds * 1000) % 1000:03d}Z"


class Jobs:
    """The server's jobs, and the one worker thread that runs them.

    `run(job)` loads the job's model if needed, generates, writes the output under
    `job.output_base` and returns an `Output`. `outputs` is a directory the server owns.
    `memory` measures each job's GPU memory (`gpu.Memory`). `prepare(model)` runs before a job's
    model loads, to unload the others; `unload(model)` after a job that failed or was cancelled
    once its model was at work, which may have left a part of it on the GPU. `explain(failure)`
    words a job's failure, or gives None.
    """

    def __init__(self, run, outputs, max_queued=MAX_QUEUED, keep_seconds=KEEP_SECONDS, clock=time.time, log=None, memory=None, prepare=None, unload=None, explain=None):
        self._run = run
        self._outputs = os.path.realpath(outputs)
        self._max_queued = max_queued
        self._keep = keep_seconds
        self._clock = clock
        self._log = log or (lambda line: print(line, file=sys.stderr, flush=True))
        self._memory = memory
        self._prepare = prepare
        self._unload = unload
        self._explain = explain or (lambda failure: None)
        self._jobs = {}
        self._queue = collections.deque()
        self._changed = threading.Condition()
        # Held while a job runs, and while models are unloaded.
        self.running = threading.Lock()
        self._stopping = False
        self._worker = threading.Thread(target=self._work, name="jobs", daemon=True)

    def start(self):
        self._worker.start()

    def stop(self, wait=5.0):
        """Cancels every job and stops the worker; outputs stay until `remove_outputs`."""
        with self._changed:
            self._stopping = True
            for job in self._jobs.values():
                job._cancel.set()
            self._changed.notify_all()
        if self._worker.is_alive():
            self._worker.join(wait)

    def submit(self, model, task, params, inputs):
        with self._changed:
            self._expire()
            if self._stopping:
                raise Busy("the server is stopping")
            if len(self._queue) >= self._max_queued:
                raise Busy(f"{len(self._queue)} jobs are already waiting")
            job = Job(model, task, params, inputs, self._clock)
            job.output_base = os.path.join(self._outputs, job.id)
            self._jobs[job.id] = job
            self._queue.append(job)
            self._changed.notify_all()
            return job.describe()

    def describe(self, job_id):
        with self._changed:
            self._expire()
            job = self._jobs.get(job_id)
            return job.describe() if job else None

    def output(self, job_id):
        """The output's path and media type, when the job succeeded; else its state or None."""
        with self._changed:
            job = self._jobs.get(job_id)
            if job is None:
                return None
            if job.state != SUCCEEDED:
                return job.state
            return job.output.path, job.output.media_type, job.size

    def delete(self, job_id):
        """Cancels the job if it has not finished, and deletes it and its output."""
        with self._changed:
            job = self._jobs.get(job_id)
            if job is None:
                return False
            job._cancel.set()
            if job.state == QUEUED:
                self._queue.remove(job)
                self._finish(job, CANCELLED, None)
            if job.state in FINISHED:
                self._forget(job)
            # A running job is forgotten when it stops.
            return True

    def counts(self):
        with self._changed:
            running = sum(1 for job in self._jobs.values() if job.state == RUNNING)
            return {"queued": len(self._queue), "running": running}

    def remove_outputs(self):
        with self._changed:
            for job in list(self._jobs.values()):
                self._remove_files(job)

    def _work(self):
        while True:
            with self._changed:
                while not self._queue and not self._stopping:
                    self._changed.wait()
                if self._stopping:
                    return
                job = self._queue.popleft()
            with self.running:
                with self._changed:
                    if job.state != QUEUED:
                        continue
                    job.state = RUNNING
                    job.started_at = self._clock()
                result, error, state, touched = None, None, SUCCEEDED, False
                if self._memory:
                    self._memory.start()
                try:
                    job.check()
                    if self._prepare:
                        self._prepare(job.model)
                        # Again: the job's peaks do not count the model unloaded for it.
                        if self._memory:
                            self._memory.start()
                    touched = True
                    result = self._run(job)
                    self._check_output(job, result)
                except Cancelled as stop:
                    state = FAILED if job._timed_out else CANCELLED
                    error = f"The job {stop}." if job._timed_out else None
                except Refused as refusal:
                    state, touched = FAILED, False
                    error = f"ValueError: {refusal}"[:MAX_ERROR]
                except Exception as failure:  # noqa: BLE001 - any failure ends the job, not the server
                    state = FAILED
                    error = (self._explain(failure) or f"{type(failure).__name__}: {failure}")[:MAX_ERROR]
                    self._log(f"job {job.id} failed:\n{traceback.format_exc()}")
                size = sha256 = None
                if state == SUCCEEDED:
                    size, sha256 = _digest(result.path)
                # Once the job's error is gone, whose frames hold its tensors.
                peaks = self._memory.end() if self._memory else (None, None)
                if touched and state != SUCCEEDED:
                    self._unload_after(job)
            with self._changed:
                job.size, job.sha256 = size, sha256
                job.gpu_allocated_peak_bytes, job.gpu_reserved_peak_bytes = peaks
                self._finish(job, state, error, result if state == SUCCEEDED else None)
                if job._cancel.is_set():
                    self._forget(job)
                self._log(
                    f"job {job.id} {job.task} on {job.model}: {job.state} in {job.finished_at - job.started_at:.1f} s"
                )

    def _unload_after(self, job):
        """Unloads the model of a job that failed or was cancelled; the job ends as it did."""
        if not self._unload:
            return
        try:
            self._unload(job.model)
        except Exception as failure:  # noqa: BLE001 - the job's own end stands
            self._log(f"could not unload {job.model} after job {job.id}: {type(failure).__name__}: {failure}")

    def _check_output(self, job, output):
        if not isinstance(output, Output):
            raise TypeError("the adapter returned no output")
        path = os.path.realpath(output.path)
        if os.path.dirname(path) != self._outputs or not os.path.basename(path).startswith(job.id + "."):
            raise ValueError("the adapter wrote its output outside the job's file")
        if not os.path.isfile(path):
            raise ValueError("the adapter wrote no output")
        output.path = path

    def _finish(self, job, state, error, output=None):
        job.state = state
        job.error = error
        job.output = output
        job.finished_at = self._clock()
        job.inputs = {}
        if state != SUCCEEDED:
            self._remove_files(job)

    def _forget(self, job):
        self._jobs.pop(job.id, None)
        self._remove_files(job)

    def _remove_files(self, job):
        for name in os.listdir(self._outputs):
            if name.startswith(job.id + "."):
                try:
                    os.remove(os.path.join(self._outputs, name))
                except FileNotFoundError:
                    pass

    def _expire(self):
        now = self._clock()
        for job in list(self._jobs.values()):
            if job.state in FINISHED and now - job.finished_at > self._keep:
                self._forget(job)


def _digest(path):
    sha = hashlib.sha256()
    size = 0
    with open(path, "rb") as file:
        for block in iter(lambda: file.read(1 << 20), b""):
            sha.update(block)
            size += len(block)
    return size, sha.hexdigest()
