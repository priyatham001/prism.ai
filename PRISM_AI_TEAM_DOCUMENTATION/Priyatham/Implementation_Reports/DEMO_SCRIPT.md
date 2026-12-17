# PRISM AI — Live Hackathon Demo Script (Hackoverflow 2K26)

**Duration:** ~3 minutes  
**Presenter:** Priyatham / Team CodeCatalysts  

---

### Step 1 — 2.2s Intro & Pre-Login Start Page (0:00 – 0:25)
1. Open the app to showcase the 2.2-second CSS prism intro (`Get Started` and `Skip Intro` immediately clickable).
2. Click **Get Started** to enter `StartPage`.
3. Point out the 3 specialized agents (**Security**, **Performance**, **Code Quality**), the **Coordinator Agent** badge, and the **Built by students, for students** CodeCatalysts footer.
4. Show **Experience the intro again** or click **View Demo Review** to jump directly into authentication & studio review.

### Step 2 — Authentication & Personalized AI Studio Workspace (0:25 – 0:50)
1. Sign in via **Continue with Google**, **Continue with GitHub**, or Admin credentials (`priyatham`).
2. Highlight the Google AI Studio dark interface (`#0B0D10` / `#111318`) and personalized header (`What can I help with, PRIYATHAM?`).

### Step 3 — Multi-Agent Automated Code Review (0:50 – 1:50)
1. Click **Run Demo Review** (in the Code Studio header or empty state).
2. Show the **5 Severity Summary Cards** (`Critical`, `High`, `Medium`, `Low`, `Info`) and click a card to filter findings interactively.
3. Expand a Security or Performance finding to display:
   - Exact **File + Line Number**
   - **Evidence Code Snippet**
   - **Confidence %** and **Coordinator Deduplication** count
   - **Suggested Fix** diff preview
4. Demonstrate human-in-the-loop governance: click **`[Accept]`** on valid fixes and **`[Reject]`** on false positives (emphasizing PRISM AI never auto-approves or auto-merges).
5. Click **Export Report** (`.md`) and open **Publish to PR** to show the human-confirmed PR summary preview modal.

### Step 4 — 7-Provider Resilient Fallback & Admin Audit Controls (1:50 – 3:00)
1. In the **AI Workspace** provider selector, show `Auto (7-Provider Chain)` starting with **Gemini 2.0 Flash** and failing over cleanly across Groq -> SambaNova -> OpenRouter -> Mistral -> Cloudflare -> NVIDIA.
2. Open **Admin Controls** (`Settings` or header Drawer):
   - Switch to **7 AI Providers** and click **Test Connection** on Gemini / Groq / Cloudflare / NVIDIA.
   - Switch to **Prompt Audit Logs** to inspect recorded prompt IDs, changed modules, and **`[Approve Change]` / `[Revert Change]`** governance buttons.
