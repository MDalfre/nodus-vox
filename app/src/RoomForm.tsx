import { useState } from "react";

export type RoomChoice =
  | { kind: "join"; invite: string; name: string }
  | { kind: "create"; name: string }
  | { kind: "saved" };

/** The "which room" part, used on the first screen and to add rooms later. */
export function useRoomChoice(initial: RoomChoice["kind"]) {
  const [kind, setKind] = useState(initial);
  const [invite, setInvite] = useState("");
  const [name, setName] = useState("");
  const choice: RoomChoice =
    kind === "join" ? { kind, invite, name } : kind === "create" ? { kind, name } : { kind };
  return { choice, kind, setKind, invite, setInvite, name, setName };
}

type Props = { form: ReturnType<typeof useRoomChoice>; savedRooms?: string[] };

export function RoomFields({ form, savedRooms = [] }: Props) {
  const tab = (kind: RoomChoice["kind"], label: string) => (
    <button
      type="button"
      className={form.kind === kind ? "tab active" : "tab"}
      onClick={() => form.setKind(kind)}
    >
      {label}
    </button>
  );
  return (
    <>
      <div className="tabs">
        {savedRooms.length > 0 && tab("saved", "My rooms")}
        {tab("join", "Join with invite")}
        {tab("create", "Create room")}
      </div>
      {form.kind === "saved" && <p className="hint">{savedRooms.join(", ")}</p>}
      {form.kind === "join" && (
        <label>
          Invite code
          <input
            value={form.invite}
            onChange={(e) => form.setInvite(e.target.value)}
            placeholder="nv1..."
            required
          />
        </label>
      )}
      {form.kind !== "saved" && (
        <label>
          Room name{form.kind === "join" && " (optional)"}
          <input
            value={form.name}
            onChange={(e) => form.setName(e.target.value)}
            maxLength={24}
            required={form.kind === "create"}
          />
        </label>
      )}
    </>
  );
}
