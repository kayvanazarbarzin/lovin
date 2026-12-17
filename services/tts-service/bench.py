"""TTS PoC measurement (T-532): every voice and speaker reads the bot's sample answers.

  python -I bench.py <out>    writes <voice>-<speaker>-<n>-{8k,22k}.wav for listening and
                              bench.json (per voice and speaker: synthesis ms p50/p95, real-time
                              factor); voices from TTS_MODEL_DIR, threads TTS_THREADS
"""
import json
import os
import sys
import time
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))  # `python -I` leaves this folder out
from runner import load_voices, write_wav
from voice import to_pcm16

ANSWERS = [
    'سلام، به مرکز تماس خوش آمدید. پاسخ این تماس خودکار است؛ برای صحبت با کارشناس، صفر را بزنید.',
    'پرونده شما در حال بررسی است و کارشناس تا فردا با شما تماس می‌گیرد.',
    'درخواست تماس برگشتی شما ثبت شد. شماره پیگیری ۴۵۲۷ است.',
    'چند لحظه صبر کنید، شما را به کارشناس وصل می‌کنم.',
    'متوجه نشدم؛ لطفاً دوباره بگویید.',
    'پرونده‌ای با این شماره پیدا نکردم. می‌خواهید پرونده جدیدی ثبت کنم؟',
]


def measure(voice, speaker, out: Path) -> dict:
    voice.speak(ANSWERS[0], speaker)  # warm-up, not counted
    times, audio_seconds = [], 0.0
    for number, text in enumerate(ANSWERS, start=1):
        started = time.perf_counter()
        samples = voice.speak(text, speaker)
        times.append((time.perf_counter() - started) * 1000)
        audio_seconds += len(samples) / voice.rate
        stem = f'{voice.name}-{speaker or "default"}-{number}'
        write_wav(out / f'{stem}-8k.wav', to_pcm16(samples, voice.rate, 8000), 8000)
        write_wav(out / f'{stem}-22k.wav', to_pcm16(samples, voice.rate, voice.rate), voice.rate)
    return {
        'voice': voice.name,
        'speaker': speaker,
        'p50_ms': round(float(np.percentile(times, 50))),
        'p95_ms': round(float(np.percentile(times, 95))),
        'real_time_factor': round(sum(times) / 1000 / audio_seconds, 3),
    }


def main(out: Path):
    out.mkdir(parents=True, exist_ok=True)
    rows = []
    for voice in load_voices().values():
        for speaker in sorted(voice.speakers) or [None]:
            rows.append(measure(voice, speaker, out))
            print(json.dumps(rows[-1]), flush=True)
    report = {'threads': int(os.environ.get('TTS_THREADS', '2')), 'answers': ANSWERS, 'rows': rows}
    (out / 'bench.json').write_text(json.dumps(report, ensure_ascii=False, indent=1), encoding='utf-8')


if __name__ == '__main__':
    if len(sys.argv) != 2:
        raise SystemExit(__doc__)
    main(Path(sys.argv[1]))
