// The screen state, built entirely from the events the Rust side emits.

import { PeerNet } from "./netinfo";

export type NodeEvent =
  | { type: "roomJoined"; room: string; invite: string; new: boolean }
  | { type: "roomLeft"; room: string }
  | { type: "friendJoined"; room: string; id: string; name: string }
  | { type: "friendLeft"; room: string; id: string; name: string }
  | { type: "message"; room: string; id: string; name: string; text: string }
  /** `url` is a `data:` URL of the picture. */
  | { type: "image"; room: string; id: string; name: string; url: string }
  | { type: "notSent"; room: string; reason: string }
  /** A small picture of the screen a friend shares, as a `data:` URL. */
  | { type: "screenPreview"; room: string; id: string; url: string }
  | { type: "signal"; room: string; id: string; name: string; data: string }
  | { type: "log"; text: string }
  | { type: "serverStatus"; status: ServerStatus; name: string | null }
  | { type: "serverUnreachable"; ip: string; rooms: string[] }
  | { type: "inviteChanged"; room: string; invite: string }
  | { type: "peerLink"; id: string; kind: LinkKind };

/** "none": no room has a server. "relay": online, and reachable through its relay too. */
export type ServerStatus = "none" | "connecting" | "online" | "relay" | "offline";

/** How we reach a friend: "relayed" goes through the server, which carries text only. */
export type LinkKind = "direct" | "relayed" | "none";

/** One change in who is here. "here": already in the channel when we came in. */
export type Presence = {
  id: string;
  name: string;
  change: "here" | "joined" | "left" | "reconnected";
  at: number;
};

/** `at` is when it arrived, in milliseconds since 1970 (`Date.now()`). */
export type Line =
  | {
      kind: "message";
      id: string;
      from: string;
      mine?: boolean;
      text: string;
      /** A picture instead of text, as a `data:` URL; `null` once cleared to save memory. */
      image?: string | null;
      at: number;
    }
  | { kind: "notice"; text: string; at: number }
  /** Arrivals and departures close together, shown as one quiet line. */
  | { kind: "presence"; people: Presence[]; at: number };

export type Room = {
  name: string;
  invite: string;
  /** When we came in: friends found right after were already here. */
  since: number;
  online: Record<string, string>;
  lines: Line[];
};

export type State = {
  rooms: Room[];
  current: string;
  log: string[];
  server: ServerStatus;
  /** What the server calls itself (its `--name`), e.g. "Global SP #1"; null if it has none. */
  serverName: string | null;
  /** A meeting point that does not answer and the channels using it, until they move or it is dismissed. */
  unreachable: { ip: string; rooms: string[] } | null;
  /** By PeerId, for everyone we have had a connection with. */
  links: Record<string, LinkKind>;
  /** What each friend told us about their connection, by PeerId. */
  nets: Record<string, PeerNet>;
  /** The latest preview of the screen each friend shares, by PeerId. */
  previews: Record<string, string>;
};

/** Every action carries the time it happened, so that the reducer itself stays pure. */
export type Action = (
  | NodeEvent
  | { type: "select"; room: string }
  | { type: "said"; room: string; text: string }
  | { type: "sentImage"; room: string; url: string }
  | { type: "peerNet"; id: string; net: PeerNet }
  | { type: "dismissUnreachable" }
) & { at: number };

export const initialState: State = {
  rooms: [],
  current: "",
  log: [],
  server: "connecting",
  serverName: null,
  unreachable: null,
  links: {},
  nets: {},
  previews: {},
};

/** Keeps memory bounded on long sessions. */
const MAX_LINES = 500;
/** Pictures kept per channel; older ones are cleared (up to 5 MB each). */
export const MAX_IMAGES = 40;

/** Who left and came back within this long "reconnected". */
const RECONNECT_MS = 30_000;
/** Friends found this soon after we came in were already in the channel. */
const ARRIVAL_MS = 5_000;
/** Arrivals and departures this close to the last one join its line. */
const MERGE_MS = 120_000;

function update(state: State, name: string, change: (room: Room) => Room): State {
  return { ...state, rooms: state.rooms.map((room) => (room.name === name ? change(room) : room)) };
}

const addLine = (line: Line) => (room: Room) => ({
  ...room,
  lines: [...room.lines, line].slice(-MAX_LINES),
});

/** Adds a picture, clearing the oldest ones beyond `MAX_IMAGES`. */
const addImage = (line: Line) => (room: Room) => {
  const lines = [...room.lines, line].slice(-MAX_LINES);
  let kept = 0;
  for (let i = lines.length - 1; i >= 0; i--) {
    const old = lines[i];
    if (old.kind !== "message" || !old.image) continue;
    if (++kept > MAX_IMAGES) lines[i] = { ...old, image: null };
  }
  return { ...room, lines };
};

/** Adds someone's arrival or departure, merging it into the last line when it is recent. */
function presence(room: Room, id: string, name: string, joined: boolean, at: number): Room {
  const last = room.lines[room.lines.length - 1];
  const recent = last?.kind === "presence" && at - last.at < MERGE_MS ? last : undefined;
  const people = recent ? [...recent.people] : [];
  const index = people.findIndex((p) => p.id === id);
  const before = people[index];
  let change: Presence["change"];
  if (!joined) change = "left";
  else if (before?.change === "left" && at - before.at < RECONNECT_MS) change = "reconnected";
  else if (before && before.change !== "left")
    return room; // already said
  else change = at - room.since < ARRIVAL_MS ? "here" : "joined";
  const entry = { id, name, change, at };
  if (index >= 0) people.splice(index, 1);
  people.push(entry);
  const line: Line = { kind: "presence", people, at };
  const lines = recent ? [...room.lines.slice(0, -1), line] : [...room.lines, line];
  return { ...room, lines: lines.slice(-MAX_LINES) };
}

export function reducer(state: State, action: Action): State {
  switch (action.type) {
    case "roomJoined": {
      const room: Room = {
        name: action.room,
        invite: action.invite,
        since: action.at,
        online: {},
        lines: [],
      };
      return {
        ...state,
        rooms: [...state.rooms.filter((r) => r.name !== room.name), room],
        current: action.new || !state.current ? room.name : state.current,
      };
    }
    case "roomLeft": {
      const rooms = state.rooms.filter((room) => room.name !== action.room);
      const current = state.current === action.room ? (rooms[0]?.name ?? "") : state.current;
      return { ...state, rooms, current };
    }
    case "friendJoined":
      return update(state, action.room, (room) =>
        presence(
          { ...room, online: { ...room.online, [action.id]: action.name } },
          action.id,
          action.name,
          true,
          action.at,
        ),
      );
    case "screenPreview":
      return { ...state, previews: { ...state.previews, [action.id]: action.url } };
    case "friendLeft":
      return update(state, action.room, (room) => {
        const { [action.id]: _, ...online } = room.online;
        return presence({ ...room, online }, action.id, action.name, false, action.at);
      });
    case "message": {
      const { id, name: from, text, at } = action;
      return update(state, action.room, addLine({ kind: "message", id, from, text, at }));
    }
    case "image": {
      const { id, name: from, url, at } = action;
      return update(
        state,
        action.room,
        addImage({ kind: "message", id, from, text: "", image: url, at }),
      );
    }
    case "sentImage": {
      const { url, at } = action;
      const line: Line = {
        kind: "message",
        id: "me",
        from: "You",
        mine: true,
        text: "",
        image: url,
        at,
      };
      return update(state, action.room, addImage(line));
    }
    case "said": {
      const { text, at } = action;
      const line: Line = { kind: "message", id: "me", from: "You", mine: true, text, at };
      return update(state, action.room, addLine(line));
    }
    case "notSent":
      return update(
        state,
        action.room,
        addLine({ kind: "notice", text: `Not sent: ${action.reason}`, at: action.at }),
      );
    // Handled by the screen sharing, not part of the screen state.
    case "signal":
      return state;
    case "select":
      return { ...state, current: action.room };
    case "log":
      return { ...state, log: [...state.log, action.text].slice(-200) };
    case "serverStatus":
      return { ...state, server: action.status, serverName: action.name };
    case "serverUnreachable":
      return {
        ...state,
        unreachable: action.rooms.length > 0 ? { ip: action.ip, rooms: action.rooms } : null,
      };
    case "inviteChanged": {
      const left = state.unreachable?.rooms.filter((room) => room !== action.room) ?? [];
      return {
        ...state,
        rooms: state.rooms.map((r) =>
          r.name === action.room ? { ...r, invite: action.invite } : r,
        ),
        unreachable:
          state.unreachable && left.length > 0 ? { ...state.unreachable, rooms: left } : null,
      };
    }
    case "dismissUnreachable":
      return { ...state, unreachable: null };
    case "peerLink":
      return { ...state, links: { ...state.links, [action.id]: action.kind } };
    case "peerNet":
      return { ...state, nets: { ...state.nets, [action.id]: action.net } };
  }
}
