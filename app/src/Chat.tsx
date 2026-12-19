import { FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { AddPerson, Close, Hash, Mic, More, Plus, Screen, Stop } from "./icons";
import logo from "./logo.svg";
import { Lines } from "./Lines";
import { Confirm, Menu, MenuItem, MenuPlace } from "./menu";
import { useToast } from "./toasts";
import { Members, Person, short } from "./Members";
import { RoomChoice, RoomFields, useRoomChoice } from "./RoomForm";
import { ShareState } from "./share";
import { Room, ServerStatus, State } from "./state";
import { Video } from "./Video";
import { Voice, VoiceState } from "./voice";
import { Settings } from "./Settings";
import { UserBar } from "./UserBar";
import { VoicePanel } from "./VoicePanel";

type Props = {
  state: State;
  /** Rooms we are in now; the others are only in the list. */
  active: string[];
  nick: string;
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
  const [menu, setMenu] = useState<{ room: string; place: MenuPlace }>();
  const [settings, setSettings] = useState(false);
  const closeMenu = useCallback(() => setMenu(undefined), []);
  const toast = useToast();
  const form = useRoomChoice("join");
  const speaking = useSpeaking(voiceControls);
  const bottom = useRef<HTMLDivElement>(null);
  const room = state.rooms.find((r) => r.name === state.current);
  const offers = share.screens.filter((screen) => screen.status !== "watching");
  const watching = share.screens.filter((screen) => screen.status === "watching");
  const alone = !room || Object.keys(room.online).length === 0;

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

  async function copy(r: Room) {
    try {
      await navigator.clipboard.writeText(r.invite);
      toast({ tone: "info", text: `Invite to #${r.name} copied. Send it to a friend.` });
    } catch (e) {
      toast({ tone: "error", text: `Could not copy the invite: ${e}` });
    }
  }

  function menuItems(name: string): MenuItem[] {
    const r = state.rooms.find((other) => other.name === name);
    return [
      ...(r ? [{ label: "Copy invite", onSelect: () => void copy(r) }] : []),
      { label: "Leave channel", danger: true, onSelect: () => setLeaving(name) },
    ];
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
        <nav className="channels" aria-labelledby="channels-title">
          <h2 id="channels-title">Channels</h2>
          {state.rooms.map((r) => (
            <section key={r.name}>
              <button
                className={r.name === state.current ? "channel active" : "channel"}
                onClick={() => onSelect(r.name)}
                onContextMenu={(event) => {
                  event.preventDefault();
                  setMenu({ room: r.name, place: { x: event.clientX, y: event.clientY } });
                }}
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
          {adding ? (
            <form className="card" onSubmit={add} aria-label="Add channel">
              <div className="card-title">
                <b>Add channel</b>
                <button
                  type="button"
                  className="quiet icon-button"
                  aria-label="Close"
                  title="Close"
                  onClick={() => setAdding(false)}
                >
                  <Close />
                </button>
              </div>
              <RoomFields form={form} />
              <button className="primary">{form.kind === "create" ? "Create" : "Join"}</button>
            </form>
          ) : (
            <button className="add-channel" onClick={() => setAdding(true)}>
              <Plus />
              Add channel
            </button>
          )}
        </nav>
        <div className="bottom">
          {voice.room && <VoicePanel state={voice} controls={voiceControls} />}
          <UserBar
            nick={props.nick}
            voice={voice}
            controls={voiceControls}
            onSettings={() => setSettings(true)}
          />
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
              {voice.room !== room.name && (
                <button
                  className="primary"
                  title="Join voice"
                  onClick={() => void voiceControls.join(room.name, Object.keys(room.online))}
                >
                  <Mic />
                  <span className="label">Join voice</span>
                </button>
              )}
              {share.sharing === room.name ? (
                <button className="stop" title="Stop sharing" onClick={props.onStopSharing}>
                  <Stop />
                  <span className="label">Stop sharing ({share.viewers} watching)</span>
                </button>
              ) : (
                <button
                  className="secondary"
                  aria-disabled={alone}
                  title={alone ? "Nobody else is online in this channel" : "Share screen"}
                  onClick={() => !alone && props.onShare(room.name, Object.keys(room.online))}
                >
                  <Screen />
                  <span className="label">Share screen</span>
                </button>
              )}
              <button className="quiet" title="Copy the invite code" onClick={() => copy(room)}>
                <AddPerson />
                <span className="label">Invite</span>
              </button>
              <button
                className="quiet icon-button"
                aria-label="More"
                title="More"
                aria-haspopup="menu"
                onClick={(event) => {
                  const box = event.currentTarget.getBoundingClientRect();
                  setMenu({
                    room: room.name,
                    place: { x: box.right, y: box.bottom + 4, alignRight: true },
                  });
                }}
              >
                <More />
              </button>
            </header>
            {offers.map((screen) => (
              <div key={screen.id} className="offer">
                <span>
                  <b title={screen.name}>{short(screen.name)}</b> is sharing their screen
                  {screen.room !== room.name && ` in ${screen.room}`}
                </span>
                {screen.status === "offered" ? (
                  <button className="primary" onClick={() => props.onWatch(screen.id)}>
                    Watch
                  </button>
                ) : (
                  <button onClick={() => props.onStopWatching(screen.id)}>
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
              <Lines lines={room.lines} />
              <div ref={bottom} />
            </div>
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
      {menu && <Menu items={menuItems(menu.room)} place={menu.place} onClose={closeMenu} />}
      {settings && (
        <Settings
          nick={props.nick}
          voice={voice}
          controls={voiceControls}
          log={state.log}
          onClose={() => setSettings(false)}
        />
      )}
      {leaving && (
        <Confirm
          title={`Leave #${leaving}?`}
          confirm="Leave channel"
          onCancel={() => setLeaving("")}
          onConfirm={() => {
            onLeave(leaving);
            setLeaving("");
          }}
        >
          It leaves your list. To come back you will need its invite code again.
        </Confirm>
      )}
    </div>
  );
}
