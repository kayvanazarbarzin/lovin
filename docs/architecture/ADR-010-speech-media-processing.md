# ADR-010 — Speech-to-text and media processing (STT service, FFmpeg worker, sandbox)

- Status: Accepted (owner decisions 2026-12-11, T-502)
- Refs: ADR-000, ADR-004 item 9, ADR-005 (recordings), ADR-008 §2/§4, ADR-009 (lease queue), PRD CNT-011, CNT-012, CTI-008

## Context
P1 needs Persian transcripts of calls (CTI-008) and of content video/audio, subtitles, clips, frames and
thumbnails (CNT-011, CNT-012). Speech models and FFmpeg are heavy, slow and parse untrusted media, so
they must not run inside the API or the general worker, must work offline, and must not change the
licence posture (AGPL/GPL code may not be linked). No schema exists for media jobs yet.

## Decision
1. **STT service `services/stt-service`** (new container, profile `stt`): one HTTP endpoint on the
   internal network, `POST /transcribe` (object key → segments `{start, end, text, confidence}`).
   Two engines, chosen per install by setting `media.stt` (`engine: cpu | gpu`, model name):
   - default **CPU: faster-whisper** (CTranslate2, int8) with a Whisper model sized for the host;
   - **GPU profile: Whisper large-v3** (`docker-compose.gpu.yml` adds `gpus: all`).
   The engine is picked on the owner's hardware by WER and real-time factor on a Persian sample set
   (method and numbers recorded in T-517's evidence); both stay selectable. Model files are baked into
   or mounted into the image offline; the service never downloads at run time (no egress).
2. **Media worker `services/media-worker`** (new container, profile `media`): runs FFmpeg as a child
   process (LGPL build, invoked as a program, never linked) for clips, frames, audio extraction,
   subtitle burn-in and thumbnails. Sandbox: no network (`network_mode: none` for the job runner;
   files in and out through a shared tmpfs handed over by the worker), read-only root, non-root user,
   `cap_drop: ALL`, `no-new-privileges`, CPU/memory/pids limits, per-job wall-time and output-size
   limits, one job per process (a crash or timeout kills only that job). Inputs are ClamAV-scanned
   files from `packages/files` only; URLs are never fetched.
3. **Job queue** as in ADR-009: rows in the owning schema are the queue (`FOR UPDATE SKIP LOCKED` +
   lease, attempt counter, max 2); outbox events reach NATS and wake idle runners; slow poll as the
   fallback. A job's result and its `done` status are written in one transaction.
4. **Storage, no new schema.** Call transcripts live in `call` (per recording, segments, redacted
   text, review status); content transcripts, subtitles (WebVTT/SRT), clips and thumbnails live in
   `cntn` as asset versions and their media jobs. Every table has `tenant_id`.
5. **Retention and PII.** A call transcript follows its recording's `retain_until` and consent; PII
   redaction (phone, card, national id, e-mail) runs before any text reaches the LLM or search; the
   raw transcript is readable only with the recording permission. Content transcripts follow the
   asset. Audio never leaves the host; audit on every transcript read/export.
6. **Access** through adapters only: the API/worker call `services/stt-service` and the media worker
   through a client in `packages/` (ADR-000); jobs and results are checked with `packages/authz`.

## Alternatives considered
- whisper.cpp on CPU: MIT and small, but faster-whisper gives better speed per core with int8 and
  word timestamps; may replace it later behind the same endpoint.
- FFmpeg inside `apps/worker`: a hostile file could stall or escape into the process that relays
  the outbox and channel jobs; no per-job limits.
- Cloud STT APIs: breaks offline-first and sends recordings off the host (only as a disabled
  connector, never default).

## Consequences
- + Persian transcripts and media work offline with the licence posture unchanged.
- + One job per process limits the blast radius of malformed media.
- − Two new containers and model files (several GB for large-v3) to ship and update.
- − CPU transcription is slower than real time for long recordings; queues and limits matter.

## Owner approval
Given 2026-12-11: both engines, selectable (default CPU with faster-whisper; a GPU profile runs
Whisper large-v3); both containers (STT service, media worker) approved; FFmpeg (LGPL build, no
linking), faster-whisper/CTranslate2 and Whisper large-v3 added to the licence matrix.
Given 2026-12-12 (after the T-517 measurement, `docs/poc/stt-fa.md`): sample set = Google FLEURS
`fa_ir` test (CC-BY-4.0; Common Voice now needs an account); CPU default model **Whisper
large-v3-turbo** (int8, MIT, added to the licence matrix); **WER target ≤ 10%** on that set with the
normalisation of `docs/poc/stt-fa.md`. Measured on 2026-12-12: large-v3-turbo 20.1%, so the target
is not met yet (see T-517). Then, the same day: default model = the Persian fine-tune of
large-v3-turbo (givia, CTranslate2 int8 by MohammadBeigi, revision `a965a9c`, **CC-BY-4.0** with
attribution; 7.5% WER, trained partly on FLEURS train); **PSF-2.0** allowed (CPython,
typing_extensions) for the STT container.

## Implementation notes (T-516, 2026-12-12)
- `services/media-worker`: FFmpeg 7.1 compiled from the pinned source tarball (sha256 in the
  Dockerfile) with `--disable-gpl --disable-nonfree --disable-network`, linking only libvpx and
  libopus (BSD); WebM (VP9/Opus) for clips and transcodes, JPEG frames. The image's runner
  (`src/main.ts`) watches the shared jobs directory and runs each job in its own process
  (`src/run-job.ts`) with a wall-time limit; inputs are opened with `-protocol_whitelist file`.
- Compose service `media-worker` (profile `media`): `network_mode: none`, read-only root, uid 1000,
  `cap_drop: ALL`, `no-new-privileges`, pids/memory/CPU limits; `${MEDIA_JOBS_DIR}` is the only
  shared path. The Lavin worker (`MEDIA_JOBS_DIR` set) is the side with network: it claims
  `cntn.media_job` rows (migration 0087), downloads the input, hands the directory over and stores
  the outputs as new assets (`derived_from`, `media_job_id`).

## Implementation notes (T-517, 2026-12-13; deviations approved with the T-517 plan)
- `services/stt-service` is a Python 3.12 runner (faster-whisper 1.2.1, CTranslate2 4.9.3, wheels
  pinned by hash), not an HTTP server: like the media worker it has **no network**
  (`network_mode: none`) and takes jobs as directories under `STT_JOBS_DIR` (`audio.wav`, then
  `job.json`; `taken` claimed exclusively; `result.json` written atomically). One job at a time,
  oldest first. PyAV is not installed (it bundles linked FFmpeg libraries); an empty `av` module
  satisfies faster-whisper's import, and the runner decodes WAV with the standard library.
- Callers use the AI gateway only: `POST /v1/transcribe` (service token) takes a WAV of PCM16,
  mono, 16 kHz (other audio is converted by the media worker first) and answers segments
  `{start, end, text, confidence}`, text through `normalizePersian`, starts never before the
  previous end. Not an object key: reading (encrypted) recordings stays with the consumer.
- Budget: `ai.stt_minutes_per_month` (tenant, default 0 = refused) per Jalali month in Tehran;
  usage is `aiml.response_trace.audio_ms` (migration 0094), reserved under a per-tenant advisory
  lock before the job and removed if it fails.
- The model is chosen per install by mount and env (`STT_MODEL_DIR`, `STT_MODEL_NAME`), not by the
  `media.stt` setting: the runner has no database. `pnpm stt:fetch-model` downloads the pinned
  revision once, every file checked by sha256.
- Lease queues live in the consumers' schemas (§3, T-518/T-522). The GPU engine moves to T-544
  (CUDA runtime libraries are under NVIDIA's licence, not on the allowlist).

## Implementation notes (T-518, 2026-12-13)
- The content lease queue for speech is `cntn.media_job` itself (kinds `transcript`, `burn_in`,
  migration 0095): the media worker extracts a 16 kHz mono PCM16 WAV (`-vn`), the Lavin worker
  streams it to the gateway `POST /v1/transcribe` (lease extended first, 2 h idle timeout) and
  stores the segments as `cntn.transcript` version 1 with origin `stt` and `{model_version,
  trace_id}`. No gateway configured, or no audio, fails the job with a code; the video is untouched.
- Transcripts are versioned (`cntn.transcript_version`, origin `stt | person | ai`, `ai` provenance
  required unless a person wrote it). A version from AI (translation, rewrite) is not "reviewed":
  subtitles export, burn-in, and further translation refuse it (409) until a person saves a version.
- Burn-in draws no text in FFmpeg (no libass/fribidi/harfbuzz build): the worker renders each cue
  as a 1920×270 PNG band (Satori + Vazirmatn, the T-519 renderer), lists them with integer-ms
  durations in an `ffconcat` file, and the media worker overlays the band near the bottom
  (`overlay … eof_action=repeat`) into WebM with the source's audio, cut at the source's length
  (`-t`) so a cue ending after the video does not extend it. Probes report the display size: a
  phone video stored landscape with a quarter-turn display matrix has width and height swapped.
- The runner writes `result.json` (and its timeout result) through `result.json.part` + rename:
  the Lavin worker could read a half-written file, and a timeout result for a removed directory
  crashed the runner (found by the T-518 integration test; T-516 had the same race).

## Implementation notes (T-522, 2026-12-13)
- The call lease queue is `call.transcript` itself (migration 0096; one row per recording, max 2
  attempts): every 30 s the worker queues live object-store recordings of tenants with
  `feature.cti.transcription` on whose queue the setting `cti.transcription_queues` allows (`all`
  by default, or named queues), then transcribes the oldest. Polling only: no outbox event yet
  (T-523 adds the one its summary needs). When the service refuses (budget used up: 1 h; not
  configured: 15 min; unreachable or a garbled reply: 5 min) the attempt is returned and the
  tenant's other waiting calls wait as long; any other failure is tried once more after 10 min; a
  recording the service cannot take (gone, not PCM, over 4 h, format or length refused) fails at
  once. The review queue pages by an opaque `(created_at, id)` cursor (µs precision).
- The API opens the sealed 8 kHz PBX recording with the KEK and resamples it to 16 kHz mono PCM16
  in TypeScript (channels averaged on the fly; linear interpolation up, window mean down) in memory
  and sends it from there: decrypted call audio never touches the disk, and no media-worker job is
  needed for a WAV the PBX writes. Checked with the real
  model (`test:stt`): three FLEURS sentences brought to 8 kHz, 85.9% of heard words in the text.
- Stricter than §5: **no raw text is stored at all.** Before storage, runs of 7 or more digits
  (Persian, Arabic or Latin; between digits up to three spaces/ZWNJs, one hyphen, dash or dot, or a
  comma and a space; `+` or `IR` before them; across segment boundaries)
  become `[#]` and e-mail addresses `[@]`; a person's correction is redacted the same way. Numbers
  spoken as words are not caught; the human review is the backstop.
- Reading and review need `cti.recording.view` on the call's scope, which is its agent's: own,
  team (the agent's team memberships), unit (the agent's unit). Recording links (T-218) use the
  same scope; before, team and unit grants matched nothing. Every read and correction is audited
  with counts and ids only. The recording purge marks the transcript `deleted` and removes its
  versions in the same transaction.
