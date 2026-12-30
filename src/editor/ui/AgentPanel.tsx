// The agent's panel, under the inspector: the conversation, the box to type in, and the
// form for choosing which model the agent runs on.

import { useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import type { PendingQuestion } from "../agent/session";
import { canSee, isReady, PROVIDER_IDS, PROVIDERS, type AgentSettings, type ProviderId } from "../agent/settings";
import { PRACTICE_IDEAS } from "../agent/practice";
import { threadItems, type ThreadItem } from "../agent/thread";
import { useAgent, useAgentSettings, useAgentState, useEditor, useEditorState } from "../hooks";
import { WORDS } from "../words";
import { BUTTON, BUTTON_MAIN, HEADING } from "./buttons";
import { SelectField, Switch } from "./fields";
import { ChatIcon, CheckIcon, CloseIcon, MoreIcon, SendIcon, SlidersIcon, SparkIcon, StopIcon } from "./icons";
import { MenuButton } from "./Menu";
import { Row } from "./panels";

/** Things to try, offered while the conversation is empty. A click puts one in the box to send or change. */
const IDEAS = ["Add a pine tree", "Scatter some rocks", "Make it sunset"];

const INPUT = "w-full min-w-0 rounded-lg border border-line bg-panel px-2.5 py-[9px] text-[13.5px]/[1.3] font-semibold transition-colors placeholder:font-medium placeholder:text-dim focus:border-accent disabled:opacity-50";

export function AgentPanel() {
  const { session } = useAgent();
  const settings = useAgentSettings();
  const ready = isReady(settings);
  // The form is shown until a model is connected, and again whenever the user asks for it.
  const [choosing, setChoosing] = useState(false);
  const showForm = choosing || !ready;

  return (
    <section aria-label={WORDS.panels.agent} className="flex min-h-0 flex-1 flex-col gap-2.5 border-t border-line px-3.5 pt-3 pb-3.5">
      <header className="flex shrink-0 items-center gap-1.5">
        <span className="text-accent">
          <SparkIcon size={15} />
        </span>
        <h2 className={`${HEADING} flex-1`}>{WORDS.panels.agent}</h2>
        {ready && !showForm && (
          <MenuButton
            label="Agent menu"
            className="-my-1 inline-flex shrink-0 items-center justify-center rounded-md p-1 text-dim transition-colors hover:bg-inset hover:text-ink aria-expanded:bg-inset aria-expanded:text-ink"
            entries={[
              { label: "New chat", icon: <ChatIcon />, onSelect: () => session.reset() },
              { label: "Model settings…", icon: <SlidersIcon />, onSelect: () => setChoosing(true) },
            ]}
          >
            <MoreIcon />
          </MenuButton>
        )}
      </header>
      {showForm ? <ModelForm settings={settings} onDone={ready ? () => setChoosing(false) : undefined} /> : <Chat />}
    </section>
  );
}

// ---------------------------------------------------------------------------
// The conversation
// ---------------------------------------------------------------------------

function Chat() {
  const { session } = useAgent();
  const editor = useEditor();
  const lastTurn = useEditorState((state) => state.lastTurn);
  // With the practice model, the ideas on offer are the turns it knows.
  const practising = useAgentSettings().provider === "practice";
  const events = useAgentState((state) => state.events);
  const running = useAgentState((state) => state.running);
  const streaming = useAgentState((state) => state.streaming);
  const question = useAgentState((state) => state.question);
  const items = useMemo(() => threadItems(events, running), [events, running]);
  const [draft, setDraft] = useState("");
  const box = useRef<HTMLTextAreaElement>(null);

  // Typing answers the question when one is waiting, and is a new message otherwise.
  const canType = question ? question.allowOther : !running;
  const submit = (event?: FormEvent) => {
    event?.preventDefault();
    const text = draft.trim();
    if (text === "" || !canType) return;
    setDraft("");
    if (question) session.answer(text);
    else void session.send(text);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    // Enter sends; Shift+Enter starts a new line. Enter that only confirms a word being composed (as in Japanese) is left alone.
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) submit(event);
  };

  return (
    <>
      <Thread items={items} waiting={running && !question ? (streaming ?? { text: "", tool: undefined }) : undefined} question={question} />
      {items.length === 0 && !running && (
        <div className="flex shrink-0 flex-wrap gap-[5px]">
          {(practising ? PRACTICE_IDEAS : IDEAS).map((idea) => (
            <button
              key={idea}
              type="button"
              className="rounded-full border border-line px-[9px] py-1.5 text-[12px]/none font-semibold text-dim transition-colors hover:border-edge hover:text-ink"
              onClick={() => {
                setDraft(idea);
                box.current?.focus();
              }}
            >
              {idea}
            </button>
          ))}
        </div>
      )}
      {lastTurn && !running && (
        // What the agent's last turn did can be taken back as a whole. After a turn that was
        // stopped or failed, it can also be picked up where it left off.
        <div className="flex shrink-0 flex-wrap items-center gap-1.5 text-[12.5px]/[1.3] text-dim">
          <span className="min-w-0 flex-1">{lastTurn.finished ? "" : "The agent stopped part-way. "}{lastTurn.steps === 1 ? "It made 1 change." : `It made ${lastTurn.steps} changes.`}</span>
          {!lastTurn.finished && (
            <button type="button" className={`${BUTTON_MAIN} px-2.5 py-1.5 text-[12.5px]/none`} onClick={() => void session.send("Continue from where you stopped.")}>
              Continue
            </button>
          )}
          <button type="button" className={`${BUTTON} px-2.5 py-1.5 text-[12.5px]/none`} onClick={() => editor.undoTurn()}>
            Undo this turn
          </button>
        </div>
      )}
      <form className="flex shrink-0 items-end gap-1.5" onSubmit={submit}>
        <textarea
          ref={box}
          rows={1}
          aria-label="Message the agent"
          placeholder={question ? (question.allowOther ? "Or type your own answer" : "Pick an answer above") : running ? "Working…" : "Describe a change"}
          autoComplete="off"
          disabled={!canType}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={onKeyDown}
          className={`${INPUT} field-sizing-content max-h-28 resize-none`}
        />
        {running && !question ? (
          <button type="button" aria-label="Stop" title="Stop" onClick={() => session.stop()} className={`${BUTTON} p-[10px]`}>
            <StopIcon />
          </button>
        ) : (
          <button type="submit" aria-label="Send" title="Send" disabled={draft.trim() === "" || !canType} className={`${BUTTON} p-[10px]`}>
            <SendIcon />
          </button>
        )}
      </form>
    </>
  );
}

function Thread({ items, waiting, question }: { items: readonly ThreadItem[]; waiting: { text: string; tool: string | undefined } | undefined; question: PendingQuestion | undefined }) {
  const { session } = useAgent();
  const list = useRef<HTMLDivElement>(null);
  // Follow new messages down, unless the user has scrolled up to read something.
  const pinned = useRef(true);
  useEffect(() => {
    const element = list.current;
    if (element && pinned.current) element.scrollTop = element.scrollHeight;
  }, [items, waiting, question]);

  return (
    <div
      ref={list}
      role="log"
      aria-label="Conversation"
      className="-mr-2 flex min-h-0 flex-1 flex-col gap-[9px] overflow-y-auto pr-2 text-[13.5px]/[1.45] select-text"
      onScroll={(event) => {
        const element = event.currentTarget;
        pinned.current = element.scrollHeight - element.scrollTop - element.clientHeight < 24;
      }}
    >
      {items.length === 0 && !waiting && <p className="text-dim">Describe what you want and the agent builds it. You can undo anything it does.</p>}
      {items.map((item) => (
        <Item key={item.id} item={item} />
      ))}
      {waiting?.text && <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{waiting.text}</p>}
      {waiting && (
        <p className="flex items-center gap-1.5 font-mono text-[11px]/[1.3] font-medium text-dim">
          <span className="size-1.5 animate-pulse rounded-full bg-accent" />
          {waiting.tool ? "Working" : waiting.text ? "Writing" : "Thinking"}
        </p>
      )}
      {question && (
        <div className="flex flex-col gap-1.5 rounded-[10px] border border-line bg-inset p-2.5">
          <p className="font-semibold [overflow-wrap:anywhere]">{question.question}</p>
          {question.options.map((option) => (
            <button
              key={option.label}
              type="button"
              onClick={() => session.answer(option.label)}
              className="flex flex-col gap-0.5 rounded-lg border border-line bg-panel px-2.5 py-[7px] text-left transition-colors hover:border-accent"
            >
              <span className="text-[13px]/[1.25] font-semibold">{option.label}</span>
              {option.description && <span className="text-[12px]/[1.3] text-dim">{option.description}</span>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function Item({ item }: { item: ThreadItem }) {
  switch (item.kind) {
    case "user":
      return <p className="max-w-full self-end rounded-[12px_12px_3px_12px] bg-inset px-2.5 py-1.5 whitespace-pre-wrap [overflow-wrap:anywhere]">{item.text}</p>;
    case "agent":
      return <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{item.text}</p>;
    case "steps":
      return (
        <div className="flex flex-col gap-1.5">
          <p className="flex flex-wrap items-center gap-x-[5px] gap-y-0.5 font-mono text-[11px]/[1.3] font-medium text-dim">
            {item.steps.map((step, index) => (
              <span key={index} className="flex items-center gap-[5px]">
                {step.state === "done" && (
                  <span className="text-axis-y">
                    <CheckIcon size={13} />
                  </span>
                )}
                {step.state === "failed" && (
                  <span className="text-danger">
                    <CloseIcon size={13} />
                  </span>
                )}
                {step.state === "running" && <span className="size-1.5 animate-pulse rounded-full bg-accent" />}
                <span className={step.state === "failed" ? "line-through" : ""}>{step.label}</span>
                {/* After a step and not before the next, so that a line never starts with the dot. */}
                {index < item.steps.length - 1 && <span aria-hidden="true">·</span>}
              </span>
            ))}
          </p>
          {item.pictures.length > 0 && (
            <div className="grid grid-cols-3 gap-1">
              {item.pictures.map((picture, index) => (
                <img key={index} alt="What the agent saw" src={`data:${picture.mediaType};base64,${picture.data}`} className="aspect-[3/2] w-full rounded-md border border-line object-cover" />
              ))}
            </div>
          )}
        </div>
      );
    case "question":
      return (
        <>
          <p className="[overflow-wrap:anywhere]">{item.question}</p>
          {item.answer !== undefined && <p className="max-w-full self-end rounded-[12px_12px_3px_12px] bg-inset px-2.5 py-1.5 whitespace-pre-wrap [overflow-wrap:anywhere]">{item.answer}</p>}
        </>
      );
    case "notice":
      return <p className={`text-[12.5px]/[1.4] [overflow-wrap:anywhere] ${item.tone === "error" ? "text-danger" : "text-dim"}`}>{item.text}</p>;
  }
}

// ---------------------------------------------------------------------------
// Choosing a model
// ---------------------------------------------------------------------------

const PROVIDER_OPTIONS = PROVIDER_IDS.map((id) => ({ value: id, label: PROVIDERS[id].label }));

/** @param onDone closes the form. Left out while no model is connected, when there is nothing to go back to. */
function ModelForm({ settings, onDone }: { settings: AgentSettings; onDone: (() => void) | undefined }) {
  const editor = useEditor();
  const store = useAgent().settings;
  const [draft, setDraft] = useState(settings);
  const { provider } = draft;
  const info = PROVIDERS[provider];
  const edit = (part: Partial<Pick<AgentSettings, "models" | "keys" | "vision">>) => setDraft({ ...draft, ...part });

  const save = (event: FormEvent) => {
    event.preventDefault();
    if (!isReady(draft)) return;
    // Settings the browser will not store still work for this visit, so the user is told they will not last.
    if (!store.set(draft)) editor.notify("This browser would not store the agent's settings. They work until you close or reload the page.", "error");
    onDone?.();
  };

  return (
    <form className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto" onSubmit={save}>
      <p className="text-[13px]/[1.45] text-dim">The agent runs on a model you connect. Your key is kept in this browser and sent only to the provider you pick.</p>
      <Row label="Provider">
        <SelectField<ProviderId> label="Provider" value={provider} options={PROVIDER_OPTIONS} onChange={(next) => setDraft({ ...draft, provider: next })} />
      </Row>
      {info.needsKey && (
        <Row label="API key">
          <input
            type="password"
            aria-label="API key"
            autoComplete="off"
            spellCheck={false}
            value={draft.keys[provider] ?? ""}
            onChange={(event) => edit({ keys: { ...draft.keys, [provider]: event.target.value } })}
            className="w-full min-w-0 rounded-[7px] border border-transparent bg-inset px-2 py-1.5 font-mono text-[12px]/none transition-colors hover:border-line focus:border-accent"
          />
        </Row>
      )}
      <Row label="Model">
        <input
          aria-label="Model"
          autoComplete="off"
          spellCheck={false}
          placeholder={info.modelHint}
          value={draft.models[provider] ?? ""}
          onChange={(event) => edit({ models: { ...draft.models, [provider]: event.target.value } })}
          className="w-full min-w-0 rounded-[7px] border border-transparent bg-inset px-2 py-1.5 font-mono text-[12px]/none transition-colors placeholder:text-dim hover:border-line focus:border-accent"
        />
      </Row>
      {provider !== "anthropic" && (
        <label className="flex items-center justify-between gap-2 text-[12.5px]/[1.3] font-semibold">
          This model can look at pictures
          <Switch label="This model can look at pictures" on={canSee(draft)} onChange={(on) => edit({ vision: { ...draft.vision, [provider]: on } })} />
        </label>
      )}
      <div className="flex gap-1.5">
        <button type="submit" disabled={!isReady(draft)} className={BUTTON_MAIN}>
          Connect
        </button>
        {onDone && (
          <button type="button" onClick={onDone} className={`${BUTTON} px-3 py-[7px]`}>
            Cancel
          </button>
        )}
      </div>
    </form>
  );
}
