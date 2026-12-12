# Lavin media worker (T-516, ADR-010): FFmpeg 7.1 built from source as an LGPL program — no
# --enable-gpl, no nonfree parts, no network protocols — with zlib (PNG), libvpx (VP9) and libopus (BSD),
# run as a non-root child process by a small Node supervisor. Compose runs it without a network.
FROM node:22.23.5-bookworm-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb AS build
ARG FFMPEG_VERSION=7.1
ARG FFMPEG_SHA256=40973d44970dbc83ef302b0609f2e74982be2d85916dd2ee7472d30678a7abe6
RUN apt-get update \
 && apt-get install -y --no-install-recommends build-essential nasm pkg-config curl ca-certificates xz-utils zlib1g-dev libvpx-dev libopus-dev \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /build
RUN curl -fsSL -o ffmpeg.tar.xz "https://ffmpeg.org/releases/ffmpeg-${FFMPEG_VERSION}.tar.xz" \
 && echo "${FFMPEG_SHA256}  ffmpeg.tar.xz" | sha256sum -c - \
 && tar -xJf ffmpeg.tar.xz --strip-components=1 \
 && ./configure --prefix=/opt/ffmpeg --disable-gpl --disable-nonfree --disable-network --disable-doc \
      --disable-debug --disable-ffplay --enable-libvpx --enable-libopus \
 && make -j"$(nproc)" && make install

FROM node:22.23.5-bookworm-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb
RUN apt-get update \
 && apt-get install -y --no-install-recommends libvpx7 libopus0 \
 && rm -rf /var/lib/apt/lists/*
COPY --from=build /opt/ffmpeg/bin/ffmpeg /opt/ffmpeg/bin/ffprobe /usr/local/bin/
COPY --from=build /build/COPYING.LGPLv2.1 /usr/share/doc/ffmpeg/COPYING.LGPLv2.1
WORKDIR /app
COPY src ./src
USER node
ENV MEDIA_JOBS_DIR=/jobs
CMD ["node", "src/main.ts"]
