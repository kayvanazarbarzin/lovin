# PoC T-517: Persian speech-to-text on CPU (faster-whisper)

**Date:** 2026-12-12 · **Task:** T-517 (measurement step, owner decision 2026-12-12) · **Refs:** ADR-010, ADR-004 item 9 · **Recommendation:** `large-v3-turbo` (MIT), int8 on CPU. It had the lowest error of the three models and runs faster than real time on 8 threads. The owner sets the WER target and the model size; T-517 stays blocked until then.

## Sample set

- **Approved set not available.** The owner approved Mozilla Common Voice fa (CC0). Since October 2025, Common Voice downloads come only from the Mozilla Data Collective and need an account, so the agent could not fetch it.
- **Substitute.** The measurement uses the test split of **Google FLEURS `fa_ir`** instead:
  - licence CC-BY-4.0, no sign-in needed;
  - source: the `google/fleurs` dataset on Hugging Face, files `data/fa_ir/test.tsv` and `data/fa_ir/audio/test.tar.gz`;
  - content: read Wikipedia sentences at 16 kHz, with no customer data.
- **What was measured.** The first 100 files of the split in file-name order (the split has 871). Together they are 1,588 s of audio, about 16 s per file. The reference text is the raw transcription.

## Setup

- **Host:** Intel Core i7-12700H (14 cores, 20 threads), 32 GB RAM, Windows 11. CPU only, 8 threads.
- **Engine:** faster-whisper 1.2.1, CTranslate2 4.9.2 and PyAV 19.1. Decoding: int8, beam 5, language `fa`, no VAD and no prompt; faster-whisper's temperature fallback (sampling when the beam-search text looks repetitive or unlikely) stays on, with the sampler seeded before every job since T-590, so the same audio gives the same text and the WER check no longer drifts between runs.
- **Audio decoder:** the script decodes the audio itself. faster-whisper's `decode_audio` passes `metadata_errors`, an argument that PyAV 19 removed.
- **Normalisation:** applied to both the reference and the model output before scoring:
  - ي and ى → ی, ك → ک, ة → ه, أ and إ → ا, ؤ → و;
  - diacritics and tatweel removed;
  - Persian and Arabic digits → ASCII;
  - punctuation removed and ZWNJ → space;
  - whitespace collapsed.
- **Metrics:**
  - WER = word edit distance divided by the number of reference words;
  - CER = the same on characters, without spaces;
  - RTF = transcription time divided by audio length. Model loading is not counted. An RTF below 1 is faster than real time.
- **Files:** the script is `docs/poc/stt-fa-measure.py`; it runs in its own venv and is not a repo dependency. The raw results, with five sample transcripts per model, are in `docs/poc/stt-results-cpu.json`.

## Results (CPU, 100 files each)

| Model (int8) | Size on disk | Licence | WER | CER | RTF (8 threads) | One hour of audio takes |
|---|---|---|---|---|---|---|
| small | 0.46 GB | MIT | 51.6% | 16.4% | 0.34 | about 20 min |
| medium | 1.5 GB | MIT | 31.8% | 9.5% | 0.78 | about 47 min |
| **large-v3-turbo** | 1.6 GB | MIT | **20.1%** | **5.9%** | 0.55 | about 33 min |

The small and medium weights come from `Systran/faster-whisper-*`. The large-v3-turbo weights come from `dropbox-dash/faster-whisper-large-v3-turbo`, formerly `mobiuslabsgmbh`. All three are tagged MIT on Hugging Face, the licence of OpenAI's Whisper weights.

## Reading the numbers

- **Spelling inflates Persian WER.** Many errors are words a reader would still understand. The CER shows that most letters are right. For example, medium wrote «منابه» for «منابع» and «واحتهای» for «واحدهای». Small also misspells common words, such as «اصلاس» for «اساس».
- **Why turbo wins on both counts.** large-v3-turbo keeps the full large-v3 encoder and cuts the decoder to 4 layers. That is why it is both more accurate and faster than medium.
- **Phone calls will score worse.** FLEURS is clean read speech, while calls are 8 kHz, noisy and have two speakers. T-522 should measure again on recorded calls once the owner approves a call sample without customer data.
- **Not measured:**
  - Whisper large-v3, the ADR-010 GPU profile. The host GPU driver is too old (see `docs/poc/llm.md`), so this needs measuring on the target server.
  - Thread counts other than 8.

## Owner decisions

1. **Sample set:** accept FLEURS fa (CC-BY-4.0) as the T-517 sample set, or provide a Mozilla Data Collective account for Common Voice.
2. **Model for the CPU default:** large-v3-turbo is recommended. It must be added to the licence matrix (MIT, the same family as large-v3, which is already listed).
3. **WER target for the T-517 acceptance test** on this sample set and normalisation. For example, a target of 25% or lower with large-v3-turbo leaves room for changes in hardware and versions; the measured value is 20.1%.

## Persian fine-tunes (2026-12-12, after the owner set the target)

The owner chose large-v3-turbo with a **WER target of 10% or lower**. The base model measured 20.1%, so two Persian fine-tunes that already ship in CTranslate2 format were measured. Both runs used the same 100 files, script and settings as above.

| Model (int8) | Base and training data (model card) | Licence | WER | CER | RTF (8 threads) |
|---|---|---|---|---|---|
| `MohammadBeigi/faster-whisper-large-v3-turbo-persian-int8` | `givia/whisper-large-v3-turbo-persian`: about 260 h of Persian (YouTube/YODAS2, Neyshekar, Common Voice 26, Mana-TTS) **and FLEURS-train** | CC-BY-4.0 | **7.5%** | **2.8%** | 0.50 |
| `AmirMohseni/whisper-large-v3-persian-ct2-int8` | large-v3 trained on Common Voice 17 only | Apache-2.0 | 22.7% | 5.5% | 1.27 |

Reading these results:

- **The Persian turbo is the only model under 10%.** It is also slightly faster than the base turbo.
- **Its 7.5% is not an independent check.** The model was trained on FLEURS-train, so FLEURS-test is the same kind of speech for it. Its own card reports a mean WER of 12.4% over its four test sets.
- **The Common Voice model shows the out-of-domain picture.** For it, FLEURS is new data. It scores worse than the base turbo on words but better on letters, and it is slower than real time on CPU.
- **The licence needs an owner decision.** CC-BY-4.0 is not on the licence allowlist. It allows commercial use but requires attribution, and the attribution would go in the product's notices. The conversion is by a third party; for clear provenance, the weights could be converted from `givia/whisper-large-v3-turbo-persian` at image build time.

### Owner decisions (2026-12-12)

- **Licence:** CC-BY-4.0 accepted. The default model is the Persian turbo, `MohammadBeigi/faster-whisper-large-v3-turbo-persian-int8` at revision `a965a9c`, unchanged. Its attribution is in `services/stt-service/NOTICE`.
- **Python:** PSF-2.0 is allowed for the STT container (CPython, typing_extensions).
- **Independent test set:** not provided yet. The T-517 check stays on FLEURS-test. A set of the organisation's own audio can be added to the same test later.

### Questions that were put to the owner for T-517

1. **Licence:** accept CC-BY-4.0 for `givia/whisper-large-v3-turbo-persian`, the only measured model that meets the 10% target.
2. **Independent test set:** provide one in which the model has not seen the speech. For example, 30 to 60 minutes of the organisation's own Persian audio with checked transcripts and no customer data.
3. **Alternative:** keep the base large-v3-turbo (MIT) and set a target it can meet, such as 25% or lower.
