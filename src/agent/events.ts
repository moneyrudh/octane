// A session is an append-only list of events. Nothing in it is ever changed or removed.
// What the model sees is built from this list on every call (see context.ts), so trimming
// or summarising the model's view never loses history.

import type { AssistantBlock, ImagePart, StopReason, Usage } from "./types";

/** Bump this when the shape of an event changes, and migrate old logs on load. */
export const SCHEMA_VERSION = 1;

/** Fields the log fills in for every event. */
interface EventMeta {
  id: string;
  /** Position in the log, starting at 0. */
  seq: number;
  /** ISO 8601 timestamp. */
  time: string;
  v: typeof SCHEMA_VERSION;
}

export interface UserMessageEvent extends EventMeta {
  type: "user_message";
  text: string;
  /**
   * What the app told the model along with the message, such as the state of the editor at
   * that moment. The model sees it after the text; the user is shown only the text.
   */
  context?: string;
}

/** A complete model response. Streaming deltas are not logged, only this. */
export interface AssistantMessageEvent extends EventMeta {
  type: "assistant_message";
  provider: string;
  model: string;
  blocks: AssistantBlock[];
  stopReason: StopReason;
  usage: Usage;
  /** Milliseconds from sending the request to the first streamed output, and to the end. */
  timing: { firstTokenMs: number | null; totalMs: number };
}

export interface ToolResultEvent extends EventMeta {
  type: "tool_result";
  toolCallId: string;
  toolName: string;
  content: string;
  isError: boolean;
  /** Pictures the tool returned, such as screenshots. */
  images?: ImagePart[];
  durationMs: number;
}

export type NoticeCode =
  | "retry"
  | "model_switch"
  | "cancelled"
  | "refusal"
  | "max_tokens"
  | "budget"
  | "error";

/** Something the user should know about that is not part of the conversation with the model. */
export interface NoticeEvent extends EventMeta {
  type: "notice";
  code: NoticeCode;
  message: string;
}

export type SessionEvent = UserMessageEvent | AssistantMessageEvent | ToolResultEvent | NoticeEvent;

// `Omit` on a union would merge the members into one type. This version applies it to each
// member separately, so the result is still a union that TypeScript can narrow by `type`.
type OmitFromEach<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/** An event as the caller writes it, before the log adds `id`, `seq`, `time` and `v`. */
export type NewEvent = OmitFromEach<SessionEvent, keyof EventMeta>;

const EVENT_TYPES: ReadonlySet<string> = new Set<SessionEvent["type"]>([
  "user_message",
  "assistant_message",
  "tool_result",
  "notice",
]);

export interface EventLogOptions {
  /** Replace these in tests to get stable IDs and times. */
  newId?: () => string;
  now?: () => Date;
}

export class EventLog {
  private readonly events: SessionEvent[] = [];
  private readonly listeners = new Set<(event: SessionEvent) => void>();
  private readonly newId: () => string;
  private readonly now: () => Date;

  constructor(options: EventLogOptions = {}) {
    this.newId = options.newId ?? (() => crypto.randomUUID());
    this.now = options.now ?? (() => new Date());
  }

  /** Adds an event to the end of the log and returns the stored, frozen copy. */
  append(event: NewEvent): SessionEvent {
    const stored: SessionEvent = deepFreeze({
      // Copy first, so freezing the stored event does not freeze the caller's objects.
      ...structuredClone(event),
      id: this.newId(),
      seq: this.events.length,
      time: this.now().toISOString(),
      v: SCHEMA_VERSION,
    });
    this.events.push(stored);
    for (const listener of this.listeners) listener(stored);
    return stored;
  }

  all(): readonly SessionEvent[] {
    return this.events;
  }

  /** Calls `listener` for every event appended from now on. Returns a function that stops it. */
  subscribe(listener: (event: SessionEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** One JSON object per line, in order. */
  toJSONL(): string {
    return this.events.map((event) => serializeEvent(event)).join("");
  }

  /** Rebuilds a log from `toJSONL` output. Throws if a line is not an event we understand. */
  static fromJSONL(text: string, options: EventLogOptions = {}): EventLog {
    const log = new EventLog(options);
    const lines = text.split("\n").filter((line) => line.trim() !== "");
    for (const [index, line] of lines.entries()) {
      const event = parseEvent(line, index);
      if (event.seq !== log.events.length) {
        throw new Error(`Event log line ${index + 1}: expected seq ${log.events.length}, found ${event.seq}`);
      }
      log.events.push(deepFreeze(event));
    }
    return log;
  }
}

/** The line to append to a session file for one event. */
export function serializeEvent(event: SessionEvent): string {
  return JSON.stringify(event) + "\n";
}

function parseEvent(line: string, index: number): SessionEvent {
  const where = `Event log line ${index + 1}`;
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    throw new Error(`${where}: not valid JSON`);
  }
  if (typeof value !== "object" || value === null) throw new Error(`${where}: not an object`);
  const event = value as Partial<SessionEvent>;
  if (event.v !== SCHEMA_VERSION) {
    throw new Error(`${where}: schema version ${String(event.v)}, this build reads version ${SCHEMA_VERSION}`);
  }
  if (typeof event.type !== "string" || !EVENT_TYPES.has(event.type)) {
    throw new Error(`${where}: unknown event type ${String(event.type)}`);
  }
  if (typeof event.id !== "string" || typeof event.seq !== "number") {
    throw new Error(`${where}: missing id or seq`);
  }
  return event as SessionEvent;
}

function deepFreeze<T>(value: T): T {
  if (typeof value === "object" && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}
