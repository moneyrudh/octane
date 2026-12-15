// Playing the game in the editor. A game is a copy: pressing Play takes the scene as it is,
// hands it to a game host (the sandbox in the editor, see engine/sandbox.ts), and shows what
// the game does in the 3D view in place of the scene. Stop throws the copy away, and the
// scene is exactly as it was. Nothing a game does is ever written to the document.

import type { Shot } from "../engine/render/shots";
import { prepareGame, type PreparedGame } from "../engine/play/prepare";
import { keyName, type Frame, type GameEvent, type GameHost, type GameLink, type GameState, type Hud, type KeyStroke, type RunReport, type ScriptProblem } from "../engine/play/setup";
import { applyCommand, type Command } from "../engine/scene/commands";
import { DEFAULT_CAMERA, findNode, type Scene, type SceneNode } from "../engine/scene/doc";
import type { ScriptChecker } from "../engine/play/setup";
import type { Editor } from "./store";
import { isTyping } from "./ui/keys";

export interface PlayState {
  /** "starting" while the game is being set up, which takes a moment the first time. */
  readonly phase: "stopped" | "starting" | "playing";
  readonly hud: Hud;
  /** Whether the game is still going, or has been won or lost. */
  readonly outcome: GameState;
  /** What went wrong in scripts since the game began, oldest first. */
  readonly problems: readonly ScriptProblem[];
}

const NO_HUD: Hud = { lines: [], message: null };
const STOPPED: PlayState = { phase: "stopped", hud: NO_HUD, outcome: "running", problems: [] };

/** The keys a page would otherwise act on itself: scrolling, moving focus. */
const PAGE_KEYS = new Set(["space", "left", "right", "up", "down", "tab"]);

/** A game being shown: the host's end of it, and the editor's copy of what is in it. */
interface Show {
  readonly link: GameLink;
  readonly camera: string | undefined;
  readonly fov: number;
  stage: Scene;
  ids: readonly string[];
}

export class PlaySession {
  private state: PlayState = STOPPED;
  private listeners = new Set<() => void>();
  private show: Show | undefined;
  /** Goes up whenever a game is started or stopped, so that work begun for an earlier one can tell it is stale. */
  private run = 0;
  private held = new Set<string>();
  private frameRequest = 0;
  private stopWatching: (() => void) | undefined;

  /**
   * @param host where games run. Without one, games cannot be played.
   * @param checker says what is wrong with the syntax of a script, or nothing if it parses. Without one, scripts are not checked until they run.
   */
  constructor(
    private readonly editor: Editor,
    private readonly host: GameHost | undefined,
    private readonly checker?: ScriptChecker,
  ) {}

  getState = (): PlayState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** What is wrong with the syntax of a script, in a line, or undefined if it parses. The script is not run. */
  async check(code: string): Promise<string | undefined> {
    return this.checker?.(code);
  }

  /** Starts the game from the scene as it is now. */
  async start(): Promise<void> {
    if (this.state.phase !== "stopped") return;
    if (!this.host) return this.editor.notify("Games cannot be played here.", "error");
    const run = ++this.run;
    this.set({ ...STOPPED, phase: "starting" });
    let show: Show;
    try {
      show = await this.open(prepareGame(this.editor.getState().scene, this.editor.library));
    } catch (error) {
      if (run === this.run) {
        this.set(STOPPED);
        this.editor.notify(`The game could not start: ${messageOf(error)}`, "error");
      }
      return;
    }
    // Stop was pressed while the game was being set up.
    if (run !== this.run) return show.link.stop();

    this.show = show;
    this.editor.showGame({ scene: show.stage, camera: show.camera, fov: show.fov });
    this.set({ ...STOPPED, phase: "playing" });
    this.listen();
    this.loop(run, performance.now());
  }

  stop(): void {
    if (this.state.phase === "stopped") return;
    this.run++;
    cancelAnimationFrame(this.frameRequest);
    this.stopWatching?.();
    this.stopWatching = undefined;
    this.held.clear();
    this.show?.link.stop();
    this.show = undefined;
    this.editor.showGame(null);
    this.set(STOPPED);
  }

  /**
   * Plays the game for a while with nobody watching, as fast as it will go, pressing the
   * given keys at their times. For the agent, to find out whether what it built works. If
   * there is a 3D view, the end of the run is shown in it for a moment to take pictures.
   */
  async test(seconds: number, strokes: readonly KeyStroke[]): Promise<{ report: RunReport; shots: Shot[] }> {
    if (!this.host) throw new Error("Games cannot be played here.");
    this.stop();
    const show = await this.open(prepareGame(this.editor.getState().scene, this.editor.library));
    try {
      const report = await show.link.run(seconds, strokes);
      this.editor.showGame({ scene: show.stage, camera: show.camera, fov: show.fov });
      this.present(show, report.frame);
      // Through the game's own camera if it has one, and from a corner as well, since a game camera can be badly placed.
      const shots = this.editor.capture(show.camera === undefined ? ["corner"] : ["current", "corner"]);
      return { report, shots };
    } finally {
      show.link.stop();
      this.editor.showGame(null);
    }
  }

  // -------------------------------------------------------------------------
  // Internals
  // -------------------------------------------------------------------------

  private async open(prepared: PreparedGame): Promise<Show> {
    const link = await this.host!(prepared.setup);
    const fov = (prepared.camera === undefined ? undefined : findNode(prepared.stage, prepared.camera)?.camera?.fov) ?? DEFAULT_CAMERA.fov;
    return { link, camera: prepared.camera, fov, stage: prepared.stage, ids: [] };
  }

  /** One frame: ask the game to move on by the time that passed, show what comes back, and ask again. */
  private loop(run: number, last: number): void {
    this.frameRequest = requestAnimationFrame((now) => {
      const show = this.show;
      if (run !== this.run || !show) return;
      show.link.frame((now - last) / 1000, [...this.held]).then(
        (frame) => {
          if (run !== this.run) return;
          this.present(show, frame);
          const problems = frame.problems.length > 0 ? [...this.state.problems, ...frame.problems] : this.state.problems;
          if (frame.problems[0]) this.editor.notify(describeProblem(frame.problems[0]), "error");
          this.set({ phase: "playing", hud: frame.hud ?? this.state.hud, outcome: frame.state, problems });
          if (frame.restart) return void this.restart();
          this.loop(run, now);
        },
        (error: unknown) => {
          if (run !== this.run) return;
          this.stop();
          this.editor.notify(messageOf(error), "error");
        },
      );
    });
  }

  private async restart(): Promise<void> {
    this.stop();
    await this.start();
  }

  /** Brings the 3D view in line with a frame of the game: what was made, removed or recolored, and where everything is. */
  private present(show: Show, frame: Frame): void {
    if (frame.events.length > 0) {
      for (const event of frame.events) show.stage = changed(show.stage, event);
      this.editor.showGame({ scene: show.stage, camera: show.camera, fov: show.fov });
    }
    if (frame.ids) show.ids = frame.ids;
    this.editor.pose(show.ids, frame.transforms);
  }

  /** While a game is played the keyboard is the game's, and an edit to the scene ends the game. */
  private listen(): void {
    const scene = this.editor.getState().scene;
    const unsubscribe = this.editor.subscribe(() => {
      if (this.editor.getState().scene !== scene) this.stop();
    });
    const onKey = (event: KeyboardEvent) => {
      if (isTyping(event.target)) return;
      const down = event.type === "keydown";
      if (event.key === "Escape") {
        if (down) this.stop();
      } else {
        // The browser's own shortcuts are left alone.
        if (event.metaKey || event.ctrlKey || event.altKey) return;
        const key = keyName(event.key);
        if (!key) return;
        if (down) this.held.add(key);
        else this.held.delete(key);
        if (PAGE_KEYS.has(key)) event.preventDefault();
      }
      // The editor's own shortcuts (W for Move, Delete) must not fire while the keys are the game's.
      event.stopImmediatePropagation();
    };
    const onBlur = () => this.held.clear();
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("keyup", onKey, true);
    window.addEventListener("blur", onBlur);
    this.stopWatching = () => {
      unsubscribe();
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("keyup", onKey, true);
      window.removeEventListener("blur", onBlur);
    };
  }

  private set(next: PlayState): void {
    const same = next.phase === this.state.phase && next.hud === this.state.hud && next.outcome === this.state.outcome && next.problems === this.state.problems;
    if (same) return;
    this.state = next;
    for (const listener of this.listeners) listener();
  }
}

/** The game's copy of the scene after something happened in the game. An event that no longer applies changes nothing. */
function changed(stage: Scene, event: GameEvent): Scene {
  try {
    return applyCommand(stage, commandFor(stage, event)).scene;
  } catch {
    return stage;
  }
}

function commandFor(stage: Scene, event: GameEvent): Command {
  if (event.type === "destroy") return { type: "remove_node", id: event.id };
  if (event.type === "look") {
    const node = findNode(stage, event.id);
    const material = event.color !== undefined && node?.material ? { ...node.material, color: event.color } : undefined;
    return { type: "update_node", id: event.id, patch: { ...(event.visible !== undefined && { visible: event.visible }), ...(material && { material }) } };
  }
  // A copy: the same nodes under new IDs, beside the original.
  const ids = new Map(event.ids);
  const top = findNode(stage, event.ids[0]![0]);
  const nodes = event.ids.flatMap(([source, copy], index): SceneNode[] => {
    const node = findNode(stage, source);
    if (!node) return [];
    return [{ ...node, id: copy, parent: index === 0 ? (top?.parent ?? null) : (ids.get(node.parent ?? "") ?? null), children: node.children.flatMap((child) => ids.get(child) ?? []) }];
  });
  return { type: "insert_nodes", nodes, parent: top?.parent ?? null };
}

/** A script's mistake in one line, for a message on screen. */
export function describeProblem(problem: ScriptProblem): string {
  return `${problem.script} on ${problem.object}: ${problem.message}`;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
