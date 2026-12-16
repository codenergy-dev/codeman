"""The GPU's memory, as PyTorch counts it: each job's peaks, and what is left once it ends.

torch is never imported here: only a model's load does. A process without it, or whose CUDA has
not started, holds nothing on the GPU, and its peaks start at 0.
"""

import gc
import sys


def _cuda(device):
    """`torch.cuda` once a load started it on a GPU, else None."""
    torch = sys.modules.get("torch") if device == "cuda" else None
    return torch.cuda if torch is not None and torch.cuda.is_initialized() else None


def free(device):
    """Gives the GPU back what PyTorch keeps for reuse, once nothing refers to it."""
    gc.collect()
    cuda = _cuda(device)
    if cuda is not None:
        cuda.empty_cache()


class Memory:
    """Measures the job that runs, one at a time. Nothing here ever fails a job."""

    def __init__(self, device, log):
        self._device = device
        self._log = log

    def start(self):
        """Before a job, its model's load included: the peaks restart from what is in use."""
        self._try("reset the peaks of", lambda cuda: cuda.reset_peak_memory_stats())

    def end(self):
        """After a job: its peaks of allocated and of reserved memory, in bytes, or None.

        Then releases PyTorch's cache: the family's process stays up beside the other services,
        which cannot use what it keeps.
        """
        peaks = self._try("read the peaks of", lambda cuda: (cuda.max_memory_allocated(), cuda.max_memory_reserved()))
        self._try("release", lambda cuda: free(self._device))
        return peaks or (None, None)

    def _try(self, what, action):
        try:
            cuda = _cuda(self._device)
            return None if cuda is None else action(cuda)
        except Exception as failure:  # noqa: BLE001 - a measure, not the job
            self._log(f"could not {what} the GPU's memory: {type(failure).__name__}: {failure}")
            return None
