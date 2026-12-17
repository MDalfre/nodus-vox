import { FormEvent, useState } from "react";
import { RoomChoice, RoomFields, useRoomChoice } from "./RoomForm";

export type Saved = { nick: string; rooms: string[] };

const SERVER_KEY = "nodusvox.server";

type Props = {
  saved: Saved;
  error: string;
  onStart: (nick: string, server: string, choice: RoomChoice) => void;
};

export function Setup({ saved, error, onStart }: Props) {
  const [nick, setNick] = useState(saved.nick);
  const [server, setServer] = useState(localStorage.getItem(SERVER_KEY) ?? "");
  const room = useRoomChoice(saved.rooms.length > 0 ? "saved" : "join");

  function submit(event: FormEvent) {
    event.preventDefault();
    localStorage.setItem(SERVER_KEY, server);
    onStart(nick, server, room.choice);
  }

  return (
    <form className="setup" onSubmit={submit}>
      <h1>NodusVox</h1>
      <label>
        Nickname
        <input value={nick} onChange={(e) => setNick(e.target.value)} maxLength={24} required />
      </label>
      <label>
        Server IP (optional)
        <input
          value={server}
          onChange={(e) => setServer(e.target.value)}
          placeholder="Empty: use the one in the invite"
        />
      </label>
      <RoomFields form={room} savedRooms={saved.rooms} />
      {error && <p className="error">{error}</p>}
      <button className="primary">Enter</button>
    </form>
  );
}
