# STT runner (T-517, ADR-010): faster-whisper on CPU (int8), no network at run time. The model is
# mounted read-only at /model (`pnpm stt:fetch-model`); jobs arrive under /jobs from the AI gateway.
FROM python:3.12-slim-bookworm@sha256:44cf1793efa7c7a476bb0f2cff81443f4a072c90c1cb127e2924933daa3e8c64
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 HF_HUB_OFFLINE=1
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir --disable-pip-version-check --root-user-action=ignore \
      --require-hashes --no-deps -r requirements.txt
COPY NOTICE /usr/share/doc/lavin-stt/NOTICE
COPY runner.py fetch.py ./
RUN useradd --uid 1000 --no-create-home --shell /usr/sbin/nologin stt
USER stt
ENV STT_JOBS_DIR=/jobs STT_MODEL_DIR=/model
CMD ["python", "-I", "runner.py"]
