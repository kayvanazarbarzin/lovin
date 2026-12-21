"""Lavin STT runner (T-517, ADR-010): Persian speech to text with faster-whisper, no network.

The AI gateway hands jobs over as directories under STT_JOBS_DIR: `audio.wav` (PCM16, mono,
16 kHz), then `job.json`. The runner takes a job by creating `taken` exclusively, transcribes it
and writes `result.json` atomically. One job at a time, oldest first; the model is loaded once from
STT_MODEL_DIR (mounted read-only, never downloaded here). Logs carry no audio or text.

Decoding keeps faster-whisper's temperature fallback: a segment whose beam-search text looks wrong
(repetitive or unlikely) is decoded again by sampling. The sampler is seeded before every job
(T-590), so the same audio always gives the same text, here and in the CI WER check.
"""
import json
import math
import os
import sys
import time
import types
import wave
from pathlib import Path

import ctranslate2
import numpy as np

# faster-whisper imports PyAV (which bundles linked FFmpeg libraries) only to decode files. The
# runner hands it samples, so PyAV is not installed and an empty module satisfies the import.
sys.modules.setdefault('av', types.ModuleType('av'))
from faster_whisper import WhisperModel  # noqa: E402

JOBS = Path(os.environ.get('STT_JOBS_DIR', '/jobs'))
MODEL_DIR = os.environ.get('STT_MODEL_DIR', '/model')
MODEL_NAME = os.environ.get('STT_MODEL_NAME', 'stt-model')
THREADS = int(os.environ.get('STT_THREADS', '4'))
# T-544: the GPU image sets cuda/float16; the CPU image keeps cpu/int8.
DEVICE = os.environ.get('STT_DEVICE', 'cpu')
COMPUTE_TYPE = os.environ.get('STT_COMPUTE_TYPE', 'int8')
# T-532: the voice bot waits on every turn, so it scans more often (STT_POLL_SECONDS=0.02).
POLL_SECONDS = float(os.environ.get('STT_POLL_SECONDS', '0.25'))
SAMPLING_SEED = 1


class BadAudio(Exception):
    pass


def log(level: str, msg: str, **fields):
    print(json.dumps({'level': level, 'msg': msg, **fields}), flush=True)


def read_samples(path: Path) -> np.ndarray:
    try:
        with wave.open(str(path), 'rb') as audio:
            shape = (audio.getnchannels(), audio.getsampwidth(), audio.getframerate())
            frames = audio.readframes(audio.getnframes())
    except (wave.Error, EOFError) as error:
        raise BadAudio() from error
    if shape != (1, 2, 16000) or not frames:
        raise BadAudio()
    return np.frombuffer(frames, dtype='<i2').astype(np.float32) / 32768.0


def transcribe(model: WhisperModel, samples: np.ndarray) -> list:
    """Segments in order; a start never goes before the previous end, so times only grow."""
    ctranslate2.set_random_seed(SAMPLING_SEED)
    segments, _ = model.transcribe(samples, language='fa', beam_size=5)
    result, previous_end = [], 0.0
    for segment in segments:
        text = segment.text.strip()
        if not text:
            continue
        start = max(round(segment.start, 2), previous_end)
        end = max(round(segment.end, 2), start)
        confidence = min(1.0, max(0.0, math.exp(segment.avg_logprob)))
        result.append({'start': start, 'end': end, 'text': text, 'confidence': round(confidence, 3)})
        previous_end = end
    return result


def pending() -> list:
    """Handed-over jobs not taken yet, oldest first."""
    jobs = []
    for job in JOBS.iterdir() if JOBS.is_dir() else []:
        try:
            if not (job / 'taken').exists():
                jobs.append(((job / 'job.json').stat().st_mtime, job))
        except FileNotFoundError:
            continue  # not handed over yet, or removed by the gateway meanwhile
    return [job for _, job in sorted(jobs)]


def take(job: Path) -> bool:
    try:
        (job / 'taken').open('x').close()
        return True
    except OSError:
        return False


def run(model: WhisperModel, job: Path):
    started = time.perf_counter()
    try:
        segments = transcribe(model, read_samples(job / 'audio.wav'))
        result = {'ok': True, 'model': MODEL_NAME, 'segments': segments}
    except BadAudio:
        result = {'ok': False, 'error': 'STT_BAD_AUDIO'}
    except Exception as error:  # one bad job must not stop the runner
        log('error', 'stt.job_failed', error=type(error).__name__)
        result = {'ok': False, 'error': 'STT_FAILED'}
    try:
        partial = job / 'result.json.part'
        partial.write_text(json.dumps(result, ensure_ascii=False), encoding='utf-8')
        os.replace(partial, job / 'result.json')
    except FileNotFoundError:
        pass  # the gateway gave up on this job and removed its directory
    log('info', 'stt.job_done', ok=result['ok'], seconds=round(time.perf_counter() - started, 1))


def main():
    model = WhisperModel(MODEL_DIR, device=DEVICE, compute_type=COMPUTE_TYPE, cpu_threads=THREADS)
    log('info', 'stt.ready', model=MODEL_NAME, device=DEVICE, compute_type=COMPUTE_TYPE)
    while True:
        for job in pending():
            if take(job):
                run(model, job)
                break  # scan again, so the oldest job always goes next
        else:
            time.sleep(POLL_SECONDS)


if __name__ == '__main__':
    main()
