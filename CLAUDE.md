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
1. Chat with one model
2. Model picker, hardware detection, suggestions, error handling, crash recovery
3. Saved chat history, encrypted from the start (SQLCipher, key in the OS keychain)
4. Memory across chats (SQLite full-text search first; embeddings only if that isn't good enough)
5. Installers, licence notices (llama.cpp MIT, LLVM OpenMP), security check

## How to work
- Windows first, but keep the code portable to Mac and Linux.
- Check current Tauri and llama.cpp docs rather than relying on memory.
- Add tests as you go, commit after each working step, tell the user exactly how to run and verify.

## Decisions
- Tauri 2 + Svelte 5 + TypeScript; Rust backend. **Under review**, see "Open problem".
- llama.cpp is pinned in `scripts/fetch-engine.mjs` with SHA-256 digests. Vulkan build on Windows and
  Linux (31 MB, all GPU vendors) rather than CUDA (about 650 MB); Metal on Mac.
- The interface never talks to the engine. Rust does, over HTTP with no proxy, no redirects and no TLS
  support compiled in. The key is passed by environment, since command lines are readable.
- `LLAMA_*` variables are removed from the engine's environment so they can't change its settings.
- The engine is in a Windows job object, so it dies even if the app crashes. Mac and Linux still need
  an equivalent.
- `GGML_VK_DISABLE_COOPMAT2=1`: cuts the first-ever shader compile on an RTX 3060 from about 25 s to
  about 5 s, for 0.04 s more on a 1,200-token prompt. `warm_up` does that compile during loading.
- Replies are untrusted: raw HTML is escaped, images become a label, links are shown but not clickable,
  then DOMPurify, then a CSP that blocks all network access.
- Engine output is kept in memory only, for error messages. Never written to disk.
- Thinking is off by default for speed; the Think button turns it on.

## Open problem: WebView2 contacts Microsoft
Measured 2026-12-27, WebView2 159.0.4402.78: about 3 s after every launch its browser process opens a
TLS connection to a Microsoft address (52.96.x / 40.99.x). It ignores `--proxy-server` and
`--host-resolver-rules`, and is absent from Chromium's net log. Crash uploads and SmartScreen are
already off. The contents are unknown. This breaks the "no telemetry" requirement.

## Commands
- `npm run engine`: download the pinned engine (once)
- `npm run app`: run in development
- `npm test`, `npm run check`: interface tests and type check
- `cargo test` in `src-tauri`: backend tests. Set `LAZYAI_TEST_MODEL` to a small GGUF to include the
  real engine
- `npm run tauri build -- --debug --no-bundle`, then `node scripts/check-app.mjs model.gguf`: drives the
  real window with production security settings and records its network connections
