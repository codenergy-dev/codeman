"""Encodes outputs in decision 9's formats.

H.264 MP4, Opus and MP3 go through imageio-ffmpeg's FFmpeg, run as a separate process fed raw
frames or samples through a pipe (decision 17): its GPL binary is never loaded into this
process. WebP comes from Pillow and GLB from trimesh, in the adapters. Standard library only.
"""

import os
import subprocess
import threading

# FFmpeg may take this long after its input ends.
FINISH_SECONDS = 300
MAX_STDERR = 2000


class EncodeError(RuntimeError):
    pass


def ffmpeg_path():
    """imageio-ffmpeg's binary, from the wheel the family's lock installs."""
    import imageio_ffmpeg

    return imageio_ffmpeg.get_ffmpeg_exe()


def video_command(ffmpeg, width, height, fps, path):
    """H.264 in MP4 from raw RGB frames on standard input, with yuv420p for players."""
    return [
        ffmpeg, "-hide_banner", "-loglevel", "error", "-y",
        "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{width}x{height}", "-r", str(fps), "-i", "pipe:0",
        "-an", "-vf", "pad=ceil(iw/2)*2:ceil(ih/2)*2",
        "-c:v", "libx264", "-preset", "medium", "-crf", "20", "-pix_fmt", "yuv420p",
        "-movflags", "+faststart", "-f", "mp4", path,
    ]


def audio_command(ffmpeg, rate, channels, audio_format, path):
    """Opus in Ogg, or MP3, from raw 32-bit float samples, interleaved, on standard input."""
    if audio_format == "opus":
        codec = ["-c:a", "libopus", "-b:a", "128k", "-f", "ogg"]
    elif audio_format == "mp3":
        codec = ["-c:a", "libmp3lame", "-q:a", "2", "-f", "mp3"]
    else:
        raise ValueError(f"unknown audio format {audio_format}")
    return [
        ffmpeg, "-hide_banner", "-loglevel", "error", "-y",
        "-f", "f32le", "-ar", str(rate), "-ac", str(channels), "-i", "pipe:0",
        "-vn", *codec, path,
    ]


AUDIO = {"opus": (".opus", "audio/ogg"), "mp3": (".mp3", "audio/mpeg")}


def pipe(command, chunks, check=None):
    """Runs FFmpeg with `chunks` of bytes on its standard input.

    `check` is called between chunks, so a cancelled job stops the encoder. FFmpeg gets no
    environment but `PATH`, and no other file than its output.
    """
    process = subprocess.Popen(
        command,
        stdin=subprocess.PIPE,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.PIPE,
        env={"PATH": os.environ.get("PATH", "/usr/bin:/bin")},
        close_fds=True,
    )
    errors = []
    # Drained aside, so a talkative encoder never blocks on a full pipe.
    reader = threading.Thread(target=lambda: errors.append(process.stderr.read()), daemon=True)
    reader.start()
    try:
        try:
            for chunk in chunks:
                if check:
                    check()
                process.stdin.write(chunk)
        except BrokenPipeError:
            pass
        finally:
            try:
                process.stdin.close()
            except BrokenPipeError:
                pass
        process.wait(timeout=FINISH_SECONDS)
    except BaseException:
        process.kill()
        process.wait()
        raise
    finally:
        reader.join(FINISH_SECONDS)
        process.stderr.close()
    if process.returncode != 0:
        message = b"".join(errors).decode("utf-8", "replace").strip()[-MAX_STDERR:]
        raise EncodeError(f"FFmpeg exited with {process.returncode}: {message}")


def frames_in_chunks(frames, frame_bytes):
    """Splits raw frames into one chunk per frame."""
    view = memoryview(frames)
    for start in range(0, len(view), frame_bytes):
        yield view[start : start + frame_bytes]


def samples_in_chunks(samples, chunk=1 << 20):
    view = memoryview(samples)
    for start in range(0, len(view), chunk):
        yield view[start : start + chunk]
