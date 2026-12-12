"""T-517 measurement: WER / CER and real-time factor of faster-whisper on Persian speech (docs/poc/stt-fa.md).

Runs outside the repo in its own venv (`pip install faster-whisper==1.2.1`); not a repo dependency.

Usage: python -I measure.py <data dir with test.tsv and test/> <model> <count> <threads> <out.json>
Reads FLEURS fa_ir rows (id, file, raw transcription, ...), takes the first <count> files in name
order, transcribes each with language=fa, beam 5, int8 on CPU, and compares with the reference
after Persian normalisation (ی/ک, diacritics, digits, punctuation, ZWNJ).
"""
import json
import re
import sys
import time
from pathlib import Path

import av
import numpy as np
from faster_whisper import WhisperModel

DIACRITICS = re.compile('[ً-ْٰـ]')
PUNCT = re.compile(r'[،؛؟٫٬۔!"#$%&\'()*+,\-./:;<=>?@\[\\\]^_`{|}~«»…“”‘’–—]')
DIGITS = str.maketrans('۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩', '01234567890123456789')


def normalise(text: str) -> str:
    text = text.replace('ي', 'ی').replace('ى', 'ی').replace('ك', 'ک').replace('ة', 'ه')
    text = text.replace('أ', 'ا').replace('إ', 'ا').replace('ؤ', 'و')
    text = DIACRITICS.sub('', text).translate(DIGITS)
    text = PUNCT.sub(' ', text).replace('‌', ' ').lower()
    return ' '.join(text.split())


def distance(reference: list, hypothesis: list) -> int:
    previous = list(range(len(hypothesis) + 1))
    for i, ref in enumerate(reference, 1):
        current = [i]
        for j, hyp in enumerate(hypothesis, 1):
            current.append(min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + (ref != hyp)))
        previous = current
    return previous[-1]


def decode(path: Path) -> np.ndarray:
    """16 kHz mono float32; faster-whisper's decode_audio passes an argument av 19 removed."""
    resampler = av.AudioResampler(format='s16', layout='mono', rate=16000)
    chunks = []
    with av.open(str(path)) as container:
        for frame in container.decode(audio=0):
            chunks.extend(out.to_ndarray() for out in resampler.resample(frame))
    chunks.extend(out.to_ndarray() for out in resampler.resample(None))
    return np.concatenate(chunks, axis=1).flatten().astype(np.float32) / 32768.0


def rows(data: Path, count: int):
    seen = {}
    for line in (data / 'test.tsv').read_text(encoding='utf-8').splitlines():
        parts = line.split('\t')
        if len(parts) >= 3 and parts[1] not in seen:
            seen[parts[1]] = parts[2]
    files = sorted(name for name in seen if (data / 'test' / name).exists())
    return [(data / 'test' / name, seen[name]) for name in files[:count]]


def main():
    data, model_name, count, threads, out = sys.argv[1:6]
    model = WhisperModel(model_name, device='cpu', compute_type='int8', cpu_threads=int(threads))
    totals = {'words': 0, 'word_errors': 0, 'chars': 0, 'char_errors': 0, 'audio': 0.0, 'busy': 0.0}
    samples = []
    for path, reference in rows(Path(data), int(count)):
        audio = decode(path)
        started = time.perf_counter()
        segments, _ = model.transcribe(audio, language='fa', beam_size=5)
        hypothesis = ' '.join(segment.text for segment in segments)
        totals['busy'] += time.perf_counter() - started
        totals['audio'] += len(audio) / 16000
        ref, hyp = normalise(reference), normalise(hypothesis)
        totals['words'] += len(ref.split())
        totals['word_errors'] += distance(ref.split(), hyp.split())
        ref_chars, hyp_chars = ref.replace(' ', ''), hyp.replace(' ', '')
        totals['chars'] += len(ref_chars)
        totals['char_errors'] += distance(list(ref_chars), list(hyp_chars))
        if len(samples) < 5:
            samples.append({'reference': ref, 'hypothesis': hyp})
    result = {
        'model': model_name,
        'utterances': int(count),
        'threads': int(threads),
        'audio_seconds': round(totals['audio'], 1),
        'wer': round(totals['word_errors'] / totals['words'], 4),
        'cer': round(totals['char_errors'] / totals['chars'], 4),
        'rtf': round(totals['busy'] / totals['audio'], 3),
        'samples': samples,
    }
    Path(out).write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps({k: v for k, v in result.items() if k != 'samples'}))


if __name__ == '__main__':
    main()
