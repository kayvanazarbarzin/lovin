"""Persian text to PCM samples with a VITS voice in the Piper ONNX layout (T-532, ADR-014).

Phonemes come from the espeak-ng program (GPL-3.0), started as a separate process with the text on
stdin; Lavin code never links it. The ids follow Piper's convention: `^ _ p _ p _ … $`, NFD code
points, two-letter vowel clusters first, one sentence per model run.
"""
import json
import re
import subprocess
import unicodedata
from pathlib import Path

import numpy as np
import onnxruntime

DIGITS = str.maketrans('۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩', '01234567890123456789')
PUNCTUATION = str.maketrans({'،': ',', '؛': ';', '؟': '?', '«': ' ', '»': ' '})
CLAUSE = re.compile(r'[^.,;:!?]+[.,;:!?]*')
LANGUAGE_SWITCH = re.compile(r'\([a-z-]+\)')  # espeak-ng marks words read in another language
SENTENCE_END = '.!?'


class BadText(Exception):
    pass


class Voice:
    def __init__(self, directory: Path, threads: int):
        config = json.loads((directory / 'model.onnx.json').read_text(encoding='utf-8'))
        options = onnxruntime.SessionOptions()
        options.intra_op_num_threads = threads
        self.session = onnxruntime.InferenceSession(
            str(directory / 'model.onnx'), options, providers=['CPUExecutionProvider'])
        self.name = directory.name
        self.rate = config['audio']['sample_rate']
        self.language = config['espeak']['voice']
        self.ids = config['phoneme_id_map']
        self.speakers = config.get('speaker_id_map') or {}
        self.default_speaker = config.get('default_speaker_id', 0)
        inference = config.get('inference', {})
        self.scales = np.array([inference.get('noise_scale', 0.667),
                                inference.get('length_scale', 1.0),
                                inference.get('noise_w', 0.8)], dtype=np.float32)

    def speak(self, text: str, speaker: str | None) -> np.ndarray:
        """Float samples at `self.rate` for the whole text, one model run per sentence."""
        if speaker is not None and speaker not in self.speakers:
            raise BadText()
        sid = self.speakers[speaker] if speaker is not None else self.default_speaker
        parts = [self.run(self.phoneme_ids(sentence), sid) for sentence in self.sentences(text)]
        if not parts:
            raise BadText()
        return np.concatenate(parts)

    def sentences(self, text: str) -> list:
        """Piper-style phoneme sentences: each clause's IPA followed by its punctuation."""
        clean = unicodedata.normalize('NFC', text).translate(DIGITS).translate(PUNCTUATION)
        clean = ' '.join(clean.split())  # a line break is not a clause end for espeak-ng
        clauses = [part.strip() for part in CLAUSE.findall(clean) if part.strip(' .,;:!?')]
        lines = espeak(self.language, '\n'.join(clauses))
        if len(lines) != len(clauses):  # espeak-ng split differently: keep the words, drop marks
            return [' '.join(lines)] if lines else []
        result, current = [], ''
        for line, clause in zip(lines, clauses):
            mark = clause[-1] if clause[-1] in '.,;:!?' else ''
            current += line + mark
            if mark and mark in SENTENCE_END:
                result.append(current)
                current = ''
            else:
                current += ' '
        return result + ([current.strip()] if current.strip() else [])

    def phoneme_ids(self, phonemes: str) -> list:
        letters = list(unicodedata.normalize('NFD', phonemes))
        ids, index = [*self.ids['^'], *self.ids['_']], 0
        while index < len(letters):
            pair = ''.join(letters[index:index + 2])
            key = pair if len(pair) == 2 and pair in self.ids else letters[index]
            index += len(key)
            if key in self.ids:
                ids += [*self.ids[key], *self.ids['_']]
        return ids + self.ids['$']

    def run(self, ids: list, sid: int) -> np.ndarray:
        inputs = {
            'input': np.array([ids], dtype=np.int64),
            'input_lengths': np.array([len(ids)], dtype=np.int64),
            'scales': self.scales,
        }
        if len(self.speakers) > 1:
            inputs['sid'] = np.array([sid], dtype=np.int64)
        return self.session.run(None, inputs)[0].reshape(-1)


def espeak(language: str, text: str) -> list:
    """IPA lines from espeak-ng, one per clause (it splits at the same marks)."""
    done = subprocess.run(
        ['espeak-ng', '-q', '-b', '1', '--ipa', '-v', language, '--stdin'],
        input=text.encode('utf-8'), capture_output=True, timeout=10, check=True)
    lines = done.stdout.decode('utf-8').splitlines()
    return [LANGUAGE_SWITCH.sub('', line).strip() for line in lines if line.strip()]


def to_pcm16(samples: np.ndarray, source_rate: int, target_rate: int) -> bytes:
    """Peak-normalised PCM16 at `target_rate` (FFT resampling of the whole clip)."""
    if target_rate != source_rate:
        length = max(1, round(len(samples) * target_rate / source_rate))
        spectrum = np.fft.rfft(samples)[: length // 2 + 1]
        samples = np.fft.irfft(spectrum, length) * (length / len(samples))
    peak = max(0.01, float(np.max(np.abs(samples))))
    return (np.clip(samples * (0.89 / peak), -1.0, 1.0) * 32767).astype('<i2').tobytes()
