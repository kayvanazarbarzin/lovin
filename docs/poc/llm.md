# PoC T-024: local Persian LLM benchmark

**Date:** 2026-11-27 · **Task:** T-024 · **Refs:** ADR-004 §1–2 · **Recommendation:**
- **CPU default (profile S):** `qwen2.5:7b` (Apache-2.0), with `phi4-mini` (MIT) as the fast tier for simple, non-numeric replies.
- **Embeddings:** `bge-m3` (MIT).
- **GPU:** not measured on this host (see below). The provisional choice is a 14B Qwen, to be confirmed by the same benchmark on the target GPU.

## Setup

- **Host:** Intel Core i7-12700H (14 cores, 20 threads), 15.5 GB available to Docker. Ollama 0.40.16 in Docker, CPU only.
- **GPU:** the host has an RTX 3060 Laptop (6 GB), but its NVIDIA driver is 546 and Ollama 0.40 needs 550 or newer. The GPU was therefore not used. Updating the driver is an owner decision; profile M/L hardware should be measured on the target server anyway.
- **Network:** models were pulled from the Ollama registry, which is slow from this network (about 3 MB/s). Hugging Face (`hf.co/...` GGUF) works as a fallback.
- **Harness:** `services/ai-gateway/src/bench/llm-bench.ts` (`pnpm --filter @lavin/ai-gateway bench:llm`) over 50 synthetic Persian questions in `services/ai-gateway/bench/fa-questions.json`:
  - 40 facts taken from a short Persian context;
  - 5 questions whose answer is not in the context, where the model must say «در متن نیامده است»;
  - 5 small calculations.
- **Generation settings:** a Persian system prompt; temperature 0; seed 7; at most 128 tokens; 2,048-token context; thinking off.
- **Scoring:** deterministic, after normalizing digits, ی/ک and ZWNJ (`score.ts`). The raw results and every answer are in `docs/poc/llm-results-cpu.json`.

## Results (CPU, 50 questions each)

| Model (Q4, Ollama) | License | Accuracy | Facts (40) | "Not in text" (5) | Arithmetic (5) | Persian script share | TTFT p50 / p95 | Answer p50 / p95 | Tokens/s |
|---|---|---|---|---|---|---|---|---|---|
| **qwen2.5:7b** | Apache-2.0 | **98%** | 100% | 100% | 80% | 0.91 | 2.0 / 2.9 s | 3.1 / 5.2 s | 10 |
| qwen3:8b (thinking off) | Apache-2.0 | 90% | 92.5% | 100% | 60% | 0.92 | 2.5 / 3.5 s | 3.8 / 6.6 s | 9 |
| phi4-mini (3.8B) | MIT | 90% | 97.5% | 100% | 20% | 0.91 | **0.6 / 0.9 s** | **1.1 / 2.4 s** | **18** |

| Embeddings | Dimensions | recall@1 | recall@3 | Latency |
|---|---|---|---|---|
| bge-m3 (F16) | 1024 | 0.90 | 1.00 | 85 ms per text (CPU) |

Each question is matched against 26 distinct Persian contexts.

### Quality notes (from the wrong answers)

- **qwen2.5:7b:** its only miss was 120 ÷ 50, answered as "24" instead of 2.4. Answers are short and stay grounded in the context.
- **qwen3:8b:**
  - It made up a fact: "founded in 1395" when the context says 1398.
  - It said "not in the text" for a contact whose details were there.
  - It answered one question in Latin script ("rubika").

  With thinking turned off it is less reliable than qwen2.5 on this task.
- **phi4-mini:** fast and good on direct facts, but weak at Persian arithmetic. Once it put a Chinese character into a Persian sentence («…به کاربر每یانه»). Use it only for short replies where the facts are given, with an output check for scripts other than Persian/Latin.
- All three models refused correctly on every out-of-context question. That is the most important RAG safety behaviour (ADR-004 §5).

## Recommendation

1. **Profile S (CPU):** default chat model `qwen2.5:7b`. About 3 s for a short grounded answer is acceptable for agent-assist and draft replies. It is not acceptable for real-time chat without streaming, so the AI gateway must stream.
2. **Fast tier:** `phi4-mini` for classification, short replies and routing, where 1 s matters and no arithmetic is involved.
3. **Embeddings:** `bge-m3` (1024 dimensions), which matches `know.chunk.embedding vector(1024)` in migration 0001.
4. **Profile M (GPU, 24 GB):** run the same harness (`BENCH_LABEL=gpu`) with `qwen2.5:14b` and `qwen3:14b` on the target GPU before choosing. That decision stays open until the hardware exists.
5. Model licenses go into the SBOM: Qwen2.5 and Qwen3 are Apache-2.0, Phi-4-mini is MIT, bge-m3 is MIT. Llama-family models were not tested because of their community license restrictions (ADR-004 §2).

## Not covered

- GPU latency, which is blocked by the host driver.
- Load with several concurrent users (NFR-004), to be done with k6 in the hardening epic.
- Long-context RAG quality; this harness uses short contexts by design.
- Reranker `bge-reranker-v2-m3` (profile M).
