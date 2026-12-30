# octane

A browser-based 3D game editor with a built-in, first-principles AI agent. The user describes what they want; the agent edits the scene, generates low-poly models, writes game scripts and tests the result. The user can do all of the same things by hand.

The product bar is: a clean UI, a fast agent, and results that are fun to show. No agent frameworks and no provider SDKs: the loop, provider calls and tools are written by hand.

## Stack

- **Language:** TypeScript everywhere (agent, engine, editor, game scripts are JavaScript).
- **UI:** React + Tailwind. A clean, minimal UI is a hard requirement, not polish for later.
- **Rendering:** Three.js. It draws on the GPU (WebGL today; its WebGPU renderer is an option later).
- **Physics:** Rapier (`@dimforge/rapier3d-compat`, the build with its WebAssembly inside the script, because the sandbox can load nothing). Don't write a physics engine.
- **Joining and cutting shapes:** `three-bvh-csg`. Don't write one. Import it by its full path (`three-bvh-csg/src/index.js`); its default entry for Node loads a second copy of Three.js.
- **Build/test defaults:** Vite, Vitest. Change these only with a reason.
- **LLM providers:** called with raw `fetch`. Three adapters: Anthropic, OpenAI-compatible (also covers DeepSeek, OpenRouter, Ollama, Groq), Google Gemini.
- **Desktop app:** the same web app in a wrapper, later. Electron vs Tauri is undecided.

## Layout

```
src/
  agent/    loop, provider adapters, tools, event log. No React or Three.js imports
            in the loop or adapters, so they can be tested headless.
  engine/   scene model, Three.js renderer, Rapier physics, script runtime, play mode
    model/  models built by programs: the shapes, joining and cutting, and the builder
            that turns a program's recorded steps into a mesh
    play/   the game: physics, scripts and the fixed-step loop (game.ts), what scripts can
            do (reference.ts, which is part of the agent's prompt), and the step that
            turns a scene into game data (prepare.ts)
    sandbox.ts  where code the editor did not write runs: model programs and games
  editor/   React UI: viewport, scene tree, inspector, asset panel, agent side panel
    agent/  the agent in the editor: its scene tools, its prompt, the scene written out
            for the model, the session behind the chat panel, model settings. No React.
  evals/    fixed requests to the agent with checks of the scene they leave behind
scripts/    `npm run chat` (terminal chat with the core), `npm run eval` (the eval suite)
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
- **Models are generated as code,** not raw vertex lists: the agent writes programs against a small geometry library (primitives, extrude, lathe, tube, hull, mirror, cut). Low-poly is the art style. The program is stored in the scene as an asset; the mesh is built from it and never saved, so the scene stays data and undo covers models too.
- **A program only records what it asks for.** Each call (`box`, `.move`, `subtract`) writes down a step and returns a token. The run gives back the list of steps as text, and the editor checks every step and builds the geometry itself, under limits on steps, triangles and time. What the agent can call is in `MODEL_API` in `src/engine/model/program.ts`, which is part of the system prompt.
- **Code we did not write runs in the sandbox, never in the page.** `src/engine/sandbox.ts`: a frame with `sandbox="allow-scripts"` (its own origin, so no access to the page, the project or the API key), a content security policy that allows no connections, and a fresh worker per run that is stopped when its time is up. A project opened from someone else brings its programs with it, so this holds for every program, not only the agent's. Games run behind the same walls: the whole game (physics and scripts) is one worker in that frame, and only plain data crosses, keys in and positions out.
- **Game scripts are JavaScript attached to objects,** stored in the scene as assets, and run isolated from the editor with access only to the API we expose: `self`, `game`, `input` and `props` (see `Thing` in `src/engine/play/game.ts`). When that API changes, `GAME_API` in `reference.ts` changes with it, since that is how the agent knows it.
- **A game is a copy of the scene.** Play takes the scene as it is; nothing a game does is written to the document, and Stop shows the scene again exactly as it was. An edit while a game is running ends the game.
- **The game runs in fixed steps of 1/60 s,** physics and scripts both, so a run is the same at any frame rate and can be played with nobody watching: that is how the agent's `run_game` and the eval checks work.
- **The game's worker is bundled as text** by the plugin in `vite.config.ts` (`virtual:play-runtime`), because the sandbox has to be handed its code. Nothing under `src/engine/play` that the worker imports may import from the editor or from Three.js.
- **`ask_user` is a tool.** The agent can ask for a choice (a folder, a font, one of three options) and the UI renders it properly.
- **The agent is told the scene with every message.** The state of the editor (scene and selection) is attached to each user message, because the user edits by hand between turns. The system prompt never changes, so providers can cache it.
- **One tool call is one undo step,** applied as a whole or not at all. A call that changes many objects is a single batch command.
- **Pictures stay in the model's context once sent.** Dropping old ones would edit the history, which breaks provider caching and Anthropic's check on replayed thinking. They are small (768 px) instead.
- **A change is shown, not just made.** What the agent adds grows in, what it removes shrinks away, and what it changes eases over with a short glow; the scene tree lights the same rows. This is in the view only (`src/engine/render/effects.ts`): the document changes at once, so undo, saving and the agent never wait, and the agent's pictures always show the finished state. The editor decides how much to make of each change (`Editor.touchOf`): the full effect for the agent and for anything added or removed, a plain ease for the user's own single edits, nothing while the user is dragging or scrubbing, a quiet version for undo and redo, and nothing in a game. The agreed look is `docs/design/change-effects.html`.
- **The user and the agent work on the scene at the same time.** While a turn runs (`Editor.beginTurn` to `endTurn`):
  - **Objects appear as the agent writes them.** The arguments of an `add_objects` call are read as they stream (`src/editor/agent/preview.ts`) and each finished object is shown at once, a group only when its parts have arrived. These are previews (`EditorState.preview`): drawn and listed, never in the document. When the call lands, the same objects go in; if it fails or is stopped, they are gone.
  - **What the agent touches is locked to the user** (`EditorState.locks`, `Editor.isLocked`) until the turn ends, however it ends. The editor sets the locks from the agent's own commands. Everything else stays the user's, and looking is never blocked.
  - **The agent is told what the user did meanwhile,** with its next tool result (`AgentSession.withUserEdits`), and a call on an object the user changed since the agent last saw it is refused once with the reason.
  - **Undo and redo wait for the turn.** Afterwards the whole turn can be taken back as one undo step (`Editor.undoTurn`), which leaves the user's own edits alone. A turn is never reverted by itself.
  - **What the agent holds is shown** by a line of light climbing it (`src/engine/render/hold.ts`) and a lit lock on its row. Previews are also slightly see-through.
- **Approval is required** for anything that reaches outside the scene (local files, network, desktop-only shell access).

## Look and feel

- **Audience:** teens and people in their 20s first, with kids welcome. Friendly, not childish, and not a pro-tool look.
- **Motion explains a change; it is never decoration.** The more often something is done, the less it animates, and nothing may lag behind the user's hand. With the system's "reduce motion" setting on, nothing travels or grows.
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
6. **Show what changed:** an edit by the agent should not land in a single frame. An object it adds grows in from nothing, one it removes shrinks away, and one it changes eases to its new place, size or color with a short glow around it; its row in the scene tree lights up at the same moment. These are effects in the editor's view only: the document changes at once, as now, so undo, saving and the agent's next step never wait for them. The agent's pictures and `run_game` show the finished state, never a half-way frame. No effects during a game, with "reduce motion" on, or when one call changes many objects (those fade together). Mockup first.
7. **Work alongside the agent:** while a turn runs, objects appear as the agent writes them instead of when its call ends (read out of the streamed tool call and drawn as previews, which are not in the document until the call lands and vanish if it fails or is stopped). An object the agent has touched is locked to the user until the turn ends, however it ends: finished, stopped, failed or offline. The editor sets the locks from the agent's own commands; the agent does not ask for them. What the user changes meanwhile is recorded in the session log and told to the agent, and a call on an object the user changed since the agent last saw it is refused with the current facts. Undo and redo wait for the turn. Mockup first.
8. **Bot playtester:** the agent presses play and checks the scene works.
9. **Many chats:** several conversations per project, with a list to switch between them, rename and delete. A chat is already an append-only event log, so it is stored as one record per event (and exported as `.jsonl`, one event per line), never as one growing blob. Chats live in the browser, as the project does. Every chat and every event has an ID that is unique everywhere, so two copies of a chat can always be merged by taking the events of both. Accounts are not decided and need a server, which this app does not have; if they come, the plan is local first: without an account everything stays on the device, and on signing in the user is asked once whether to keep the chats already on the device, which are then merged in by ID, with nothing lost and nothing duplicated. API keys are never synced.
10. **Share and ship:** export a game as a web page, Gemini adapter, fallback chains, desktop wrapper.

The eval suite (fixed prompts, checked scene outcomes) is in `src/evals` and should grow with every step.

Parked ideas: background "characters" (long-running agents with triggers and scoped permissions), model racing, a cost meter per task, video-clip and game-mod skills, Blender import, a remote daemon for cross-device access.

## Working rules

- After changes, run the typecheck, linter and tests. Fix all errors and warnings before calling a change done.
- Write tests for the agent core (event log, adapters, tool parsing, fallbacks). Never make real API calls in tests; use recorded responses.
- `npm run eval` runs the eval suite against a real model with the user's key, which costs money. Run it only when the user asks. When a case is added or its check changes, give it a right and a wrong script in `src/evals/cases.test.ts`, so the check itself is tested without a model.
- When the sandbox or what a program can call changes, check in a real browser that a program still cannot reach the network or the page's storage. The same goes for game scripts. The unit tests run programs and games under Node's `vm`, which shows that they work, not that the walls hold.
- To work on the editor without paying a provider, choose "Practice (no model, free)" as the agent's provider in a development build. It plays fixed turns through the real loop and tools (`src/editor/agent/practice.ts`): a street, a long forest, a call that fails, a change to the selected object, a question. It tests the editor, not a model's judgment. When a behaviour needs a new kind of turn to be seen, add one there.
- Never hardcode or log API keys.
- Keep the agent fast: measure time to first token and avoid blocking the render loop.
