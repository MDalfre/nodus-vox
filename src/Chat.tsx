import { FormEvent, useEffect, useRef, useState } from "react";
import { RoomChoice, RoomFields, useRoomChoice } from "./RoomForm";
import { State } from "./state";

type Props = {
  state: State;
  error: string;
  onSelect: (room: string) => void;
  onSay: (room: string, text: string) => void;
  onAdd: (choice: RoomChoice) => Promise<boolean>;
  onLeave: (room: string) => void;
};

export function Chat({ state, error, onSelect, onSay, onAdd, onLeave }: Props) {
  const [text, setText] = useState("");
  const [adding, setAdding] = useState(false);
  const [leaving, setLeaving] = useState("");
  const [copied, setCopied] = useState("");
  const form = useRoomChoice("join");
  const bottom = useRef<HTMLDivElement>(null);
  const room = state.rooms.find((r) => r.name === state.current);

  useEffect(() => {
    bottom.current?.scrollIntoView();
  }, [room?.name, room?.lines.length]);

  function send(event: FormEvent) {
    event.preventDefault();
    if (room && text.trim()) {
      onSay(room.name, text.trim());
      setText("");
    }
  }

  async function add(event: FormEvent) {
    event.preventDefault();
    if (await onAdd(form.choice)) {
      setAdding(false);
      form.setInvite("");
      form.setName("");
    }
  }

  async function copy(invite: string) {
    await navigator.clipboard.writeText(invite);
    setCopied(invite);
  }

  return (
    <div className="chat">
      <aside>
        <h2>Rooms</h2>
        {state.rooms.map((r) => (
          <button
            key={r.name}
            className={r.name === state.current ? "room active" : "room"}
            onClick={() => onSelect(r.name)}
          >
            <span>{r.name}</span>
            <small>{Object.keys(r.online).length} online</small>
          </button>
        ))}
        <button className="tab" onClick={() => setAdding(!adding)}>
          {adding ? "Cancel" : "+ Add room"}
        </button>
        {adding && (
          <form onSubmit={add}>
            <RoomFields form={form} />
            <button className="primary">OK</button>
          </form>
        )}
        <details>
          <summary>Network log</summary>
          <pre>{state.log.join("\n")}</pre>
        </details>
      </aside>

      <main>
        {room ? (
          <>
            <header>
              <div>
                <strong>{room.name}</strong>
                <small>{Object.values(room.online).join(", ") || "Nobody else here yet"}</small>
              </div>
              <button className="tab" onClick={() => copy(room.invite)}>
                {copied === room.invite ? "Copied!" : "Copy invite"}
              </button>
              <button
                className="tab"
                onClick={() => {
                  if (leaving !== room.name) return setLeaving(room.name);
                  onLeave(room.name);
                  setLeaving("");
                }}
                onBlur={() => setLeaving("")}
              >
                {leaving === room.name ? "Click again to leave" : "Leave"}
              </button>
            </header>
            <div className="lines">
              {room.lines.map((line, index) =>
                line.from ? (
                  <p key={index} className={line.mine ? "mine" : undefined}>
                    <b>{line.from}</b> {line.text}
                  </p>
                ) : (
                  <p key={index} className="hint">
                    {line.text}
                  </p>
                ),
              )}
              <div ref={bottom} />
            </div>
            {error && <p className="error">{error}</p>}
            <form className="composer" onSubmit={send}>
              <input
                value={text}
                onChange={(e) => setText(e.target.value)}
                placeholder={`Message ${room.name}`}
                maxLength={2000}
                autoFocus
              />
              <button className="primary">Send</button>
            </form>
          </>
        ) : (
          <p className="hint">Add a room to start talking.</p>
        )}
      </main>
    </div>
  );
}
