# octane

A browser-based 3D game editor with a built-in, first-principles AI agent. The user describes what they want; the agent edits the scene, generates low-poly models, writes game scripts and tests the result. The user can do all of the same things by hand.

The product bar is: a clean UI, a fast agent, and results that are fun to show. No agent frameworks and no provider SDKs: the loop, provider calls and tools are written by hand.

## Stack

- **Language:** TypeScript everywhere (agent, engine, editor, game scripts are JavaScript).
- **UI:** React + Tailwind. A clean, minimal UI is a hard requirement, not polish for later.
- **Rendering:** Three.js. It draws on the GPU (WebGL today; its WebGPU renderer is an option later).
- **Physics:** Rapier (`@dimforge/rapier3d`). Don't write a physics engine.
- **Build/test defaults:** Vite, Vitest. Change these only with a reason.
- **LLM providers:** called with raw `fetch`. Three adapters: Anthropic, OpenAI-compatible (also covers DeepSeek, OpenRouter, Ollama, Groq), Google Gemini.
- **Desktop app:** the same web app in a wrapper, later. Electron vs Tauri is undecided.

## Layout (proposed)

```
src/
  agent/    loop, provider adapters, tools, event log. No React or Three.js imports
            in the loop or adapters, so they can be tested headless.
  engine/   scene model, Three.js renderer, Rapier physics, script runtime, play mode
  editor/   React UI: viewport, scene tree, inspector, asset panel, agent side panel
```

## Core design decisions

- **The scene is data.** A scene is a plain serializable document (objects, transforms, meshes, materials, attached scripts). Three.js objects are a view derived from it, never the source of truth.
- **One command layer.** Agent tool calls and manual edits (gizmos, drag and drop, inspector fields) go through the same commands. Every command is recorded, so undo/redo and fork cover both.
- **Sessions are an append-only event log.** Events have IDs and a schema version. Never mutate past events. Streaming token deltas are not logged; the completed message is.
- **The model's context is a view of the log, not the log.** Compaction and truncation of large tool output change the view only.
- **The agent runs in the page.** There is no server. Users bring their own API key (or connect OpenRouter, or use a local Ollama). Keys are stored locally, sent only to their provider, and never logged.
- **No consumer-subscription logins.** Don't use Claude Pro/Max or similar plan credentials in this app; it breaks provider terms.
- **Provider abstraction:** one internal message/tool-call format plus an opaque per-provider passthrough field (for reasoning blocks and similar). The rest of the code never touches provider wire types.
- **Fallbacks:** the user sets an ordered model chain. On rate limit, overload or timeout: retry, then move to the next model, at a turn boundary only, and record the switch as an event.
- **Streaming, cancellation and retries are part of the loop from the start.** The user can interrupt mid-turn or mid-tool-call.
- **The agent must be able to see and check its work:** viewport screenshots from several angles, scene queries, and (later) a bot player in play mode.
- **Models are generated as code,** not raw vertex lists: the agent writes programs against a small geometry library (primitives, extrude, mirror, cut). Low-poly is the art style.
- **Game scripts are JavaScript files attached to objects,** hot-reloaded, and run isolated from the editor with access only to the API we expose.
- **`ask_user` is a tool.** The agent can ask for a choice (a folder, a font, one of three options) and the UI renders it properly.
- **Approval is required** for anything that reaches outside the scene (local files, network, desktop-only shell access).

## Look and feel

- **Audience:** teens and people in their 20s first, with kids welcome. Friendly, not childish, and not a pro-tool look.
- **One look: dark grey with an orange accent.** There is no light theme and no theme switch. The reference is `docs/design/studio-look.html` (open it in a browser; also at https://claude.ai/artifact/3N8QdXhXLBGU2HMuVif9Wa).
- **Junior mode (later, working name):** a setting for younger kids that swaps the colors and the words, using `docs/design/junior-look.html` (https://claude.ai/artifact/9SZnu7mz8rLgMYjA8VVmwk). Same app, same layout, same features: never a second build or a second set of components.
- **So nothing is hardcoded in a component:**
  - Colors, fonts, radii and shadows are tokens in `src/editor/index.css`. Components use the token classes (`bg-panel`, `text-dim`, `border-line`), never a hex value.
  - The names of things (tools, shapes, panels, properties, hints) come from `src/editor/words.ts`. The agent's prompt will read the same table, so it calls things what the UI calls them.
  - The colors and finishes offered for objects are in `src/editor/palette.ts`. These belong to the scene, not the theme.
- Shared class strings are in `src/editor/ui/buttons.tsx`, `fields.tsx` and `panels.tsx`. Reuse them before writing a new button or field.
- **Show a mockup before changing the look.** Add it to `docs/design/` once it is agreed.

## Roadmap (in order)

1. **Agent core, headless:** loop, Anthropic + OpenAI-compatible adapters, streaming, cancellation, event log, a couple of trivial tools. Runnable from a script, tested against recorded responses.
2. **Editor shell:** scene model, viewport, scene tree, inspector, transform gizmos, drag-and-drop import, undo/redo.
3. **Agent in the editor:** side panel chat, scene tools, screenshots, `ask_user`.
4. **Model generation:** geometry library, render-look-revise loop.
5. **Behaviour:** script runtime, play mode, Rapier physics.
6. **Bot playtester:** the agent presses play and checks the scene works.
7. **Share and ship:** export a game as a web page, Gemini adapter, fallback chains, desktop wrapper.

A small eval suite (fixed prompts, checked scene outcomes) should exist by the end of step 3 and grow from there.

Parked ideas: background "characters" (long-running agents with triggers and scoped permissions), model racing, a cost meter per task, video-clip and game-mod skills, Blender import, a remote daemon for cross-device access.

## Working rules

- After changes, run the typecheck, linter and tests. Fix all errors and warnings before calling a change done.
- Write tests for the agent core (event log, adapters, tool parsing, fallbacks). Never make real API calls in tests; use recorded responses.
- Never hardcode or log API keys.
- Keep the agent fast: measure time to first token and avoid blocking the render loop.
