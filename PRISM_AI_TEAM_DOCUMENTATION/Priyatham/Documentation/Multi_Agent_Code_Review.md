# PRISM AI — Multi-Agent Automated Code Review Pipeline (PS-004)

**Team CodeCatalysts:** Sujith (Leader), Avinash, Vikas, Priyatham (Admin / Super Admin)  
**Event:** Hackoverflow 2K26 · 18–19 Dec 2026 · SRKR Coding Club, Bhimavaram  
**Tagline:** Built by students, for students

---

## 1. Core Architecture & Multi-Agent Roles

PRISM AI is a multi-agent automated code review platform where specialized agents inspect code changes in parallel and a Coordinator Agent synthesizes a unified, human-controlled review report:

1. **Security Agent**
   - Detects SQL injection vectors, hardcoded API keys/secrets, unsafe `eval` / `innerHTML` / XSS patterns, and hardcoded credentials.
2. **Performance Agent**
   - Flags nested loops (`O(n^2)`+), N+1 query patterns, synchronous blocking I/O, large file bottlenecks, and inefficient operations.
3. **Code Quality Agent**
   - Identifies duplicated blocks, overly long functions, poor naming, readability issues, and maintainability hazards.
4. **OSV Dependencies Agent**
   - Audits manifest dependencies (`package.json`, `requirements.txt`, etc.) against known vulnerability advisories.
5. **Coordinator Agent**
   - Distributes source files across agents, deduplicates overlapping findings across the same file/line range, assigns normalized Severity (`Critical`, `High`, `Medium`, `Low`, `Info`) and Confidence (`0–100%`), attaches provider attribution badges, and compiles the final report.

---

## 2. Mandatory Human-in-the-Loop Policy

- PRISM AI **never** auto-approves or auto-merges code.
- Every finding requires explicit human action: **`[Accept]`** or **`[Reject]`**.
- Every finding displays:
  - File name & Line number
  - Evidence (syntax-highlighted code snippet)
  - Explanation & Remediation impact
  - Severity & Confidence %
  - Suggested Fix (with before/after diff preview)
- Publishing to a Pull Request opens a human-confirmed preview modal summarizing accepted/rejected findings before anything leaves the studio.

---

## 3. 7-Provider Silent Fallback Pipeline

All AI requests go through backend routes (`/api/ai/chat`, `/api/ai/chat/stream`). Provider keys are read exclusively from server `.env` variables and never exposed to the client.

| Priority | Provider | Model | Env Variable(s) | Attribution Badge |
| :--- | :--- | :--- | :--- | :--- |
| 1 (Primary) | **Gemini** | `gemini-2.0-flash` | `GEMINI_API_KEY` | `✦ Answered by Gemini - 2.0 Flash` |
| 2 (Backup 1) | **Groq** | `llama-3.3-70b-versatile` | `GROQ_API_KEY` | `⚡ Answered by Groq - Llama 3.3` |
| 3 (Backup 2) | **SambaNova** | `Meta-Llama-3.1-70B-Instruct` | `SAMBANOVA_API_KEY` | `◆ Answered by SambaNova - Llama 3.1 70B` |
| 4 (Backup 3) | **OpenRouter** | `meta-llama/llama-3.1-8b-instruct:free` | `OPENROUTER_API_KEY` | `◆ Answered by OpenRouter - Llama 3.1 Free` |
| 5 (Backup 4) | **Mistral** | `mistral-small-latest` | `MISTRAL_API_KEY` | `◆ Answered by Mistral - Small` |
| 6 (Backup 5) | **Cloudflare** | `@cf/meta/llama-3.1-8b-instruct` | `CLOUDFLARE_API_KEY` + `CLOUDFLARE_ACCOUNT_ID` | `☁️ Answered by Cloudflare - Llama 3.1` |
| 7 (Backup 6) | **NVIDIA NIM** | `meta/llama-3.1-70b-instruct` | `NVIDIA_API_KEY` | `💚 Answered by NVIDIA - Llama 3.1 70B` |

- **Timeout Budget:** 30s per provider, 90s total chain budget.
- **Resilience:** Missing keys are skipped silently; `429` / timeout / `5xx` errors trigger live SSE status updates (`"Gemini busy... switching to Groq..."`) before seamlessly completing via the next available provider.
