import { FormEvent, useEffect, useRef, useState } from "react";
import { Mic, MicOff, NoConnection, PhoneOff, Screen, Stop } from "./icons";
import logo from "./logo.svg";
import { RoomChoice, RoomFields, useRoomChoice } from "./RoomForm";
import { ShareState } from "./share";
import { State } from "./state";
import { Video } from "./Video";
import { VoiceState } from "./voice";

type Props = {
  state: State;
  nick: string;
  error: string;
  share: ShareState;
  voice: VoiceState;
  onJoinVoice: (room: string, friends: string[]) => void;
  onLeaveVoice: () => void;
  onToggleMute: () => void;
  micLevel: () => number;
  onShare: (room: string, friends: string[]) => void;
  onStopSharing: () => void;
  onWatch: (id: string) => void;
  onStopWatching: (id: string) => void;
  onSelect: (room: string) => void;
  onSay: (room: string, text: string) => void;
  onAdd: (choice: RoomChoice) => Promise<boolean>;
  onLeave: (room: string) => void;
};

/** "Bob (a1b2c3)" → "Bob". The full form stays in the tooltip. */
const short = (name: string) => name.replace(/ \([^()]*\)$/, "");

/** Moves while our microphone picks something up. */
function Level({ read }: { read: () => number }) {
  const [level, setLevel] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setLevel(read()), 100);
    return () => clearInterval(timer);
  }, [read]);
  return <meter title="Your microphone" min={0} max={1} value={level} />;
}

export function Chat(props: Props) {
  const { state, share, voice, onSelect, onSay, onAdd, onLeave } = props;
  const [text, setText] = useState("");
  const [adding, setAdding] = useState(false);
  const [leaving, setLeaving] = useState("");
  const [copied, setCopied] = useState("");
  const form = useRoomChoice("join");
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
  }

  const live = (roomName: string, id: string) =>
    share.screens.some((screen) => screen.room === roomName && screen.id === id) && (
      <em>LIVE</em>
    );

  /** The microphone next to whoever is in the voice channel of this room. */
  const mic = (roomName: string, id: string) => {
    const member = voice.members[id];
    if (member?.room !== roomName) return null;
    if (member.failed) return <NoConnection title="No direct connection" />;
    return member.muted ? <MicOff title="Muted" /> : <Mic title="In voice" />;
  };

  return (
    <div className="chat">
      <aside>
        <h1 className="brand">
          <img src={logo} alt="" />
          NodusV
        </h1>
        <h2>Rooms</h2>
        {state.rooms.map((r) => (
          <section key={r.name}>
            <button
              className={r.name === state.current ? "room active" : "room"}
              onClick={() => onSelect(r.name)}
            >
              {r.name}
            </button>
            <ul className="members">
              <li>
                {props.nick} <small>(you)</small>
                {voice.room === r.name &&
                  (voice.muted ? <MicOff title="Muted" /> : <Mic title="In voice" />)}
                {share.sharing === r.name && <em>LIVE</em>}
              </li>
              {Object.entries(r.online).map(([id, name]) => (
                <li key={id} title={name}>
                  {short(name)}
                  {mic(r.name, id)}
                  {live(r.name, id)}
                </li>
              ))}
            </ul>
          </section>
        ))}
        <button className="tab" onClick={() => setAdding(!adding)}>
          {adding ? "Cancel" : "+ Add room"}
        </button>
        {adding && (
          <form onSubmit={add}>
            <RoomFields form={form} />
            <button className="primary">OK</button>
          </form>
        )}
        {voice.room && (
          <div className="voicebar">
            <span>
              Voice: <b>{voice.room}</b>
            </span>
            <Level read={props.micLevel} />
            <button className={voice.muted ? "tab active" : "tab"} onClick={props.onToggleMute}>
              {voice.muted ? <MicOff /> : <Mic />}
              {voice.muted ? "Unmute" : "Mute"}
            </button>
            <button className="share stop" onClick={props.onLeaveVoice}>
              <PhoneOff />
              Leave voice
            </button>
          </div>
        )}
        <details className="log">
          <summary>Network log</summary>
          <pre>{state.log.join("\n")}</pre>
        </details>
      </aside>

      <main>
        {room ? (
          <>
            <header>
              <strong>{room.name}</strong>
              {voice.room !== room.name && (
                <button
                  className="share"
                  onClick={() => props.onJoinVoice(room.name, Object.keys(room.online))}
                >
                  <Mic />
                  Join voice
                </button>
              )}
              <button className="tab" onClick={() => copy(room.invite)}>
                {copied === room.invite ? "Copied!" : "Copy invite"}
              </button>
              <button
                className="tab"
                onClick={() => {
                  if (leaving !== room.name) return setLeaving(room.name);
                  onLeave(room.name);
                  setLeaving("");
                }}
                onBlur={() => setLeaving("")}
              >
                {leaving === room.name ? "Click again to leave" : "Leave"}
              </button>
              {share.sharing === room.name ? (
                <button className="share stop" onClick={props.onStopSharing}>
                  <Stop />
                  Stop sharing ({share.viewers} watching)
                </button>
              ) : (
                <button
                  className="share"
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
                  <button className="tab" onClick={() => props.onStopWatching(screen.id)}>
                    Connecting… cancel
                  </button>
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
          <p className="hint">Add a room to start talking.</p>
        )}
      </main>
    </div>
  );
}
