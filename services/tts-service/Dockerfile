# TTS runner (T-532, ADR-014): Persian VITS voices (Piper ONNX layout) on CPU with onnxruntime, no
# network at run time. Voices are mounted read-only at /model (`pnpm tts:fetch-voices`); jobs arrive
# under /jobs. espeak-ng (GPL-3.0) makes the phonemes as a separate program; Lavin code never links
# it. Its Debian packages keep their copyright files under /usr/share/doc (NOTICE).
FROM python:3.12-slim-bookworm@sha256:44cf1793efa7c7a476bb0f2cff81443f4a072c90c1cb127e2924933daa3e8c64
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
RUN apt-get update \
 && apt-get install -y --no-install-recommends espeak-ng \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY requirements.txt ./
RUN pip install --no-cache-dir --disable-pip-version-check --root-user-action=ignore \
      --require-hashes --no-deps -r requirements.txt
COPY NOTICE /usr/share/doc/lavin-tts/NOTICE
COPY voice.py runner.py fetch.py bench.py ./
RUN useradd --uid 1000 --no-create-home --shell /usr/sbin/nologin tts
USER tts
ENV TTS_JOBS_DIR=/jobs TTS_MODEL_DIR=/model
CMD ["python", "-I", "runner.py"]
