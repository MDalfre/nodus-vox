// The screen state, built entirely from the events the Rust side emits.

export type NodeEvent =
  | { type: "roomJoined"; room: string; invite: string; new: boolean }
  | { type: "roomLeft"; room: string }
  | { type: "friendJoined"; room: string; id: string; name: string }
  | { type: "friendLeft"; room: string; id: string; name: string }
  | { type: "message"; room: string; id: string; name: string; text: string }
  | { type: "notSent"; room: string; reason: string }
  | { type: "signal"; room: string; id: string; name: string; data: string }
  | { type: "log"; text: string }
  | { type: "serverStatus"; status: ServerStatus }
  | { type: "peerLink"; id: string; kind: LinkKind };

/** "none": no room has a server. "relay": online, and reachable through its relay too. */
export type ServerStatus = "none" | "connecting" | "online" | "relay" | "offline";

/** How we reach a friend: "relayed" goes through the server, which carries text only. */
export type LinkKind = "direct" | "relayed" | "none";

/** `from` is missing on notices. */
export type Line = { from?: string; mine?: boolean; text: string };

export type Room = {
  name: string;
  invite: string;
  online: Record<string, string>;
  lines: Line[];
};

export type State = {
  rooms: Room[];
  current: string;
  log: string[];
  server: ServerStatus;
  /** By PeerId, for everyone we have had a connection with. */
  links: Record<string, LinkKind>;
};

export type Action =
  | NodeEvent
  | { type: "select"; room: string }
  | { type: "said"; room: string; text: string };

export const initialState: State = {
  rooms: [],
  current: "",
  log: [],
  server: "connecting",
  links: {},
};

/** Keeps memory bounded on long sessions. */
const MAX_LINES = 500;

function update(state: State, name: string, change: (room: Room) => Room): State {
  return { ...state, rooms: state.rooms.map((room) => (room.name === name ? change(room) : room)) };
}

const addLine = (line: Line) => (room: Room) => ({
  ...room,
  lines: [...room.lines, line].slice(-MAX_LINES),
});

export function reducer(state: State, action: Action): State {
  switch (action.type) {
    case "roomJoined": {
      const room: Room = { name: action.room, invite: action.invite, online: {}, lines: [] };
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
        addLine({ text: `${action.name} is in the channel` })({
          ...room,
          online: { ...room.online, [action.id]: action.name },
        }),
      );
    case "friendLeft":
      return update(state, action.room, (room) => {
        const { [action.id]: _, ...online } = room.online;
        return addLine({ text: `${action.name} left` })({ ...room, online });
      });
    case "message":
      return update(state, action.room, addLine({ from: action.name, text: action.text }));
    case "said":
      return update(state, action.room, addLine({ from: "You", mine: true, text: action.text }));
    case "notSent":
      return update(state, action.room, addLine({ text: `Not sent: ${action.reason}` }));
    // Handled by the screen sharing, not part of the screen state.
    case "signal":
      return state;
    case "select":
      return { ...state, current: action.room };
    case "log":
      return { ...state, log: [...state.log, action.text].slice(-200) };
    case "serverStatus":
      return { ...state, server: action.status };
    case "peerLink":
      return { ...state, links: { ...state.links, [action.id]: action.kind } };
  }
}
