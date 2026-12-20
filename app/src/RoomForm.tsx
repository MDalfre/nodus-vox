import { KeyboardEvent, useState } from "react";
import { BUILT_IN, MAX_NAME_CHARS, MeetingPoint, isIpv4, loadCustom, saveCustom } from "./meetingPoints";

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
  // The meeting point used to create the last room is worth remembering; the override below is
  // not. On a first run it is the built-in one; "" means none.
  const [server, setServer] = useState(localStorage.getItem(SERVER_KEY) ?? BUILT_IN[0].ip);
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

const ADD = "add";

/**
 * Which meeting point a new channel uses: the built-in ones, the user's own, none, or "+ Add…",
 * which opens a name and an IP. The value is the IP ("" for none), what the core takes.
 */
function MeetingPointField({
  value,
  onChange,
}: {
  value: string;
  onChange: (ip: string) => void;
}) {
  const [custom, setCustom] = useState(loadCustom);
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const [ip, setIp] = useState("");
  const [error, setError] = useState("");

  const known = [...BUILT_IN, ...custom];
  // An IP typed in an older version, before the list existed.
  const unlisted = value !== "" && !known.some((p) => p.ip === value);
  const isCustom = custom.some((p) => p.ip === value);

  function update(list: MeetingPoint[]) {
    setCustom(list);
    saveCustom(list);
  }

  function add() {
    const point = { name: name.trim(), ip: ip.trim() };
    if (!point.name) return setError("Give it a name.");
    if (!isIpv4(point.ip)) return setError("Type an IPv4 address, like 203.0.113.7.");
    if (known.some((p) => p.ip === point.ip)) return setError("That IP is already in the list.");
    update([...custom, point]);
    onChange(point.ip);
    cancel();
  }

  function cancel() {
    setAdding(false);
    setName("");
    setIp("");
    setError("");
  }

  // Enter here adds the meeting point instead of submitting the whole form.
  function onEnter(event: KeyboardEvent) {
    if (event.key !== "Enter") return;
    event.preventDefault();
    add();
  }

  return (
    <div className="meeting-point">
      <label>
        Meeting point
        <select
          value={adding ? ADD : value}
          onChange={(e) => (e.target.value === ADD ? setAdding(true) : onChange(e.target.value))}
        >
          {known.map((p) => (
            <option key={p.ip} value={p.ip}>
              {p.name}
            </option>
          ))}
          {unlisted && <option value={value}>{value}</option>}
          <option value="">None (local network and saved friends only)</option>
          <option value={ADD}>+ Add…</option>
        </select>
        <small>
          Helps friends over the internet find each other. It only introduces you: voice and video
          never go through it. It goes inside the invite, so friends do not choose it.
        </small>
      </label>
      {isCustom && !adding && (
        <button
          type="button"
          className="link"
          onClick={() => {
            update(custom.filter((p) => p.ip !== value));
            onChange(BUILT_IN[0].ip);
          }}
        >
          Remove from the list
        </button>
      )}
      {adding && (
        <div className="meeting-add card">
          <label>
            Name
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={onEnter}
              maxLength={MAX_NAME_CHARS}
              placeholder="Fulano's house"
              autoFocus
            />
          </label>
          <label>
            IP
            <input
              value={ip}
              onChange={(e) => setIp(e.target.value)}
              onKeyDown={onEnter}
              placeholder="203.0.113.7"
            />
          </label>
          {error && <p className="error">{error}</p>}
          <div className="row">
            <button type="button" className="quiet" onClick={cancel}>
              Cancel
            </button>
            <button type="button" onClick={add}>
              Add
            </button>
          </div>
        </div>
      )}
    </div>
  );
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
          {starting && <MeetingPointField value={form.server} onChange={form.setServer} />}
        </>
      )}
    </>
  );
}
