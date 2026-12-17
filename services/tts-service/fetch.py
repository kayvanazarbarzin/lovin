"""Fetches the TTS voices once, with network (T-532). Standard library only.

  python fetch.py voices <dest>    every pinned voice into <dest>/<name>/ (model.onnx,
                                   model.onnx.json), each file checked by sha256

The runner itself never downloads (ADR-014). Licences and attribution: NOTICE. The Piper voice is
for listening tests only: Piper lists no Persian voice as cleared for commercial use.
"""
import hashlib
import http.client
import sys
import urllib.request
from pathlib import Path

ATTEMPTS = 5
VOICES = {
    # CC-BY-4.0, attribution required (NOTICE); 7 speakers, 22050 Hz.
    'alifthi': ('alifthi/persian-TTS', '6187d7638c4f22ec8b1ab79a07f7f369ffd94661', {
        'model.onnx': ('onnx/model.onnx',
                       '1485d0360f92045b8a682cdfefa9d072cec604399f9e4585edaa2dcf5b77130b'),
        'model.onnx.json': ('onnx/model.onnx.json',
                            '7fd9193e5e1cc80d998535cee64b053e930f5cd28237bbcf9de9c9a7638b07c4'),
    }),
    # Piper fa_IR amir (medium), one speaker, 22050 Hz: listening comparison only.
    'piper-amir': ('rhasspy/piper-voices', '614fc090ceb399b07c52e6c9e4c8cc6523a44b9f', {
        'model.onnx': ('fa/fa_IR/amir/medium/fa_IR-amir-medium.onnx',
                       'e8c2f4c8381bec787bec81cedf6d0b32ddeb5eaeb136cc1c554014614eefe443'),
        'model.onnx.json': ('fa/fa_IR/amir/medium/fa_IR-amir-medium.onnx.json',
                            'fd8f253ea8b1233416d13fecc224ac72aede19e6eaf10a8ec9002dae46969130'),
    }),
}


def file_sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open('rb') as source:
        while chunk := source.read(1 << 20):
            digest.update(chunk)
    return digest.hexdigest()


def download(url: str, target: Path, sha256: str):
    """Fetches `url` to `target` and refuses it unless its sha256 matches; a good copy is kept.
    The CDN sometimes ends a large response early, so a short read resumes with an HTTP range."""
    if target.exists() and file_sha256(target) == sha256:
        return
    partial = target.with_name(target.name + '.part')
    partial.unlink(missing_ok=True)
    for _ in range(ATTEMPTS):
        if receive(url, partial):
            break
    if not partial.exists() or file_sha256(partial) != sha256:
        partial.unlink(missing_ok=True)
        raise SystemExit(f'sha256 mismatch: {url}')
    partial.replace(target)


def receive(url: str, partial: Path) -> bool:
    """Appends the rest of `url` to `partial`; True when the response arrived whole."""
    have = partial.stat().st_size if partial.exists() else 0
    request = urllib.request.Request(url, headers={'Range': f'bytes={have}-'} if have else {})
    try:
        with urllib.request.urlopen(request, timeout=60) as response:
            expected = int(response.headers.get('Content-Length', '-1'))
            mode, got = ('ab' if response.status == 206 else 'wb'), 0
            with partial.open(mode) as out:
                while chunk := response.read(1 << 20):
                    out.write(chunk)
                    got += len(chunk)
        return expected < 0 or got >= expected
    except (OSError, http.client.HTTPException):
        return False


def fetch_voices(dest: Path):
    for name, (repo, revision, files) in VOICES.items():
        (dest / name).mkdir(parents=True, exist_ok=True)
        for local, (remote, sha256) in files.items():
            url = f'https://huggingface.co/{repo}/resolve/{revision}/{remote}'
            download(url, dest / name / local, sha256)
        print(f'voice: {name} ok', flush=True)


if __name__ == '__main__':
    if len(sys.argv) != 3 or sys.argv[1] != 'voices':
        raise SystemExit(__doc__)
    fetch_voices(Path(sys.argv[2]))
