// One conversation with the agent in the editor: the log of what was said and done, and the
// turn that is running, if one is. The chat panel shows this state and calls these methods.
// Nothing here touches React or the DOM, so it runs in tests with a scripted model.

import { EventLog, runTurn, type Limits, type Provider, type SessionEvent, type StreamDelta, type TurnResult } from "../../agent";
import type { PlaySession } from "../play";
import type { Editor } from "../store";
import { WORDS } from "../words";
import { editorState } from "./describe";
import { systemPrompt } from "./prompt";
import { sceneTools, type Question } from "./tools";

/** A question from the agent that the user has not answered yet. */
export interface PendingQuestion extends Question {
  readonly id: number;
}

/** What has arrived of the response that is still being written. None of it is in the log yet. */
export interface Streaming {
  readonly text: string;
  /** The tool the model has started to call, if it has. */
  readonly tool: string | undefined;
}

export interface AgentState {
  /** Everything said and done so far, oldest first. A new array whenever it grows. */
  readonly events: readonly SessionEvent[];
  readonly running: boolean;
  readonly streaming: Streaming | undefined;
  readonly question: PendingQuestion | undefined;
}

export interface SessionOptions {
  /** The models to use right now, first choice first. Empty if none is set up. */
  providers: () => Provider[];
  /** An earlier conversation to continue. */
  log?: EventLog;
  limits?: Partial<Limits>;
  /** Plays the game for the agent's `run_game`. Left out where games cannot be played. */
  play?: PlaySession;
  /** For tests: replaces the wait between retries. */
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
}

const NOTHING_YET: Streaming = { text: "", tool: undefined };

export class AgentSession {
  private current: EventLog;
  private state: AgentState;
  private listeners = new Set<() => void>();
  private logListeners = new Set<(log: EventLog) => void>();
  private stopLogging: () => void = () => undefined;
  private turn: AbortController | undefined;
  private waiting: { question: PendingQuestion; resolve: (answer: string) => void }[] = [];
  private questions = 0;

  constructor(
    private readonly editor: Editor,
    private readonly options: SessionOptions,
  ) {
    this.current = options.log ?? new EventLog();
    this.state = { events: [...this.current.all()], running: false, streaming: undefined, question: undefined };
    this.follow();
  }

  // Arrow functions, so they can be handed to React's useSyncExternalStore as they are.
  getState = (): AgentState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  get log(): EventLog {
    return this.current;
  }

  /** Calls `listener` with the log whenever it gains an event or is replaced by a new one, so that it can be saved. */
  onLog(listener: (log: EventLog) => void): () => void {
    this.logListeners.add(listener);
    return () => this.logListeners.delete(listener);
  }

  /**
   * Sends a message and runs the agent until it has answered. Resolves when the turn is
   * over, however it ended; what happened is in the log. Does nothing while a turn is running.
   */
  async send(text: string): Promise<TurnResult | undefined> {
    const userText = text.trim();
    if (this.state.running || userText === "") return undefined;

    const providers = this.options.providers();
    if (providers.length === 0) {
      this.current.append({ type: "user_message", text: userText });
      this.current.append({ type: "notice", code: "error", message: "No model is connected. Choose one in the agent's settings." });
      return { status: "error", rounds: 0 };
    }

    const turn = new AbortController();
    this.turn = turn;
    this.set({ running: true, streaming: NOTHING_YET });
    try {
      return await runTurn({
        log: this.current,
        providers,
        tools: sceneTools(this.editor, { ask: (question, signal) => this.ask(question, signal), play: this.options.play }),
        system: systemPrompt(WORDS),
        userText,
        // The scene as it is at this moment: the user may have edited it by hand since the last turn.
        userContext: editorState(this.editor),
        signal: turn.signal,
        onDelta: (delta) => this.streamed(delta),
        limits: this.options.limits,
        sleep: this.options.sleep,
      });
    } finally {
      this.turn = undefined;
      this.waiting = [];
      this.set({ running: false, streaming: undefined, question: undefined });
    }
  }

  /** Interrupts the turn that is running, whether the model is writing or a tool is at work. */
  stop(): void {
    this.turn?.abort();
  }

  /** Answers the question the agent is waiting on. */
  answer(text: string): void {
    const next = this.waiting.shift();
    if (!next) return;
    this.set({ question: this.waiting[0]?.question });
    next.resolve(text);
  }

  /** Starts a new conversation. The scene is left as it is. */
  reset(): void {
    this.stop();
    this.current = new EventLog();
    this.follow();
    this.set({ events: [] });
    for (const listener of this.logListeners) listener(this.current);
  }

  private follow(): void {
    this.stopLogging();
    const log = this.current;
    this.stopLogging = log.subscribe((event) => {
      // A finished response replaces what was streamed of it, and a retry starts the response again.
      const startsOver = event.type === "assistant_message" || (event.type === "notice" && event.code === "retry");
      this.set({ events: [...log.all()], ...(startsOver && this.state.running && { streaming: NOTHING_YET }) });
      for (const listener of this.logListeners) listener(log);
    });
  }

  private streamed(delta: StreamDelta): void {
    const streaming = this.state.streaming ?? NOTHING_YET;
    if (delta.type === "text") this.set({ streaming: { ...streaming, text: streaming.text + delta.text } });
    else if (delta.type === "tool_call_started") this.set({ streaming: { ...streaming, tool: delta.name } });
    // Reasoning is not shown; the panel already says the agent is thinking.
  }

  private ask(question: Question, signal: AbortSignal): Promise<string> {
    return new Promise((resolve) => {
      const pending: PendingQuestion = { ...question, id: ++this.questions };
      this.waiting.push({ question: pending, resolve });
      this.set({ question: this.waiting[0]!.question });
      // If the turn is stopped, the loop stops waiting on its own. This only takes the question off the screen.
      signal.addEventListener(
        "abort",
        () => {
          this.waiting = this.waiting.filter((entry) => entry.question !== pending);
          this.set({ question: this.waiting[0]?.question });
        },
        { once: true },
      );
    });
  }

  private set(part: Partial<AgentState>): void {
    const next = { ...this.state, ...part };
    const keys = Object.keys(next) as (keyof AgentState)[];
    if (keys.every((key) => next[key] === this.state[key])) return;
    this.state = next;
    for (const listener of this.listeners) listener();
  }
}
