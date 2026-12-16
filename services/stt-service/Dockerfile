# STT runner (T-517, ADR-010): faster-whisper on CPU (int8), no network at run time. The model is
# mounted read-only at /model (`pnpm stt:fetch-model`); jobs arrive under /jobs from the AI gateway.
# T-544: `--build-arg STT_ENGINE=gpu` adds NVIDIA's CUDA 12 libraries (requirements-gpu.txt) for
# STT_DEVICE=cuda; the default build installs nothing from NVIDIA.
FROM python:3.12-slim-bookworm@sha256:44cf1793efa7c7a476bb0f2cff81443f4a072c90c1cb127e2924933daa3e8c64
ARG STT_ENGINE=cpu
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 HF_HUB_OFFLINE=1
WORKDIR /app
COPY requirements.txt requirements-gpu.txt ./
RUN pip install --no-cache-dir --disable-pip-version-check --root-user-action=ignore \
      --require-hashes --no-deps -r requirements.txt \
 && if [ "$STT_ENGINE" = gpu ]; then \
      pip install --no-cache-dir --disable-pip-version-check --root-user-action=ignore \
        --require-hashes --no-deps -r requirements-gpu.txt; \
    fi
# Where the NVIDIA wheels put their libraries; absent (and harmless) in the CPU image.
ENV LD_LIBRARY_PATH=/usr/local/lib/python3.12/site-packages/nvidia/cublas/lib:/usr/local/lib/python3.12/site-packages/nvidia/cuda_nvrtc/lib:/usr/local/lib/python3.12/site-packages/nvidia/cudnn/lib
COPY NOTICE /usr/share/doc/lavin-stt/NOTICE
COPY runner.py fetch.py ./
RUN useradd --uid 1000 --no-create-home --shell /usr/sbin/nologin stt
USER stt
ENV STT_JOBS_DIR=/jobs STT_MODEL_DIR=/model
CMD ["python", "-I", "runner.py"]
