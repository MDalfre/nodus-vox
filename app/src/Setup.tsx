import { FormEvent, useState } from "react";
import { RoomChoice, RoomFields, SavedRoom, useRoomChoice } from "./RoomForm";
import { AppVersion } from "./version";

export type Saved = { nick: string; rooms: SavedRoom[] };

/** The channel that was open when the app last closed, set by the App. */
export const LAST_ROOM_KEY = "nodusvox.lastRoom";

type Props = {
  saved: Saved;
  error: string;
  onStart: (nick: string, choice: RoomChoice) => void;
};

/**
 * The logo's mark (the V of three nodes) without its square, drawn large behind the form as a
 * watermark. The shapes are solid and the fading comes from a mask over the whole group: with
 * see-through shapes, the places where they overlap would show darker.
 */
function BackgroundMark() {
  return (
    <svg className="setup-mark" viewBox="0 0 512 512" aria-hidden="true">
      <defs>
        <linearGradient
          id="mark-fade"
          x1="512"
          y1="0"
          x2="80"
          y2="460"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0" stopColor="#fff" stopOpacity="0.12" />
          <stop offset="1" stopColor="#fff" stopOpacity="0.02" />
        </linearGradient>
        <mask id="mark-mask" maskUnits="userSpaceOnUse" x="0" y="0" width="512" height="512">
          <rect width="512" height="512" fill="url(#mark-fade)" />
        </mask>
      </defs>
      <g mask="url(#mark-mask)" style={{ fill: "var(--accent)", stroke: "var(--accent)" }}>
        <path
          d="M128 146 256 372 384 146"
          fill="none"
          strokeWidth="48"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          d="M128 146H384"
          fill="none"
          strokeWidth="16"
          strokeDasharray="2 38"
          strokeLinecap="round"
        />
        <circle cx="128" cy="146" r="54" stroke="none" />
        <circle cx="384" cy="146" r="54" stroke="none" />
        <circle cx="256" cy="372" r="62" stroke="none" />
      </g>
    </svg>
  );
}

/**
 * The first screen. With saved channels it is only the nickname and "Enter", which opens all of
 * them; joining or creating another is a secondary path.
 */
export function Setup({ saved, error, onStart }: Props) {
  const [nick, setNick] = useState(saved.nick);
  const names = saved.rooms.map((room) => room.name);
  const last = localStorage.getItem(LAST_ROOM_KEY) ?? "";
  const room = useRoomChoice(
    names.length > 0 ? "saved" : "join",
    names.includes(last) ? last : names[0],
  );
  // Which form shows when there are saved channels: "saved" is the short one.
  const [adding, setAdding] = useState(false);
  const quick = names.length > 0 && !adding;

  function submit(event: FormEvent) {
    event.preventDefault();
    room.remember();
    onStart(nick, quick ? { kind: "saved", room: room.room, server: room.newServer } : room.choice);
  }

  function open(kind: "join" | "create") {
    room.setKind(kind);
    setAdding(true);
  }

  return (
    <div className="setup-page">
      {/* Clipped to the window: the mark is taller than it, and would add a scrollbar. */}
      <div className="setup-backdrop">
        <BackgroundMark />
      </div>
      <form className="setup" onSubmit={submit}>
        <h1 className="brand">NodusV</h1>
        <label>
          Nickname
          <input
            value={nick}
            onChange={(e) => setNick(e.target.value)}
            maxLength={24}
            required
            autoFocus={!nick}
          />
        </label>
        {quick ? (
          <>
            <p className="hint">
              {names.length === 1
                ? `Your channel #${names[0]} opens when you enter.`
                : `Your ${names.length} channels open when you enter.`}
            </p>
            {error && <p className="error">{error}</p>}
            <button className="primary" autoFocus={!!nick}>
              Enter
            </button>
            <p className="links">
              <button type="button" className="link" onClick={() => open("join")}>
                Join with an invite
              </button>
              <button type="button" className="link" onClick={() => open("create")}>
                Create a channel
              </button>
            </p>
            <details>
              <summary>Did the meeting point's address change?</summary>
              <label>
                New meeting point IP
                <input value={room.newServer} onChange={(e) => room.setNewServer(e.target.value)} />
              </label>
            </details>
          </>
        ) : (
          <>
            <RoomFields form={room} />
            {error && <p className="error">{error}</p>}
            <button className="primary">
              {room.kind === "create" ? "Create and enter" : "Enter"}
            </button>
            {names.length > 0 && (
              <p className="links">
                <button type="button" className="link" onClick={() => setAdding(false)}>
                  Back to my channels
                </button>
              </p>
            )}
          </>
        )}
        <AppVersion />
      </form>
    </div>
  );
}
