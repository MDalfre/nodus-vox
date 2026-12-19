import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useCallback, useEffect, useMemo, useReducer, useState } from "react";
import { Chat } from "./Chat";
import { RoomChoice } from "./RoomForm";
import { Saved, Setup } from "./Setup";
import { silent, Voice } from "./voice";
import { idle, ScreenShare } from "./share";
import { Action, initialState, NodeEvent, reducer } from "./state";
import { ToastContext, Toasts, useToastList } from "./toasts";
import "./App.css";

/** `Omit` that keeps a union a union (the plain one would merge its members). */
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

const sendSignal = (room: string, to: string, data: string) => invoke("signal", { room, to, data });

export default function App() {
  const [state, dispatchAt] = useReducer(reducer, initialState);
  // Stamps every action with the time here, outside the reducer (React may call it twice).
  const dispatch = useCallback(
    (action: DistributiveOmit<Action, "at">) => dispatchAt({ ...action, at: Date.now() } as Action),
    [],
  );
  const [saved, setSaved] = useState<Saved>();
  const [online, setOnline] = useState(false);
  const [error, setError] = useState("");
  const [nick, setNick] = useState("");
  const [share, setShare] = useState(idle);
  const [screens] = useState(() => new ScreenShare(sendSignal, setShare));
  const [voiceState, setVoiceState] = useState(silent);
  const [voice] = useState(() => new Voice(sendSignal, setVoiceState));
  const toasts = useToastList();

  useEffect(() => {
    const unlisten = listen<NodeEvent>("node-event", ({ payload }) => {
      if (payload.type === "friendJoined") {
        screens.friendJoined(payload.room, payload.id);
        voice.friendJoined(payload.room, payload.id);
      }
      if (payload.type === "friendLeft") {
        screens.friendLeft(payload.room, payload.id);
        voice.friendLeft(payload.room, payload.id);
      }
      if (payload.type === "roomLeft") {
        screens.roomLeft(payload.room);
        voice.roomLeft(payload.room);
      }
      if (payload.type === "signal") {
        void screens.receive(payload.room, payload.id, payload.name, payload.data);
        void voice.receive(payload.room, payload.id, payload.data);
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
  }, [screens, voice, dispatch]);

  // We are only in the room we are looking at, plus any where something is going on.
  const active = useMemo(() => {
    const rooms = new Set([state.current, voiceState.room, share.sharing]);
    share.screens.filter((s) => s.status !== "offered").forEach((s) => rooms.add(s.room));
    return [...rooms].filter((room): room is string => !!room).sort();
  }, [state.current, voiceState.room, share.sharing, share.screens]);
  const activeKey = active.join("\n");

  useEffect(() => {
    if (online) void invoke("set_active", { rooms: activeKey ? activeKey.split("\n") : [] });
  }, [online, activeKey]);

  /** Calls Rust and shows the error, if any. */
  async function call(command: string, args: Record<string, unknown>) {
    try {
      await invoke(command, args);
      setError("");
      return true;
    } catch (e) {
      setError(String(e));
      return false;
    }
  }

  async function add(choice: RoomChoice) {
    switch (choice.kind) {
      case "join":
        return call("join_room", { invite: choice.invite, name: choice.name });
      case "create":
        return call("create_room", { name: choice.name });
      case "saved":
        return true;
    }
  }

  async function start(nick: string, choice: RoomChoice) {
    const server = choice.kind === "join" ? "" : choice.server;
    if (choice.kind === "join" && !(await call("check_invite", { invite: choice.invite }))) return;
    if (!(await call("start", { nick, server }))) return;
    setNick(nick);
    setOnline(true);
    if (choice.kind === "saved") dispatch({ type: "select", room: choice.room });
    else await add(choice);
  }

  if (!saved) return null;
  return (
    <ToastContext.Provider value={toasts.push}>
      {online ? content() : <Setup saved={saved} error={error} onStart={start} />}
      <Toasts toasts={toasts.toasts} onDismiss={toasts.dismiss} />
    </ToastContext.Provider>
  );

  function content() {
    return (
      <Chat
        state={state}
        active={active}
        error={error || voiceState.error || share.error}
        nick={nick}
        share={share}
        voice={voiceState}
        voiceControls={voice}
        onWatch={(id) => screens.watch(id)}
        onStopWatching={(id) => screens.stopWatching(id)}
        onShare={(room, friends) => screens.start(room, friends)}
        onStopSharing={() => screens.stop()}
        onSelect={(room) => dispatch({ type: "select", room })}
        onSay={async (room, text) => {
          if (await call("say", { room, text })) dispatch({ type: "said", room, text });
        }}
        onAdd={add}
        onLeave={(room) => call("leave_room", { room })}
      />
    );
  }
}
