# PRISM AI — Inner Application UI Audit & Redesign Plan

## 1. Scope & Non-Negotiable Preservation
- **Frozen Intro & Entry**: `src/components/PrismIntroPage.tsx` (`// FROZEN BY ADMIN PRIYATHAM - DO NOT EDIT WITHOUT ADMIN PROMPT`), `src/prism/*`, and `src/App.tsx` intro route must remain 100% untouched.
- **Preserved Backend & Data**: Express APIs (`server/createAuthApp.ts`, `server/teamRoutes.ts`, `server/groqRoutes.ts`), 7-provider fallback chain (`server/aiProviderChain.ts`, `server/aiProviderRegistry.ts`, `server/aiProviders.ts`), static/OSV/multi-agent analysis (`server/codeAnalysisEngine.ts`), Firebase + SQL + workspace persistence (`src/services/workspaceService.ts`, `src/db/*`), and RBAC team/super-admin controls.

## 2. Current State Findings (Pre-Redesign)

### A. Visual System & Palette Drift
- `src/index.css` and components mix ad-hoc dark surfaces (`#111318`, `#1A1D23`, `#2A2E37`, `#222226`, `#111216`, `#242428`, `#09090b`) instead of a cohesive surface hierarchy.
- **Target Standard**:
  - Main background: `#0B0D10`
  - Secondary panels: `#111419`
  - Elevated panels: `#171B22`
  - Subtle borders: `#272D36`
  - Primary text: `#F4F6F8`
  - Secondary text: `#9BA4B0`
  - Restrained 7-color PRISM gradient strictly for brand marks, active highlights, and primary CTAs; semantic green/amber/red/blue for status.

### B. Emojis & Decorative Unicode Symbols Found
- `src/modules/workspace/AiWorkspaceView.tsx:1425`: `'⚡ Answered by Groq - ...'`
- `server/aiProviderRegistry.ts`: lines 34 (`✦`), 43 (`⚡`), 53 (`◆`), 63 (`◆`), 73 (`◆`), 83 (`☁️`), 92 (`💚`)
- `server/aiProviders.ts`: lines 91 (`✦`), 109 (`⚡`), 124 (`◆`), 139 (`◆`), 154 (`◆`), 169 (`☁️`), 184 (`💚`)
- `server/codeAnalysisEngine.ts:1462`: `'✦ Reviewed by PRISM Static + AI Coordinator'`
- **Fix**: Replace all Unicode glyphs/emojis with clean text strings on the server and Lucide React / official SVG marks (`ProviderIcons.tsx`) in the UI.

### C. Layout, Navigation & Initial Workspace Gaps
- `src/modules/app/PrismAppShell.tsx` uses fixed sidebars without pointer drag splitters or an icon-rail collapsed mode with tooltips.
- Initial workspace view lacks a centered ChatGPT-style prompt hero + 4 real action cards (**Import Repository**, **Upload Code**, **Start Code Review**, **Security Analysis**) that cleanly transitions into the full coding IDE when code/files/repo are loaded.
- Left sidebar lacks explicit grouped sections (**Workspace**, **AI Analysis**, **Development**, **Personal**) with live handlers for Overview, Code Workspace, Projects, Repository, File Explorer, AI Code Review, Security Analysis, Performance Analysis, Code Quality, Analysis History, Pull Requests, GitHub Integration, Tasks, Team Activity, Saved Reports, Documentation, Prompt History, Settings, and Help.

### D. Code Editor & Analysis Engine Gaps
- `src/modules/studio/CodeEditorPane.tsx`:
  - **Bug**: `Math.round((finding.confidenceScore || 0.7) * 100)` on lines 127 & 770 multiplies 0–100 integer confidence scores from `codeAnalysisEngine.ts` (`96`, `92`, `88`, etc.) by 100, displaying `9600%` instead of `96%`.
  - Flat file list lacks hierarchical collapsible folder tree navigation.
  - Missing C/C++ (`.c`, `.h`, `.cpp`, `.hpp`, `.cc`) language detection across `ImportModals.tsx`, `codeSyntax.tsx`, and `server/codeAnalysisEngine.ts`.
  - Missing `Ctrl/Cmd+F` in-file search, brace/block code folding, and drag-and-drop file/ZIP upload directly on the editor and initial workspace.
  - Scanner transparency: `server/codeAnalysisEngine.ts` runs built-in PRISM SAST & Secret rules, Performance/Quality static passes, live OSV.dev advisory API queries, and Multi-Agent AI — local Semgrep/Gitleaks CLIs are not installed in this runtime and must never be misrepresented as running.

### E. Voice Input, Output & Settings Gaps
- Speech recognition (`SpeechRecognition` / `webkitSpeechRecognition`) works in `AiWorkspaceView.tsx` and `VoiceModeModal.tsx`, but:
  - Missing dedicated persisted **Voice Settings** (enable/disable, preferred voice dropdown, speech rate, volume, auto-read responses, auto-send after dictation, input language selector, real microphone permission check).
  - Missing **Pause / Resume** controls on Web Speech TTS playback (`speechSynthesis.pause()` / `speechSynthesis.resume()`).
  - Missing real Web Audio API `AnalyserNode` recording status bar (`VoiceRecordingBar.tsx`) with Stop/Cancel controls synchronized across both Initial Workspace and AI Assistant composers.

## 3. Target Architecture Plan
1. **Shared Theme & Voice Core**: Standardize `src/index.css` tokens (`#0B0D10`, `#111419`, `#171B22`, `#272D36`, `#F4F6F8`, `#9BA4B0`), clean server badge strings, add C/C++ support, and add `src/modules/workspace/voiceSettings.ts` (persisted settings + TTS Pause/Resume controller + Web Audio `AnalyserNode` frequency meter + mic permission check).
2. **Modular IDE Components**:
   - `src/modules/studio/FileExplorerTree.tsx` (hierarchical collapsible folder tree with language icons & finding counts)
   - `src/modules/studio/InitialWorkspaceHero.tsx` (ChatGPT-style empty workspace hero, prompt composer with paste-to-review & drag-drop upload, mic dictation, and 4 real action cards)
   - Upgraded `src/modules/studio/codeSyntax.tsx` & `CodeEditorPane.tsx` (C/C++/Java/Python/JS/TS/HTML/CSS/JSON/Go/Rust highlighting, code folding, `Ctrl/Cmd+F` find bar, line numbers, synced editing, drag-drop upload, fixed confidence `%`, explicit agent statuses, honest scanner badges)
3. **Resizable Shell & Complete Navigation**:
   - `src/modules/app/PrismAppShell.tsx` with pointer-draggable desktop splitters, collapsed icon rail (`64px` with tooltips), grouped 4-section navigation, Repository/PR & Analysis History views, Help modal, and responsive mobile bottom bar (`>=44px` targets).
4. **Full Voice Integration**:
   - `src/modules/workspace/VoiceRecordingBar.tsx`, `src/modules/settings/VoiceSettingsSection.tsx`, updated `AiWorkspaceView.tsx`, `VoiceModeModal.tsx`, and `SettingsView.tsx`.
