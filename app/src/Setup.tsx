import { FormEvent, useState } from "react";
import logo from "./logo.svg";
import { RoomChoice, RoomFields, SavedRoom, useRoomChoice } from "./RoomForm";

export type Saved = { nick: string; rooms: SavedRoom[] };

type Props = {
  saved: Saved;
  error: string;
  onStart: (nick: string, choice: RoomChoice) => void;
};

export function Setup({ saved, error, onStart }: Props) {
  const [nick, setNick] = useState(saved.nick);
  const room = useRoomChoice(saved.rooms.length > 0 ? "saved" : "join", saved.rooms[0]?.name);

  function submit(event: FormEvent) {
    event.preventDefault();
    room.remember();
    onStart(nick, room.choice);
  }

  return (
    <form className="setup" onSubmit={submit}>
      <h1 className="brand">
        <img src={logo} alt="" />
        NodusV
      </h1>
      <label>
        Nickname
        <input value={nick} onChange={(e) => setNick(e.target.value)} maxLength={24} required />
      </label>
      <RoomFields form={room} starting savedRooms={saved.rooms} />
      {error && <p className="error">{error}</p>}
      <button className="primary">Enter</button>
    </form>
  );
}
