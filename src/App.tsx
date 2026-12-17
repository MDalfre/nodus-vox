import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useEffect, useReducer, useState } from "react";
import { Chat } from "./Chat";
import { RoomChoice } from "./RoomForm";
import { Saved, Setup } from "./Setup";
import { initialState, NodeEvent, reducer } from "./state";
import "./App.css";

export default function App() {
  const [state, dispatch] = useReducer(reducer, initialState);
  const [saved, setSaved] = useState<Saved>();
  const [online, setOnline] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const unlisten = listen<NodeEvent>("node-event", (event) => dispatch(event.payload));
    invoke<Saved>("saved_profile")
      .then(setSaved)
      .catch((e) => {
        setError(String(e));
        setSaved({ nick: "", rooms: [] });
      });
    return () => void unlisten.then((stop) => stop());
  }, []);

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

  async function start(nick: string, server: string, choice: RoomChoice) {
    if (choice.kind === "join" && !(await call("check_invite", { invite: choice.invite }))) return;
    if (!(await call("start", { nick, server }))) return;
    setOnline(true);
    await add(choice);
  }

  if (!saved) return null;
  if (!online) return <Setup saved={saved} error={error} onStart={start} />;
  return (
    <Chat
      state={state}
      error={error}
      onSelect={(room) => dispatch({ type: "select", room })}
      onSay={async (room, text) => {
        if (await call("say", { room, text })) dispatch({ type: "said", room, text });
      }}
      onAdd={add}
      onLeave={(room) => call("leave_room", { room })}
    />
  );
}
