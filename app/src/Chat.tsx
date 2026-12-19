import { FormEvent, useEffect, useRef, useState } from "react";
import { Copy, Exit, Hash, Mic, Plus, Screen, Stop } from "./icons";
import logo from "./logo.svg";
import { Members, Person, short } from "./Members";
import { RoomChoice, RoomFields, useRoomChoice } from "./RoomForm";
import { ShareState } from "./share";
import { Room, ServerStatus, State } from "./state";
import { Video } from "./Video";
import { Voice, VoiceState } from "./voice";
import { VoicePanel } from "./VoicePanel";

type Props = {
  state: State;
  /** Rooms we are in now; the others are only in the list. */
  active: string[];
  nick: string;
  error: string;
  share: ShareState;
  voice: VoiceState;
  voiceControls: Voice;
  onShare: (room: string, friends: string[]) => void;
  onStopSharing: () => void;
  onWatch: (id: string) => void;
  onStopWatching: (id: string) => void;
  onSelect: (room: string) => void;
  onSay: (room: string, text: string) => void;
  onAdd: (choice: RoomChoice) => Promise<boolean>;
  onLeave: (room: string) => void;
};

const SERVER: Record<ServerStatus, { label: string; tone: string; detail: string }> = {
  online: { label: "Online", tone: "good", detail: "Connected to the server" },
  relay: {
    label: "Online",
    tone: "good",
    detail: "Connected to the server; friends can also reach you through its relay",
  },
  connecting: { label: "Connecting…", tone: "wait", detail: "Trying to reach the server" },
  none: {
    label: "LAN only",
    tone: "wait",
    detail: "No server: only friends on your network or at saved addresses",
  },
  offline: {
    label: "No server",
    tone: "bad",
    detail: "Lost the server. Friends already connected stay; new ones may not find you",
  },
};

/** A dot and a word for how we reach the server. */
function ServerBadge({ status }: { status: ServerStatus }) {
  const { label, tone, detail } = SERVER[status];
  return (
    <p className={`server ${tone}`} title={detail} role="status">
      <span className="dot" />
      {label}
    </p>
  );
}

/** Ids of who is talking, refreshed a few times per second. */
function useSpeaking(controls: Voice) {
  const [speaking, setSpeaking] = useState("");
  useEffect(() => {
    // Kept as one string so that React only redraws when it changes.
    const timer = setInterval(() => setSpeaking(controls.speaking().join(" ")), 150);
    return () => clearInterval(timer);
  }, [controls]);
  return speaking.split(" ");
}

export function Chat(props: Props) {
  const { state, share, voice, voiceControls, onSelect, onSay, onAdd, onLeave } = props;
  const [text, setText] = useState("");
  const [adding, setAdding] = useState(false);
  const [leaving, setLeaving] = useState("");
  const [copied, setCopied] = useState("");
  const form = useRoomChoice("join");
  const speaking = useSpeaking(voiceControls);
  const bottom = useRef<HTMLDivElement>(null);
  const room = state.rooms.find((r) => r.name === state.current);
  const offers = share.screens.filter((screen) => screen.status !== "watching");
  const watching = share.screens.filter((screen) => screen.status === "watching");

  useEffect(() => {
    bottom.current?.scrollIntoView();
  }, [room?.name, room?.lines.length]);

  function send(event: FormEvent) {
    event.preventDefault();
    if (room && text.trim()) {
      onSay(room.name, text.trim());
      setText("");
    }
  }

  async function add(event: FormEvent) {
    event.preventDefault();
    if (await onAdd(form.choice)) {
      setAdding(false);
      form.setInvite("");
      form.setName("");
    }
  }

  async function copy(invite: string) {
    await navigator.clipboard.writeText(invite);
    setCopied(invite);
    setTimeout(() => setCopied(""), 2000);
  }

  function people(r: Room): Person[] {
    const inThisVoice = voice.room === r.name;
    const me: Person = {
      id: "me",
      name: props.nick,
      me: true,
      live: share.sharing === r.name,
      speaking: inThisVoice && speaking.includes("me"),
      voice: inThisVoice ? { muted: voice.muted, failed: false, volume: 1 } : undefined,
    };
    const friends = Object.entries(r.online).map(([id, name]) => {
      const member = voice.members[id]?.room === r.name ? voice.members[id] : undefined;
      return {
        id,
        name,
        live: share.screens.some((screen) => screen.room === r.name && screen.id === id),
        speaking: !!member && speaking.includes(id),
        link: state.links[id],
        voice: member,
      };
    });
    return [me, ...friends];
  }

  return (
    <div className="chat">
      <aside>
        <h1 className="brand">
          <img src={logo} alt="" />
          NodusV
        </h1>
        <ServerBadge status={state.server} />
        <h2>Channels</h2>
        {state.rooms.map((r) => (
          <section key={r.name}>
            <button
              className={r.name === state.current ? "channel active" : "channel"}
              onClick={() => onSelect(r.name)}
            >
              <Hash />
              {r.name}
            </button>
            {props.active.includes(r.name) && (
              <Members
                people={people(r)}
                onVolume={(id, volume) => voiceControls.setVolume(id, volume)}
              />
            )}
          </section>
        ))}
        <button className="add-channel" onClick={() => setAdding(!adding)}>
          <Plus />
          {adding ? "Cancel" : "Add channel"}
        </button>
        {adding && (
          <form className="card" onSubmit={add}>
            <RoomFields form={form} />
            <button className="primary">OK</button>
          </form>
        )}
        <div className="bottom">
          {voice.room && <VoicePanel state={voice} controls={voiceControls} />}
          <details>
            <summary>Network log</summary>
            <pre>{state.log.join("\n")}</pre>
          </details>
        </div>
      </aside>

      <main>
        {room ? (
          <>
            <header>
              <strong>
                <Hash />
                {room.name}
              </strong>
              <button className="quiet" title="Copy invite" onClick={() => copy(room.invite)}>
                <Copy />
                {copied === room.invite && "Copied!"}
              </button>
              <button
                className="quiet"
                title="Leave channel"
                onClick={() => {
                  if (leaving !== room.name) return setLeaving(room.name);
                  onLeave(room.name);
                  setLeaving("");
                }}
                onBlur={() => setLeaving("")}
              >
                <Exit />
                {leaving === room.name && "Click again to leave"}
              </button>
              {voice.room !== room.name && (
                <button
                  className="primary"
                  onClick={() => void voiceControls.join(room.name, Object.keys(room.online))}
                >
                  <Mic />
                  Join voice
                </button>
              )}
              {share.sharing === room.name ? (
                <button className="stop" onClick={props.onStopSharing}>
                  <Stop />
                  Stop sharing ({share.viewers} watching)
                </button>
              ) : (
                <button
                  className="primary"
                  onClick={() => props.onShare(room.name, Object.keys(room.online))}
                >
                  <Screen />
                  Share screen
                </button>
              )}
            </header>
            {offers.map((screen) => (
              <div key={screen.id} className="offer">
                <span>
                  <b>{short(screen.name)}</b> is sharing their screen in {screen.room}
                </span>
                {screen.status === "offered" ? (
                  <button className="primary" onClick={() => props.onWatch(screen.id)}>
                    Watch
                  </button>
                ) : (
                  <button onClick={() => props.onStopWatching(screen.id)}>Connecting… cancel</button>
                )}
              </div>
            ))}
            {watching.length > 0 && (
              <div className="stage">
                {watching.map((screen) => (
                  <Video
                    key={screen.id}
                    screen={screen}
                    onStop={() => props.onStopWatching(screen.id)}
                  />
                ))}
              </div>
            )}
            <div className="lines">
              {room.lines.map((line, index) =>
                line.from ? (
                  <p key={index} className={line.mine ? "mine" : undefined}>
                    <b>{line.from}</b> {line.text}
                  </p>
                ) : (
                  <p key={index} className="hint">
                    {line.text}
                  </p>
                ),
              )}
              <div ref={bottom} />
            </div>
            {props.error && <p className="error">{props.error}</p>}
            <form className="composer" onSubmit={send}>
              <input
                value={text}
                onChange={(e) => setText(e.target.value)}
                placeholder={`Message ${room.name}`}
                maxLength={2000}
                autoFocus
              />
              <button className="primary">Send</button>
            </form>
          </>
        ) : (
          <p className="hint">Add a channel to start talking.</p>
        )}
      </main>
    </div>
  );
}
