"""Fetches the STT model and the Persian sample set once, with network (T-517). Standard library only.

  python fetch.py model <dest>          the pinned model revision; every file checked by sha256
  python fetch.py samples <dest> <n>    the first <n> FLEURS fa_ir test utterances (file-name
                                        order) as PCM16 mono 16 kHz WAV, plus samples.tsv
                                        (file, reference transcription)

The runner itself never downloads (ADR-010). FLEURS (google/fleurs, CC-BY-4.0) is test data only
and is not shipped. Model attribution: NOTICE.
"""
import hashlib
import io
import shutil
import struct
import sys
import tarfile
import urllib.request
import wave
from pathlib import Path

import numpy as np

MODEL_REPO = 'MohammadBeigi/faster-whisper-large-v3-turbo-persian-int8'
MODEL_REVISION = 'a965a9c36c1d65eedc5d51e14dac7bc14042e02e'
MODEL_FILES = {
    'config.json': 'b0253ea6c0d3bea6b1e19e91a02acfd3b53f4467362efcb5a3e6b16c9b3a9b7e',
    'preprocessor_config.json': '7ccc62c6f2765af1f3b46c00c9b5894426835a05021c8b9c01eecb6dfb542711',
    'tokenizer.json': '826d9a9e02130598d138f73598bc96821d9e05b0ef7e99f03fe9a4bcedaf6c77',
    'vocabulary.json': 'c69260f2ab26d659b7c398f9a2b2b48ed0df16c3b47d7326782fd9cba71690c1',
    'model.bin': '25747b0e013cf40937937461ff6ac3f876ee39b29c33ecb4930976bf039d995c',
}
FLEURS_REVISION = '70bb2e84b976b7e960aa89f1c648e09c59f894dd'
FLEURS_FILES = {
    'data/fa_ir/test.tsv': '2f96b4df444a63964e689db45ce9445c9759b41578d010a5f758dbd29b004579',
    'data/fa_ir/audio/test.tar.gz': 'f787ae225da693ed28c734c18aac1932c0f271473c3fb49a98db5e9b222fa11d',
}


def file_sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open('rb') as source:
        while chunk := source.read(1 << 20):
            digest.update(chunk)
    return digest.hexdigest()


def download(url: str, target: Path, sha256: str):
    """Streams `url` to `target` and refuses it unless its sha256 matches; a good copy is kept."""
    if target.exists() and file_sha256(target) == sha256:
        return
    digest = hashlib.sha256()
    partial = target.with_name(target.name + '.part')
    with urllib.request.urlopen(url, timeout=60) as response, partial.open('wb') as out:
        while chunk := response.read(1 << 20):
            digest.update(chunk)
            out.write(chunk)
    if digest.hexdigest() != sha256:
        partial.unlink()
        raise SystemExit(f'sha256 mismatch: {url}')
    partial.replace(target)


def fetch_model(dest: Path):
    dest.mkdir(parents=True, exist_ok=True)
    for name, sha256 in MODEL_FILES.items():
        url = f'https://huggingface.co/{MODEL_REPO}/resolve/{MODEL_REVISION}/{name}'
        download(url, dest / name, sha256)
        print(f'model: {name} ok', flush=True)


def pcm16(data: bytes) -> np.ndarray:
    """Mono 16 kHz int16 samples from a FLEURS WAV (PCM16 or 32-bit float)."""
    fmt, samples, offset = None, None, 12
    while offset + 8 <= len(data):
        kind, size = data[offset:offset + 4], int.from_bytes(data[offset + 4:offset + 8], 'little')
        body = data[offset + 8:offset + 8 + size]
        if kind == b'fmt ':
            fmt = struct.unpack('<HHI', body[:8]) + struct.unpack('<H', body[14:16])
        elif kind == b'data':
            samples = body
        offset += 8 + size + (size & 1)
    code, channels, rate, bits = fmt
    if rate != 16000:
        raise SystemExit(f'unexpected sample rate {rate}')
    if (code, bits) == (1, 16):
        audio = np.frombuffer(samples, dtype='<i2').astype(np.float32) / 32768.0
    else:  # 32-bit float, plain or WAVE_FORMAT_EXTENSIBLE
        audio = np.frombuffer(samples, dtype='<f4')
    audio = audio.reshape(-1, channels).mean(axis=1)
    return (np.clip(audio, -1.0, 1.0) * 32767).astype('<i2')


def fetch_samples(dest: Path, count: int):
    scratch = dest / '.download'
    scratch.mkdir(parents=True, exist_ok=True)
    for path, sha256 in FLEURS_FILES.items():
        url = f'https://huggingface.co/datasets/google/fleurs/resolve/{FLEURS_REVISION}/{path}'
        download(url, scratch / Path(path).name, sha256)
    references = {}
    for line in (scratch / 'test.tsv').read_text(encoding='utf-8').splitlines():
        parts = line.split('\t')
        if len(parts) >= 3:
            references.setdefault(parts[1], parts[2])
    wanted = set(sorted(references)[:count])
    with tarfile.open(scratch / 'test.tar.gz', 'r:gz') as archive:
        for member in archive:
            name = Path(member.name).name
            if member.isfile() and name in wanted:
                write_wav(dest / name, pcm16(archive.extractfile(member).read()))
    rows = [f'{name}\t{references[name]}' for name in sorted(wanted) if (dest / name).exists()]
    (dest / 'samples.tsv').write_text('\n'.join(rows) + '\n', encoding='utf-8')
    shutil.rmtree(scratch)
    print(f'samples: {len(rows)} files', flush=True)


def write_wav(path: Path, samples: np.ndarray):
    buffer = io.BytesIO()
    with wave.open(buffer, 'wb') as out:
        out.setnchannels(1)
        out.setsampwidth(2)
        out.setframerate(16000)
        out.writeframes(samples.tobytes())
    path.write_bytes(buffer.getvalue())


if __name__ == '__main__':
    command, target = sys.argv[1], Path(sys.argv[2])
    if command == 'model':
        fetch_model(target)
    elif command == 'samples':
        fetch_samples(target, int(sys.argv[3]))
    else:
        raise SystemExit(__doc__)
