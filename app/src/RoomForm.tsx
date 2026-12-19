import { useState } from "react";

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
};

/** Offers to paste an invite code found on the clipboard. */
function useClipboardInvite(current: string) {
  const [found, setFound] = useState("");
  async function look() {
    try {
      const text = (await navigator.clipboard.readText()).trim();
      setFound(/^nv\d?[1-9A-HJ-NP-Za-km-z]{20,}$/.test(text) && text !== current ? text : "");
    } catch {
      // The clipboard may be empty, hold an image, or be refused: then there is nothing to offer.
      setFound("");
    }
  }
  return { found, look, clear: () => setFound("") };
}

/** Join with an invite, or create a channel. */
export function RoomFields({ form, starting }: Props) {
  const clipboard = useClipboardInvite(form.invite);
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

  return (
    <>
      <div className="tabs" role="tablist">
        {tab("join", "Join")}
        {tab("create", "Create")}
      </div>
      {form.kind === "join" && (
        <label>
          Invite code
          <input
            value={form.invite}
            onChange={(e) => form.setInvite(e.target.value)}
            onFocus={() => void clipboard.look()}
            placeholder="nv..."
            required
          />
          {clipboard.found && (
            <button
              type="button"
              className="paste"
              onClick={() => {
                form.setInvite(clipboard.found);
                clipboard.clear();
              }}
            >
              Paste invite from clipboard: <code>{clipboard.found.slice(0, 12)}…</code>
            </button>
          )}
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
