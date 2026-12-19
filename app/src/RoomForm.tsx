import { useState } from "react";
import { Hash } from "./icons";

export type SavedRoom = { name: string; invite: string };

export type RoomChoice =
  | { kind: "join"; invite: string; name: string }
  | { kind: "create"; name: string; server: string }
  | { kind: "saved"; room: string; server: string };

const SERVER_KEY = "nodusvox.server";

/** The "which room" part, used on the first screen and to add rooms later. */
export function useRoomChoice(initial: RoomChoice["kind"], firstRoom = "") {
  const [kind, setKind] = useState(initial);
  const [invite, setInvite] = useState("");
  const [name, setName] = useState("");
  const [room, setRoom] = useState(firstRoom);
  // The server used to create the last room is worth remembering; the override below is not.
  const [server, setServer] = useState(localStorage.getItem(SERVER_KEY) ?? "");
  const [newServer, setNewServer] = useState("");
  const choice: RoomChoice =
    kind === "join"
      ? { kind, invite, name }
      : kind === "create"
        ? { kind, name, server }
        : { kind, room, server: newServer };
  const remember = () => kind === "create" && localStorage.setItem(SERVER_KEY, server);
  return {
    choice,
    remember,
    kind,
    setKind,
    invite,
    setInvite,
    name,
    setName,
    room,
    setRoom,
    server,
    setServer,
    newServer,
    setNewServer,
  };
}

type Props = {
  form: ReturnType<typeof useRoomChoice>;
  /** Only on the first screen: the app is not connected yet. */
  starting?: boolean;
  savedRooms?: SavedRoom[];
};

export function RoomFields({ form, starting, savedRooms = [] }: Props) {
  const [copied, setCopied] = useState("");
  const tab = (kind: RoomChoice["kind"], label: string) => (
    <button
      type="button"
      role="tab"
      aria-selected={form.kind === kind}
      className={form.kind === kind ? "tab active" : "tab"}
      onClick={() => form.setKind(kind)}
    >
      {label}
    </button>
  );

  async function copy(room: SavedRoom) {
    await navigator.clipboard.writeText(room.invite);
    setCopied(room.name);
  }

  return (
    <>
      <div className="tabs" role="tablist">
        {savedRooms.length > 0 && tab("saved", "Saved")}
        {tab("join", "Join")}
        {tab("create", "Create")}
      </div>
      {form.kind === "saved" && (
        <>
          <ul className="saved">
            {savedRooms.map((room) => (
              <li key={room.name}>
                <button
                  type="button"
                  className={room.name === form.room ? "channel active" : "channel"}
                  onClick={() => form.setRoom(room.name)}
                >
                  <Hash />
                  <span>{room.name}</span>
                  <small>{room.invite.slice(0, 10)}…</small>
                </button>
                <button type="button" className="small" onClick={() => copy(room)}>
                  {copied === room.name ? "Copied!" : "Copy invite"}
                </button>
              </li>
            ))}
          </ul>
          <details>
            <summary>Did the server address change?</summary>
            <label>
              New server IP
              <input value={form.newServer} onChange={(e) => form.setNewServer(e.target.value)} />
            </label>
          </details>
        </>
      )}
      {form.kind === "join" && (
        <label>
          Invite code
          <input
            value={form.invite}
            onChange={(e) => form.setInvite(e.target.value)}
            placeholder="nv..."
            required
          />
        </label>
      )}
      {form.kind === "create" && (
        <>
          <label>
            Channel name
            <input
              value={form.name}
              onChange={(e) => form.setName(e.target.value)}
              maxLength={24}
              required
            />
          </label>
          {starting && (
            <label>
              Server IP
              <input value={form.server} onChange={(e) => form.setServer(e.target.value)} />
              <small>
                Needed for friends over the internet. It goes inside the invite, so they do not type
                it.
              </small>
            </label>
          )}
        </>
      )}
    </>
  );
}
