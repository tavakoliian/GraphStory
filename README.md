# GraphStory — Intelligent Code Architecture Narrator & Interactive Walkthrough

**GraphStory** turns **Graphify** outputs (`graph.html` and `GRAPH_REPORT.md`) together with your project's real source code into a **Persian audio architecture story**, **structured architectural chapters**, an **ordered animated request-flow diagram**, and **line-by-line causal code explanations**.

---

## Key Features

### 1. Direct Project Folder Loading & Graphify Parsing
- Open or drag & drop any local project folder directly in the browser.
- Automatically parses graph nodes, edges, and legend metadata (`RAW_NODES`, `RAW_EDGES`, `LEGEND`) from `graphify-out/graph.html`, plus project summaries, hubs (*God Nodes*), surprising connections, and module communities from `graphify-out/GRAPH_REPORT.md`.
- Automatically skips heavy or non-source directories and lockfiles (`node_modules`, `.git`, `dist`, `build`, etc.).
- Builds a compact structural digest client-side before sending requests to the AI backend.

### 2. Three Analysis Depth / Reasoning Plans
Choose the right speed-vs-depth tradeoff right on the opener screen:
- **Fast Plan (`low`)**: Focuses on primary entry files and core paths for a quick summary and 4–6 key features (~5–10s).
- **Balanced Plan (`medium`)**: Standard balance of architectural precision, storytelling depth, and speed for 6–10 features (~12–25s).
- **Deep Plan (`high`)**: Explores cross-module dependencies and granular execution paths across 8–12 detailed features (~25–50s).

### 3. Multi-Provider AI Support (Gemini / OpenAI / Anthropic)
Configure your preferred AI provider from the top-bar **Model Settings** modal:
- **Gemini** (default studio model `gemini-4-hydrogen`, supporting `GEMINI_API_KEY` on the server or a custom browser session key).
- **OpenAI** and OpenAI-compatible endpoints (supports custom `Base URL`, reasoning models, and chat models such as `gpt-4o`).
- **Anthropic** and compatible gateways (supports custom `Base URL` and models such as `claude-sonnet-4-20250514`).
- Built-in **connection check & model discovery**, live NDJSON progress streaming (`application/x-ndjson`), JSON repair for truncated streams, and automatic non-streaming recovery if an upstream stream stalls.

### 4. Persian Audio Overview Story (TTS)
- Generates a cohesive Persian architectural narrative and chapter breakdown explaining what problem the application solves, why its layers exist, and how requests flow end-to-end.
- Synthesizes high-clarity Persian audio using `gemini-3.8-flash-lite-tts` with:
  - 5 selectable narrators: `Kore`, `Zephyr`, `Puck`, `Charon`, and `Fenrir`
  - Playback speed controls (`0.9x`, `1x`, `1.15x`) and scrubbable timeline
  - One-click **`WAV` audio download**

### 5. Interactive "Features & Code Flow" Studio
- Searchable, category-filterable feature list in the sidebar.
- **Ordered Serpentine Flow Diagram (`AnimatedFlowGraph`)**:
  - Renders a clean RTL serpentine S-flow from request entry (`entry`) through execution steps (`execution`) to final output (`completion`).
  - Animated signal pulse along active transitions, color-coded step states, toggleable dependency context nodes, hover tooltips, zoom, and pan controls.
- **Synchronized Code & Causal Explanation Panel (`SynchronizedCodePanel`)**:
  - Displays real source snippets with exact line numbers (or reconstructed pseudocode when running in graph-only preview mode).
  - Provides **line-by-line causal explanations in Persian** explaining *what* each line operates on, *why* it is needed, and *what* it passes forward—going beyond simply repeating symbol names.
  - Highlights and scrolls to active code lines in sync with step audio playback, with optional auto-advance across steps.
- Streams real-time step-extraction progress (`elapsedSeconds`, discovered step count), aborts in-flight requests automatically when switching features, and provides a one-click **Retry** button on transient errors.

### 6. Real-Time Transfer & Network Telemetry + Light/Dark RTL UI
- Measures upload and download throughput before transmitting the project digest, displaying live stage progress and ETA.
- Full RTL layout with **Light** and **Dark** theme support.

---

## Generating Graphify Files (`graphifyy`)

Before opening a project in **GraphStory**, your project root must contain `graphify-out/graph.html` and `graphify-out/GRAPH_REPORT.md`. Follow these steps to generate them locally without spending any AI tokens:

```bash
# 1) Install Graphify — note the package name is graphifyy (with two "y"s)
uv tool install graphifyy

# 2) Navigate into your project directory
cd your-project

# 3) Extract a code-only graph locally (no AI, zero tokens)
graphify extract . --code-only

# 4) Build the visual graph (graph.html) and report (GRAPH_REPORT.md) without LLM labeling
graphify cluster-only . --no-label

# 5) Optional: Integrate with Claude Code (adds CLAUDE.md rule + pre-Glob/Grep hook)
graphify claude install

# 6) Optional: Auto-update the graph after every commit and branch switch
graphify hook install
```

Whenever you modify code and do **not** have the git hook installed, incrementally update only the changed files (still without any LLM calls):

```bash
graphify update .    # Changed files only, no LLM needed
```

Keep the internal cache out of version control while committing the generated graph and report:

```bash
# 7) Ignore Graphify's cache directory; commit graphify-out/graph.html & GRAPH_REPORT.md
echo "graphify-out/cache/" >> .gitignore
```

Once `graphify-out/graph.html` and `graphify-out/GRAPH_REPORT.md` exist in your project folder, open that root project folder inside GraphStory.

---

## Tech Stack & Project Structure

- **Frontend**: React 19, TypeScript, Vite, Tailwind CSS v4, Lucide Icons
- **Backend**: Express (`server.ts`) mounting Vite middleware in development and serving `dist/` in production
- **AI & Audio**: `@google/genai` (Gemini Interactions API & `gemini-3.8-flash-lite-tts`) + unified streaming & fallback clients for OpenAI and Anthropic

```text
.
├── server.ts                          # Express server & API routes
├── serverProviders.ts                 # Streaming, timeout/abort handling, and fallback across Gemini/OpenAI/Anthropic
├── serverHelpers.ts                   # SSE/NDJSON parsers, JSON repair, and response normalization
├── index.html                         # HTML entry point & metadata
├── src/
│   ├── App.tsx                        # Top-level studio state, folder pipeline, and tab routing
│   ├── types/
│   │   └── graphify.ts                # Core TypeScript types for Graphify graphs and walkthroughs
│   ├── components/
│   │   ├── TopBar.tsx                 # Navigation tabs, theme toggle, and AI settings trigger
│   │   ├── ProjectOpener.tsx          # Graphify prerequisite note, 3 reasoning plans, folder picker & progress UI
│   │   ├── OverviewStoryPlayer.tsx    # Persian overview audio story player & architectural chapters
│   │   ├── FeatureWalkthroughStudio.tsx # Dual-stage feature explorer with NDJSON streaming & caching
│   │   ├── AnimatedFlowGraph.tsx      # Interactive RTL serpentine SVG flow diagram
│   │   ├── SynchronizedCodePanel.tsx  # Real code viewer, causal line explanations & synced narration controls
│   │   └── ModelSettingsModal.tsx     # Provider, API key, custom Base URL & model selector modal
│   └── utils/
│       ├── graphifyParser.ts          # graph.html & GRAPH_REPORT.md parser + subgraph extractor
│       ├── projectFolderReader.ts     # Folder reader, code indexer & prioritized 24k-char source context builder
│       ├── flowGraphLayout.ts         # Deterministic collision-free RTL serpentine graph layout engine
│       ├── aiProviderSettings.ts      # Local/session storage persistence for AI provider configs
│       ├── reasoningPlans.ts          # Definitions for Fast (low), Balanced (medium), and Deep (high) plans
│       ├── uploadClient.ts            # XHR upload & NDJSON stream reader with speed/ETA tracking
│       ├── uploadProgress.ts          # Progress calculation & human-readable formatting helpers
│       ├── pathFilter.ts              # Ignored directories and lockfile filters
│       └── theme.ts                   # Light/dark theme persistence & DOM helpers
└── *.test.ts / src/utils/*.test.ts    # Unit tests (node:test via tsx)
```

---

## Backend API Endpoints

| Method | Endpoint | Description |
| --- | --- | --- |
| `GET` | `/api/health` | Health check and whether a server `GEMINI_API_KEY` is configured |
| `GET` / `POST` | `/api/network-probe` | Measures browser ↔ server download and upload bandwidth |
| `POST` | `/api/provider/check` | Verifies credentials/Base URL and fetches available models for the selected provider |
| `POST` | `/api/analyze-project` | Streams NDJSON progress + project overview story, chapters, and extracted features |
| `POST` | `/api/analyze-feature` | Streams NDJSON progress + ordered walkthrough steps, snippets, and line-by-line explanations |
| `POST` | `/api/narrate` | Synthesizes Persian speech via `gemini-3.8-flash-lite-tts` and returns Base64 `audio/wav` |

---

## Prerequisites & Environment Variables

- **Node.js** (v20+ recommended) and `npm`
- A **Gemini API Key** (for default project analysis and Persian TTS narration) and/or **OpenAI** / **Anthropic** API credentials

Create a `.env` or `.env.local` file based on `.env.example`:

```env
GEMINI_API_KEY="YOUR_GEMINI_API_KEY"
APP_URL="http://localhost:3000"
```

---

## Local Setup, Build & Testing

```bash
# Install dependencies
npm install

# Start development server (Express + Vite on port 3000)
npm run dev
```

### Additional Scripts

```bash
# Type-check with TypeScript
npm run lint

# Build frontend bundle into dist/
npm run build

# Run production server
npm run start

# Run all unit tests
npx tsx --test *.test.ts src/**/*.test.ts
```
