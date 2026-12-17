# ADR-013 — Heavy video production: multi-track editing and generated video (P2)

- Status: **Accepted in part** (owner 2026-12-17, T-533): items 1, 2, 3a, 4, 5; item 3b (model video) not
  now. Output stays WebM (VP9 + Opus). Voice-over uses T-532's TTS choice. Follow-ups: T-555…T-557
- Refs: PRD §4 P2 («تولید ویدیو سنگین»), PRD CNT-011, ADR-008 (content owns `cntn`), ADR-009 (lease
  queue), ADR-010 (media worker, sandbox, LGPL FFmpeg), T-516, T-518, T-519, T-532 (TTS)

## Context
P1 gives clips, frames, transcode, transcripts and burned-in subtitles of one video (T-516, T-518).
P2 asks for heavy production: videos assembled from several sources, and videos generated from a
script. Both are slow, CPU/GPU heavy and parse untrusted media, so they must reuse ADR-010's sandbox
and queue, stay offline, keep the licence posture, and never block P0/P1 when absent (PRD §4).

## Decision (proposed)
1. **Timeline, not a desktop editor.** A video project in `cntn` (new tables, `tenant_id`, `version`):
   a versioned timeline of up to 8 tracks — video/image clips (asset version + in/out), text cards,
   audio (voice, music; gain and fades) — with cuts and crossfades only, and output presets 9:16,
   1:1, 16:9 up to 1080p. The web editor is a track list with times and a preview player; no
   real-time compositing in the browser.
2. **Rendering in the media worker** as new `cntn.media_job` kinds: `preview` (360p, fast) and
   `compose` (final). An argv builder turns the timeline into one FFmpeg filter graph (concat,
   overlay, xfade, amix); text is drawn as PNG by the T-519 renderer (Satori + Vazirmatn), as for
   burn-in, so FFmpeg needs no font libraries. Inputs are scanned asset files only, never URLs.
   Output = a new asset with every source version as provenance.
3. **Generated video, two levels.**
   a. *Template video* (CPU, default when enabled): script draft → scenes of brand images, text cards,
      optional voice-over and subtitles → a timeline (step 1) the user can edit before `compose`.
      Voice-over needs a Persian TTS engine: the same choice as T-532, decided once.
   b. *Model video* (GPU only, off by default): a new container `video-gen` (profile `videogen`,
      `network_mode: none`, model files mounted, one job at a time on the GPU host of T-544) runs an
      open-weight text/image-to-video model chosen by measurement on the owner's GPU. Outputs are
      assets with origin `ai` and the model version, and — like AI transcripts — cannot be published
      or used in a `compose` until a person approves them.
4. **Limits and fairness** (tenant setting `content.video_limits`): output ≤ 10 min, ≤ 8 tracks,
   ≤ 1080p, monthly render minutes (default 0 = refused, as `ai.stt_minutes_per_month`), one heavy
   job per tenant at a time, per-job wall time and output size; checked before queueing (413/409).
5. **Flags**: `feature.content.video_edit` (steps 1–3a) and `feature.content.video_generate` (3b),
   both off by default. Permissions reuse the content asset permissions; no new role.

## Alternatives considered
- A browser NLE (WebCodecs/WebGL compositing): heavy client code, exports differ by browser.
- A headless desktop editor (Kdenlive/Shotcut, GPL): large image, own project format; FFmpeg suffices.
- Cloud video generation APIs: break offline-first; only as a disabled connector (ADR-004).

## Consequences
- + One sandboxed renderer and one queue for all video work; offline; provenance on every output.
- + Template video works on CPU; model video stays optional and behind its own flag and review.
- − 1080p VP9 encoding on CPU is slower than real time: limits and monthly minutes are required.
- − A GPU container and multi-GB model files to ship; model quality in Persian contexts is unknown.

## Owner decisions needed
1. Scope: accept 1–2 + 3a (multi-track + template video), and/or 3b (model video).
2. Output codec: keep WebM/VP9 + Opus (current, royalty-free; some platforms want MP4), or add
   MP4/H.264 — through openh264 (BSD, Cisco binary), NVENC on the GPU host, or an x264 (GPL) FFmpeg
   run as a separate program like Jibri's; H.264 carries patent licensing questions.
3. Persian TTS engine and its licence (shared with T-532).
4. Hardware: CPU cores/RAM for `compose`; for 3b a GPU of ≥ 12 GB VRAM (small models) or 24 GB+.
5. For 3b, the model and its weights licence, after a measured PoC (each model licence on its own,
   as for LLMs in LICENSE-DECISION §3).
Follow-ups (accepted scope): T-555 timeline + jobs, T-556 web editor, T-557 template video.
