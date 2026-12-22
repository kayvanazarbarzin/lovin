"""Lavin TTS runner (T-532, ADR-014): Persian text to speech with VITS voices on CPU, no network.

Jobs arrive as directories under TTS_JOBS_DIR holding `job.json`
`{"text": str, "voice": str, "speaker": str?, "rate": 8000|16000|22050}`. The runner takes a job by
creating `taken` exclusively, writes `audio.wav` (PCM16 mono at `rate`), then `result.json`
atomically. Voices are the subdirectories of TTS_MODEL_DIR (mounted read-only, never downloaded
here) with `model.onnx` + `model.onnx.json`; all load once at start. Logs carry no text or audio.

The voices draw noise (`noise_scale`, `noise_w`) from onnxruntime's random operators, which take
their seed once, when a session is made. It is fixed before the voices load (T-598), so a fresh
runner gives the same audio for the same jobs in the same order, here and in the CI CER check.
"""
import json
import os
import sys
import time
import wave
from pathlib import Path

import onnxruntime

sys.path.insert(0, str(Path(__file__).resolve().parent))  # `python -I` leaves this folder out
from voice import BadText, Voice, to_pcm16

JOBS = Path(os.environ.get('TTS_JOBS_DIR', '/jobs'))
MODEL_DIR = Path(os.environ.get('TTS_MODEL_DIR', '/model'))
THREADS = int(os.environ.get('TTS_THREADS', '2'))
# A live call waits on every sentence, so the idle scan is short; a directory listing is cheap.
POLL_SECONDS = float(os.environ.get('TTS_POLL_SECONDS', '0.02'))
MAX_TEXT = 1000
SYNTHESIS_SEED = 1
RATES = (8000, 16000, 22050)


def log(level: str, msg: str, **fields):
    print(json.dumps({'level': level, 'msg': msg, **fields}), flush=True)


def load_voices() -> dict:
    folders = sorted(path for path in MODEL_DIR.iterdir() if (path / 'model.onnx').is_file())
    onnxruntime.set_seed(SYNTHESIS_SEED)
    return {folder.name: Voice(folder, THREADS) for folder in folders}


def read_job(job: Path, voices: dict) -> dict:
    try:
        request = json.loads((job / 'job.json').read_text(encoding='utf-8'))
    except (OSError, ValueError) as error:
        raise BadText() from error
    text, speaker = request.get('text'), request.get('speaker')
    if not isinstance(text, str) or not text.strip() or len(text) > MAX_TEXT:
        raise BadText()
    if request.get('voice') not in voices or request.get('rate') not in RATES:
        raise BadText()
    if speaker is not None and not isinstance(speaker, str):
        raise BadText()
    return {**request, 'voice': voices[request['voice']]}


def write_wav(path: Path, pcm: bytes, rate: int):
    with wave.open(str(path), 'wb') as out:
        out.setnchannels(1)
        out.setsampwidth(2)
        out.setframerate(rate)
        out.writeframes(pcm)


def synthesize(job: Path, voices: dict) -> dict:
    request = read_job(job, voices)
    voice, rate = request['voice'], request['rate']
    pcm = to_pcm16(voice.speak(request['text'], request.get('speaker')), voice.rate, rate)
    write_wav(job / 'audio.wav', pcm, rate)
    return {'ok': True, 'voice': voice.name, 'audio_ms': round(len(pcm) / 2 / rate * 1000)}


def pending() -> list:
    """Handed-over jobs not taken yet, oldest first."""
    jobs = []
    for job in JOBS.iterdir() if JOBS.is_dir() else []:
        try:
            if not (job / 'taken').exists():
                jobs.append(((job / 'job.json').stat().st_mtime, job))
        except FileNotFoundError:
            continue  # not handed over yet, or removed by its writer meanwhile
    return [job for _, job in sorted(jobs)]


def take(job: Path) -> bool:
    try:
        (job / 'taken').open('x').close()
        return True
    except OSError:
        return False


def run(voices: dict, job: Path):
    started = time.perf_counter()
    try:
        result = synthesize(job, voices)
    except BadText:
        result = {'ok': False, 'error': 'TTS_BAD_JOB'}
    except Exception as error:  # one bad job must not stop the runner
        log('error', 'tts.job_failed', error=type(error).__name__)
        result = {'ok': False, 'error': 'TTS_FAILED'}
    elapsed = round((time.perf_counter() - started) * 1000)
    try:
        partial = job / 'result.json.part'
        partial.write_text(json.dumps({**result, 'synthesis_ms': elapsed}), encoding='utf-8')
        os.replace(partial, job / 'result.json')
    except FileNotFoundError:
        pass  # the writer gave up on this job and removed its directory
    log('info', 'tts.job_done', ok=result['ok'], ms=elapsed)


def main():
    voices = load_voices()
    log('info', 'tts.ready', voices=sorted(voices), threads=THREADS)
    while True:
        for job in pending():
            if take(job):
                run(voices, job)
                break  # scan again, so the oldest job always goes next
        else:
            time.sleep(POLL_SECONDS)


if __name__ == '__main__':
    main()
