# LazyAI

Private, anonymous desktop chat with local AI models. The user downloads the app, downloads an open
GGUF model, links the two and starts talking. Must look slick and be fast and reliable.
The user monitors and tests; Claude writes the code.

## Requirements

**Privacy and security**
- No accounts, telemetry, analytics or cloud calls.
- The only outbound action is opening a model's Hugging Face page in the user's browser on click, with
  a note that Hugging Face will see their IP address.
- The engine listens only on 127.0.0.1 and requires an API key.
- Remote images and other remote content in replies are blocked.
- Hardware details never leave the computer.

**Chat**
- Streaming replies, a stop button that cancels generation, a chat list, Markdown and code blocks
  without redrawing the whole conversation on every token.
- Clear errors for bad or oversized model files; recovery if the engine crashes.
- Memory across chats: extract short facts locally, add only relevant ones to later prompts, let the
  user view, edit and delete them.

**Model suggestions**
- Detect RAM, CPU, GPU, VRAM and free disk locally. If the GPU is unsupported or undetected, fall back
  to CPU suggestions.
- Curated list shipped in the app: name, GGUF repo, exact file, quantization, download size, estimated
  memory, licence. Verify every entry against Hugging Face while building, never from memory.
- One best fit plus a smaller/faster and a larger/better option, each with a one-line reason. Leave
  headroom for the OS, the app and the context window.
- The user downloads from the model's page and links the file with the file picker.

**Design**: one font (Inter), generous spacing, narrow centred column, muted palette with one accent,
dark mode.

## Build order (stop after each step so the user can test)
1. Chat with one model (done)
2. Model picker, hardware detection, suggestions, error handling, crash recovery (done)
3. Saved chat history, encrypted from the start (SQLCipher, key in the OS keychain) (done).
   The user's own logo replaces the Electron icon (done)
4. Memory across chats, with SQLite full-text search (done)
5. Windows installer, licence notices, security check (done). Mac (Apple Silicon) and Linux installers are built by `.github/workflows/installers.yml` but not tested by hand

## How to work
- Windows first, but keep the code portable to Mac and Linux.
- Check current Tauri and llama.cpp docs rather than relying on memory.
- Add tests as you go, commit after each working step, tell the user exactly how to run and verify.

## Decisions
- **Electron + Svelte 5 + TypeScript**, not Tauri. Step 1 was first built on Tauri (commit 10a08ab), but
  about 3 s after every launch WebView2 opened a TLS connection to Microsoft (52.96.x / 40.99.x,
  measured 2026-12-27) that no setting, proxy or flag stopped. The same check on Electron finds nothing.
  The cost: a bigger download, and Chromium security fixes only arrive with our own releases, so keep
  Electron up to date.
- Everything except the database library is bundled at build time and listed in devDependencies.
- The interface is served from `app://lazyai` with a CSP that blocks all network access. `electron/window.ts`
  also cancels every other request, denies navigation, pop-ups and permissions (except copying), turns off
  the spell checker (it can download dictionaries), points Chromium at a dead proxy, and keeps the browser
  session in memory.
- The interface can only do what `Bridge` in `electron/types.ts` lists. The file dialog runs in the main
  process so the interface can never name a path. Every request checks its sender.
- Only the main process talks to the engine, with `node:http` and its own agent (no proxy, no redirects).
- llama.cpp is pinned in `scripts/fetch-engine.mjs` with SHA-256 digests. Vulkan build on Windows and
  Linux (31 MB, all GPU vendors) rather than CUDA (about 650 MB); Metal on Mac.
- The engine's key is passed by environment, since command lines are readable. `LLAMA_*` variables are
  removed from its environment so they can't change its settings.
- On Windows, Node puts child processes in a job object, so the engine dies even if the app crashes
  (`check-app.mjs` verifies this). Mac and Linux still need an equivalent.
- `GGML_VK_DISABLE_COOPMAT2=1`: cuts the first-ever shader compile on an RTX 3060 from about 25 s to
  about 5 s, for 0.04 s more on a 1,200-token prompt. `warmUp` does that compile during loading.
- Replies are untrusted: raw HTML is escaped, images become a label, links are shown but not clickable,
  then DOMPurify, then the CSP.
- Engine output is kept in memory only, for error messages. Never written to disk.
- Thinking is off by default for speed; the Think button turns it on.
- General adult audience: no content filter. The built-in list has official models only, never "uncensored"
  ones, though users may load any file. A notice under the message box says replies may be wrong or
  inappropriate.
- Hardware comes from `llama-server --list-devices`, so it matches what the engine can really use. Built-in
  graphics ("uma: 1") count as no graphics card.
- `electron/catalog.ts` memory figures were measured with llama.cpp's `llama-fit-params` at a 16K context.
  `electron/suggest.ts` keeps 1.6 GB of graphics memory and 55% of RAM free, and rules out models that
  would be painfully slow.
- "Get it" opens the exact file's page, not the model's main page, because the main page has no obvious
  download button. The main process builds the address from the catalog; the interface only sends an id.
- After a crash the engine restarts once. A second crash within a minute is reported instead.
- Database: `better-sqlite3-multiple-ciphers` (MIT) in SQLCipher 4 format, with a random 256-bit key. Not
  `@signalapp/sqlcipher`, which is AGPL. It's the one runtime dependency, because it has a compiled part.
- The key is protected by Electron's `safeStorage` (async calls only; the sync ones go in Electron 46):
  DPAPI on Windows, Keychain on Mac, a keyring on Linux. On Windows that keeps out other accounts, but not
  other programs running as the same user.
- On Windows, `safeStorage` depends on Chromium's `Local State` file, which first reaches the disk about 10
  seconds after the first launch. Until then the key is `lazyai.key.new`, and a crash means a clean start.
- `openVault` never deletes chats it can't open and never saves unencrypted. If there's no safe place for a
  key, or the chats are locked, the app runs from memory and says so.
- The main process owns conversations (`conversations.ts`) and saves replies every second. The interface only
  shows them. One reply runs at a time; opening another chat doesn't stop it, sending another message does.
- Database changes go in as a new entry in `MIGRATIONS`, never by editing an old one.
- Memory (`memory.ts`, `facts.ts`): the user's own model reads each message they send, 1.5 s after the reply,
  and lists lasting facts as JSON. The worked examples in the prompt matter: without them a 4B model found 2
  facts in 10. `checkFacts` then drops anything it can't trace to the user's words, plus restated requests,
  fiction, passwords and long numbers. Missing a fact is better than inventing one. Replies are never read.
- Recall is full-text search over each fact and the topic words the model gave it, plus `RELATED` words for
  when those miss. The name and reply preferences go into every chat. Facts go in front of the user's message,
  not in the system prompt, so the engine can reuse earlier work. Messages store fact ids, so edits and
  deletions apply to old chats too.
- Learning gives way to the user's next message and is picked up again later. It must use a streaming request:
  otherwise the engine takes up to a second to notice it was cancelled. Without a graphics card, batches are
  128 tokens for the same reason.
- Messages sent while memory is off, or before the feature existed, are never read for facts.
- `warmUp` includes prompts of 2 and 8 tokens because each needs shaders that take 6 to 12 s to compile the
  first time (4B model, RTX 3060). To test with a cold shader cache, run a renamed copy of the engine.
- The installer is made by electron-builder (settings in `package.json`): per user, unsigned, Electron fuses set.
  Licences ship as `LICENSES.chromium.html`, `resources/engine/LICENSE-*` and `resources/LICENCES.txt`. A library
  newly bundled into the app must be added to `scripts/licences.mjs`.

## Layout
- `electron/`: main process (`main`, `window`, `engine`, `chat`, `http`, `gguf`, `hardware`,
  `catalog`, `suggest`, `library`, `store`, `vault`, `conversations`, `memory`, `facts`), `preload`, shared `types`
- `src/`: interface. `engine/`: downloaded llama.cpp (not in Git). `design/logo.png`: the user's logo.
  `build/`: icons made from it by `npm run icons`, on a light tile because the navy half vanishes on a dark
  taskbar

## Commands
- `npm install`, then `npm run engine`: set up (once)
- `npm run app`: build and run
- `npm test`: all tests, run inside Electron's Node (the database crashes in Node older than 22.14). Set `LAZYAI_TEST_MODEL` to a small GGUF to include the real engine
- `npm run check`: type check
- `npm run build`, then up to three at once (Windows, about a minute, separate settings folder; more than
  three engines overflow a 6 GB card, and `npm test` with a model counts as two):
  - `node scripts/check-app.mjs model.gguf`: chat, security and network connections
  - `node scripts/check-models.mjs model.gguf`: first run, model list, remembering, crash recovery
  - `node scripts/check-history.mjs model.gguf`: saved chats, encryption on disk, crashes, a broken key
  - `node scripts/check-memory.mjs model.gguf`: learning, using, editing and forgetting facts
  - Run them after touching the window, engine or Electron version
- `npm run installer`: makes `release/LazyAI-Setup-<version>.exe`. Then `node scripts/check-package.mjs model.gguf`
  checks the packaged app
- `node scripts/check-catalog.mjs`: checks the model list against Hugging Face. Run before every release
