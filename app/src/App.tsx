import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { Chat } from "./Chat";
import { RoomChoice } from "./RoomForm";
import { LAST_ROOM_KEY, Saved, Setup } from "./Setup";
import { silent, Voice } from "./voice";
import { ASK_AGAIN_MS, askSignal, isAsk } from "./ask";
import { idle, LIVE_AGAIN_MS, ScreenShare } from "./share";
import { Arrivals, play } from "./sounds";
import { Action, initialState, NodeEvent, reducer } from "./state";
import { errorToast } from "./errors";
import { prepareImage } from "./image";
import { startPreviews } from "./preview";
import { ToastContext, Toasts, useToastList } from "./toasts";
import { UpdateBar } from "./Updater";
import { MeetingPointBar } from "./MeetingPointBar";
import {
  NetInfo,
  netSignal,
  PeerNet,
  probe,
  readNetSignal,
  samePeerNet,
  toPeerNet,
} from "./netinfo";
import "./App.css";

/** Which part of the app a failed command belongs to, for the toast. */
const SOURCES: Record<string, string> = {
  join_room: "Channel",
  create_room: "Channel",
  leave_room: "Channel",
  say: "Chat",
  send_image: "Chat",
};

/** `Omit` that keeps a union a union (the plain one would merge its members). */
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

const sendSignal = (room: string, to: string, data: string) => invoke("signal", { room, to, data });

/** How often our connection is checked again (a router may get IPv6, a laptop change networks). */
const NET_CHECK_MS = 10 * 60_000;

export default function App() {
  const [state, dispatchAt] = useReducer(reducer, initialState);
  // Stamps every action with the time here, outside the reducer (React may call it twice).
  const dispatch = useCallback(
    (action: DistributiveOmit<Action, "at">) => dispatchAt({ ...action, at: Date.now() } as Action),
    [],
  );
  const [saved, setSaved] = useState<Saved>();
  const [online, setOnline] = useState(false);
  // Read by `call` right after going online, before React has redrawn with the new state.
  const isOnline = useRef(false);
  const [error, setError] = useState("");
  const [nick, setNick] = useState("");
  const toasts = useToastList();
  const { push } = toasts;
  const [share, setShare] = useState(idle);
  /** Plays a sound, unless we are deafened. Used by listeners that are set up once. */
  const ring = useRef<typeof play>(play);
  const [screens] = useState(
    () =>
      new ScreenShare(
        sendSignal,
        setShare,
        (text, e) => push(errorToast("Screen", text, e)),
        (text) => dispatch({ type: "log", text }),
        () => ring.current("viewer"),
      ),
  );
  const [arrivals] = useState(() => new Arrivals());
  const [net, setNet] = useState<NetInfo>();
  const [checkingNet, setCheckingNet] = useState(false);
  // Read inside the event listener, which is set up once.
  const sentNet = useRef<PeerNet>(undefined);
  const rooms = useRef(state.rooms);
  rooms.current = state.rooms;
  const [voiceState, setVoiceState] = useState(silent);
  const [voice] = useState(
    () =>
      new Voice(
        sendSignal,
        setVoiceState,
        (text, e) => push(errorToast("Voice", text, e)),
        (text) => dispatch({ type: "log", text }),
      ),
  );

  ring.current = (sound) => {
    if (!voiceState.deafened) play(sound);
  };

  useEffect(() => {
    /** Tells a friend what is going on on our side. */
    const introduce = (room: string, id: string) => {
      if (sentNet.current)
        void sendSignal(room, id, netSignal(sentNet.current)).catch(() => {});
      screens.friendJoined(room, id);
      voice.friendJoined(room, id);
    };
    const ask = (room: string, id: string) => void sendSignal(room, id, askSignal()).catch(() => {});
    const unlisten = listen<NodeEvent>("node-event", ({ payload }) => {
      if (payload.type === "friendJoined") {
        if (arrivals.joined(payload.room, payload.id, performance.now())) ring.current("friend");
        const { room, id } = payload;
        introduce(room, id);
        ask(room, id);
        setTimeout(() => {
          if (rooms.current.some(({ name, online }) => name === room && id in online)) ask(room, id);
        }, ASK_AGAIN_MS);
      }
      if (payload.type === "friendLeft") {
        arrivals.friendLeft(payload.room, payload.id, performance.now());
        screens.friendLeft(payload.room, payload.id);
        voice.friendLeft(payload.room, payload.id);
      }
      if (payload.type === "roomLeft") {
        screens.roomLeft(payload.room);
        voice.roomLeft(payload.room);
      }
      if (payload.type === "signal") {
        if (isAsk(payload.data)) introduce(payload.room, payload.id);
        void screens.receive(payload.room, payload.id, payload.name, payload.data);
        void voice.receive(payload.room, payload.id, payload.data);
        const theirs = readNetSignal(payload.data);
        if (theirs) dispatch({ type: "peerNet", id: payload.id, net: theirs });
      }
      dispatch(payload);
    });
    invoke<Saved>("saved_profile")
      .then(setSaved)
      .catch((e) => {
        setError(String(e));
        setSaved({ nick: "", rooms: [] });
      });
    return () => void unlisten.then((stop) => stop());
  }, [screens, voice, arrivals, dispatch]);

  /** Tests our connection and tells every friend online if it changed. */
  const checkNet = useCallback(async () => {
    setCheckingNet(true);
    try {
      const info = await probe();
      setNet(info);
      const mine = toPeerNet(info);
      if (samePeerNet(mine, sentNet.current)) return;
      sentNet.current = mine;
      for (const room of rooms.current) {
        for (const id of Object.keys(room.online))
          void sendSignal(room.name, id, netSignal(mine)).catch(() => {});
      }
    } catch (e) {
      dispatch({ type: "log", text: `Could not test the connection: ${e}` });
    } finally {
      setCheckingNet(false);
    }
  }, [dispatch]);

  useEffect(() => {
    if (!online) return;
    void checkNet();
    const timer = setInterval(() => void checkNet(), NET_CHECK_MS);
    const again = () => void checkNet();
    window.addEventListener("online", again);
    return () => {
      clearInterval(timer);
      window.removeEventListener("online", again);
    };
  }, [online, checkNet]);

  // We are only in the room we are looking at, plus any where something is going on.
  const active = useMemo(() => {
    const rooms = new Set([state.current, voiceState.room, share.sharing]);
    share.screens.filter((s) => s.status !== "offered").forEach((s) => rooms.add(s.room));
    return [...rooms].filter((room): room is string => !!room).sort();
  }, [state.current, voiceState.room, share.sharing, share.screens]);
  const activeKey = active.join("\n");

  // Opened first next time.
  useEffect(() => {
    if (state.current) localStorage.setItem(LAST_ROOM_KEY, state.current);
  }, [state.current]);

  useEffect(() => {
    if (!online) return;
    const rooms = activeKey ? activeKey.split("\n") : [];
    arrivals.setRooms(rooms, performance.now());
    void invoke("set_active", { rooms });
  }, [online, activeKey, arrivals]);

  // While we share, friends in the channel get a small picture of the screen for their live card.
  useEffect(() => {
    const room = share.sharing;
    const track = room && screens.capture();
    if (!track) return;
    // A preview that does not arrive is not worth a toast: the next one comes soon.
    return startPreviews(
      track,
      (image) => void invoke("send_preview", { room, image }).catch(() => {}),
    );
  }, [share.sharing, screens]);

  useEffect(() => {
    if (!share.sharing) return;
    const timer = setInterval(() => screens.announceAgain(), LIVE_AGAIN_MS);
    return () => clearInterval(timer);
  }, [share.sharing, screens]);

  /**
   * Calls Rust and shows the error, if any: next to the form on the first screen, as a toast once
   * we are in.
   */
  async function call(command: string, args: Record<string, unknown>) {
    try {
      await invoke(command, args);
      setError("");
      return true;
    } catch (e) {
      if (isOnline.current) push(errorToast(SOURCES[command] ?? "Network", String(e)));
      else setError(String(e));
      return false;
    }
  }

  async function add(choice: RoomChoice) {
    switch (choice.kind) {
      case "join":
        return call("join_room", { invite: choice.invite, name: choice.name });
      case "create":
        return call("create_room", { name: choice.name, server: choice.server });
      case "saved":
        return true;
    }
  }

  /** Moves channels whose meeting point stopped answering; their invite codes change with it. */
  async function moveRooms(rooms: string[], server: string) {
    if (!(await call("change_server", { rooms, server }))) return false;
    const channels = rooms.map((room) => `#${room}`).join(", ");
    push({
      tone: "info",
      source: "Network",
      text: `${channels} moved to a new meeting point, so the invite code changed. Friends who cannot find you need the new one.`,
    });
    return true;
  }

  async function start(nick: string, choice: RoomChoice) {
    // Replaces the meeting point of every channel; the one of a new channel goes only with it.
    const server = choice.kind === "saved" ? choice.server : "";
    if (choice.kind === "join" && !(await call("check_invite", { invite: choice.invite }))) return;
    if (!(await call("start", { nick, server }))) return;
    setNick(nick);
    setOnline(true);
    isOnline.current = true;
    if (choice.kind === "saved") dispatch({ type: "select", room: choice.room });
    else await add(choice);
  }

  if (!saved) return null;
  return (
    <ToastContext.Provider value={toasts.push}>
      <div className="app">
        <UpdateBar />
        {online && state.unreachable && (
          <MeetingPointBar
            ip={state.unreachable.ip}
            rooms={state.unreachable.rooms}
            onMove={(server) => moveRooms(state.unreachable?.rooms ?? [], server)}
            onDismiss={() => dispatch({ type: "dismissUnreachable" })}
          />
        )}
        {online ? content() : <Setup saved={saved} error={error} onStart={start} />}
      </div>
      <Toasts toasts={toasts.toasts} onDismiss={toasts.dismiss} />
    </ToastContext.Provider>
  );

  function content() {
    return (
      <Chat
        state={state}
        active={active}
        nick={nick}
        share={share}
        voice={voiceState}
        voiceControls={voice}
        net={net}
        checkingNet={checkingNet}
        onCheckNet={() => void checkNet()}
        onWatch={(id) => screens.watch(id)}
        onStopWatching={(id) => screens.stopWatching(id)}
        onShare={(room, friends, compatible) => screens.start(room, friends, compatible)}
        onStopSharing={() => screens.stop()}
        onSelect={(room) => dispatch({ type: "select", room })}
        onSay={async (room, text) => {
          if (await call("say", { room, text })) dispatch({ type: "said", room, text });
        }}
        onSendImage={async (room, file) => {
          try {
            const { url, base64 } = await prepareImage(file);
            if (await call("send_image", { room, image: base64 }))
              dispatch({ type: "sentImage", room, url });
          } catch (e) {
            push({
              tone: "error",
              source: "Chat",
              text: e instanceof Error ? e.message : String(e),
            });
          }
        }}
        onAdd={add}
        onLeave={(room) => call("leave_room", { room })}
      />
    );
  }
}
