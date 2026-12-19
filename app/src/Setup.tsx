import { FormEvent, useState } from "react";
import logo from "./logo.svg";
import { RoomChoice, RoomFields, SavedRoom, useRoomChoice } from "./RoomForm";

export type Saved = { nick: string; rooms: SavedRoom[] };

/** The channel that was open when the app last closed, set by the App. */
export const LAST_ROOM_KEY = "nodusvox.lastRoom";

type Props = {
  saved: Saved;
  error: string;
  onStart: (nick: string, choice: RoomChoice) => void;
};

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
    <form className="setup" onSubmit={submit}>
      <h1 className="brand">
        <img src={logo} alt="" />
        NodusV
      </h1>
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
            <summary>Did the server address change?</summary>
            <label>
              New server IP
              <input value={room.newServer} onChange={(e) => room.setNewServer(e.target.value)} />
            </label>
          </details>
        </>
      ) : (
        <>
          <RoomFields form={room} starting />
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
    </form>
  );
}
