# PoC T-532: voice bot on the test PBX

**Date:** 2026-12-17 · **Task:** T-532 · **Refs:** ADR-014, ADR-004, ADR-010, T-517 · **Result:** PASS for the hand-off on the test PBX: every call reached agent 101 once. The latency target is not met on this laptop, where the LLM could only run on the CPU (see "Latency").

## What was built

- **`services/tts-service`** (Python, no network, job directory like `stt-service`):
  - espeak-ng runs as a separate program for the phonemes (GPL-3.0, never linked); onnxruntime runs the VITS model.
  - A job is `{text, voice, speaker?, rate}`; the runner writes `audio.wav` and `result.json` with the synthesis time.
  - Voices are fetched once by `pnpm tts:fetch-voices`, pinned by revision and checked by sha256.
  - `pnpm tts:bench` writes listening samples and timings to `infra/compose/tts-samples/` (ignored by git).
- **`services/voice-bot`** (TypeScript, `@lavin/voice-bot`):
  - An AudioSocket TCP server; one connection per call (8 kHz, 16-bit, 20 ms frames).
  - Endpointing: energy threshold, at least 200 ms of speech, then 400 ms of silence ends a turn.
  - STT through the AI gateway `/v1/transcribe`; the LLM through `/v1/chat` (SSE). The first line of the model's answer is the action: `answer`, `case_status`, `create_case`, `callback` or `handoff`.
  - Each sentence goes to TTS as soon as it is complete. Barge-in: caller speech stops the bot's audio.
  - A turn of one or two words that sounds like «اپراتور» or «کارشناس» (edit distance ≤ 3) hands off without the model. See "Actions and hand-off" for why.
  - Hand-off: a fixed sentence, then the caller is sent to an agent with the turn texts. Causes: a tool action, «اپراتور», key 0, two unclear turns, six turns, or an error.
  - The consent notice and the two fixed sentences are synthesised once at start.
- **Test PBX** (`infra/compose/asterisk`):
  - Extension **6000** sends the caller to the bot. The plan said 4000, but T-520's queue already uses 4000.
  - The call UUID carries the channel's unique id, so the bot can name the channel for the hand-off.
  - The AMI control account now has the `call` write class, which `Redirect` (the CTI `transfer`) needs.
- **Tests:**
  - Unit tests (9): frames, endpointing, sentence cuts, key 0 → hand-off, barge-in.
  - `voice-bot.integration.test.ts` (CI): a SIPp caller on 6000, stub speech, hand-off → agent 101 rings once.
  - `poc.integration.test.ts` (by hand, `pnpm --filter @lavin/voice-bot test:poc`): the real chain, below.

## How the PoC call was measured

- **Chain:** SIPp caller → Asterisk 6000 → AudioSocket → voice bot → AI gateway (in-process, test token) → `stt-service` and Ollama → `tts-service` → back to the caller.
- **Callers:** questions synthesised with another speaker (`alifthi` / `psd_M40`) and played as RTP by SIPp. The bot speaks with `alifthi` / `fleurs`.
- **Four calls, two rounds each (8 calls, 10 turns):**
  - «سلام، می‌خواستم بدانم پرونده‌ام به کجا رسیده.» → `case_status`;
  - «می‌خواهم از خدمات شما شکایت کنم.» → `create_case`;
  - «لطفاً فردا صبح با من تماس بگیرید.» → `callback`;
  - «سلام، صدای من را می‌شنوید؟» → `answer`, then «اپراتور» → `handoff`.
- **Every call must end in a hand-off** that rings agent 101 exactly once (SIPp phone on 101; the INVITE count is read from its trace).
- **Timings per turn**, measured from the end of the caller's speech (the last voiced frame):
  - `stt_ms`: the transcript is back (includes the 400 ms silence wait);
  - `llm_first_ms`: the action line, or the first complete sentence, is back (for the «اپراتور» rule: the moment it matched);
  - `first_audio_ms`: the first frame of the bot's answer is sent to the PBX.
- **Host:** Intel Core i7-12700H (14 cores), 32 GB RAM, Windows 11 + Docker Desktop; NVIDIA RTX 3060 Laptop (6 GB, driver 546).
- **Models:** STT `faster-whisper-large-v3-turbo-persian-int8` (T-517); LLM `qwen2.5:7b` in Ollama 0.40.16 (`ai.models` default); TTS as above, 2 CPU threads.

## Results

### Latency (end of the caller's speech → first bot audio)

| Run | STT | LLM | Turns | First audio p50 / p95 | STT done p50 / p95 | Actions as expected |
|---|---|---|---|---|---|---|
| CPU, before the «اپراتور» rule | CPU int8, 8 threads | CPU | 10 | 7.60 / 8.76 s | 6.50 / 6.79 s | 10/10 |
| CPU, final | CPU int8, 8 threads | CPU | 10 | 7.74 / 9.38 s | 6.72 / 9.38 s | 8/10 |
| GPU STT, 1 round | RTX 3060 Laptop, int8_float16 | CPU | 5 | 2.11 / 3.44 s | 1.07 / 1.15 s | 5/5 |
| GPU STT, 2 rounds | RTX 3060 Laptop, int8_float16 | CPU | 10 | 2.19 / 2.65 s | 1.12 / 1.21 s | 8/10 |
| GPU STT, final | RTX 3060 Laptop, int8_float16 | CPU | 8 | 2.87 / 3.84 s | 1.96 / 3.05 s | 6/8 |

- **Target** (ADR-014 §6): p50 ≤ 1.5 s, p95 ≤ 2.5 s. Not met here, as expected:
  - **The LLM ran on the CPU in every run.** Ollama 0.40 needs NVIDIA driver ≥ 550 and this laptop has 546. The model took 0.8–1.1 s to the action line, and up to 2.5 s on a longer history.
  - **STT on the CPU** takes about 6 s for any short turn. Whisper pads every turn to 30 s of audio.
  - **STT on the GPU** took 1.1–2.0 s in different runs; this includes the 400 ms silence wait. That is still above the 0.5 s budget: the job-directory round trip and the 30 s padding remain.
  - **TTS** is not the bottleneck: about 0.1 s for a short first sentence.
- **On the GPU server**, with the LLM on the GPU too, the expected result is: endpointing 0.4 s + STT 0.6–1.0 s + LLM first line 0.2–0.4 s + TTS 0.1 s. That is about 1.3–1.9 s, near the target but not inside it for p95. This is an estimate, not a measurement: run the command below there. If STT stays above 0.5 s, the next step is the resident STT mode behind the gateway (ADR-014 §6).
- **Final JSON:** `docs/poc/voice-bot-results-cpu.json` and `docs/poc/voice-bot-results-gpu.json` (each turn: transcript, action, timings). The TTS timings and round trip are in `docs/poc/tts-results.json`.
- **Why the counts differ:** each run synthesises the callers' questions again, and VITS adds random noise, so the caller audio and the transcripts change from run to run.

### Actions and hand-off

- **Hand-off:** in every passing run, each call rang agent 101 exactly once (8 + 8 + 4 + 8 + 8 calls). The AMI `Redirect` moved the live AudioSocket call to 101 by the channel's unique id.
- **Misheard turns.** Most transcripts were right, with small spelling differences such as «پروندم» for «پرونده‌ام». The misses:
  - **The single word «اپراتور»** was heard as «ایپراتور», «اوکراتو» or «اوپراتوپ!». On «اوکراتو» the model chose `callback` in both rounds. In the first GPU run it probably chose `answer`, so the call never reached 101 and the run timed out; that run kept no turn record. **Fix:** a short turn that sounds like «اپراتور» or «کارشناس» now hands off without the model. In the final CPU run it caught «اوپراتوپ!».
  - **Garbled sentences** («جلو میخواستم به دانا پروندم…», «صدای مرگ را می‌شنوید») made the model hand off instead of guessing a tool. That counts as "not as expected", but it is the safe outcome.
- **Wrong tool on a misheard turn** is the remaining risk. Production tools that write records (a new case, a call-back) must read back what they will do and wait for «بله» (T-560).
- **Prompt:** the first version made the model copy its instruction text («پاسخ کوتاه») as the answer. Two example exchanges in the prompt fixed it.
- The model hands off on facts it cannot know (opening hours, prices, account state) instead of guessing.

## TTS: the two candidates

Six bot sentences, 2 CPU threads, sample rate 22.05 kHz; the audio files are in `infra/compose/tts-samples/` (`<voice>-<speaker>-<n>-{8k,22k}.wav`).

| Voice | Licence | Synthesis p50 / p95 | RTF | Round-trip CER |
|---|---|---|---|---|
| `alifthi` / `fleurs` | CC-BY-4.0 | 280 / 426 ms | 0.052 | **1.4%** |
| `alifthi` / `psd_M40` | CC-BY-4.0 | 238 / 343 ms | 0.055 | 2.9% |
| `alifthi` / `psd_M04` | CC-BY-4.0 | 243 / 335 ms | 0.051 | 3.6% |
| `alifthi` / `psd_M12` | CC-BY-4.0 | 241 / 313 ms | 0.051 | 7.2% |
| `alifthi` / `psd_M27` | CC-BY-4.0 | 236 / 300 ms | 0.053 | 8.7% |
| `alifthi` / `mana` | CC-BY-4.0 | 271 / 370 ms | 0.051 | 10.1% |
| `alifthi` / `gptinformal` | CC-BY-4.0 | 276 / 384 ms | 0.050 | 10.8% |
| Piper `fa_IR` / `amir` | not cleared | 255 / 346 ms | 0.053 | 9.0% |

- **Round-trip CER:** each sentence is synthesised, then transcribed by the STT model; CER against the text. It is a proxy for clarity, not for how natural the voice sounds.
- **Speed:** every voice is about 20× faster than real time on 2 threads, so TTS is not the bottleneck (about 0.1 s for a first short sentence).
- **Licences:**
  - `alifthi/persian-TTS`: the model card gives CC-BY-4.0; the training data is CC0, MIT and CC-BY. Attribution is in `services/tts-service/NOTICE`.
  - Piper's Persian voices: none is on Piper's commercial-use list. `amir`: the dataset owner's rights are unclear. `ganji` and `reza_ibrahim`: derived from `lessac`. `gyro`: "see URL". So Piper is for listening only (❌ in the licence matrix).

## Limitations found

- **DTMF:** Asterisk 20.9's AudioSocket does not pass keys to the bot, so «صفر را بزنید» does not work on the test PBX. Key 0 is tested locally. Production needs an AudioSocket with DTMF frames (a newer Asterisk on the voice edge) or a dialplan feature code.
- **Silence:** AudioSocket sends audio only while RTP arrives. A phone that stops sending RTP in silence (DTX) would stall the endpointing; a timer on the bot side is needed.
- **Hand-off path:** the PoC calls the CTI adapter from the bot. In production, the bot writes a transfer request and cti-gateway (the only process on the phone network) runs it, like `call.monitor_request`.
- **Data tools:** case status, new case and call-back need the bot's own service principal and permissions (owner decision). Until then they hand off with the tool named.
- **STT time:** Whisper pads every turn to 30 s, so a two-second question costs as much as a long one. The fix is a GPU or a resident STT mode behind the gateway (ADR-014 §6).

## Run it on the GPU server

```bash
pnpm stt:fetch-model && pnpm tts:fetch-voices
OLLAMA_URL=http://<gpu-ollama>:11434 VOICE_BOT_ENGINE=gpu pnpm --filter @lavin/voice-bot test:poc
# report: infra/compose/voice-bot-poc/gpu.json
```

The Ollama on that host must have `qwen2.5:7b` and an NVIDIA driver ≥ 550.

## Decisions for the owner

1. **The bot's voice:** listen to `infra/compose/tts-samples/`. The agent recommends `alifthi` / `fleurs`, which has the lowest round-trip CER.
2. **Piper:** stays ❌ (listening only) unless a voice gets a clear licence.
3. **The bot's service principal:** which permissions it gets for case status, a new case and a call-back task.
4. **Real PBXs:** the AMI control account needs the `call` write class for the hand-off.
