import { DragEvent, FormEvent, useCallback, useEffect, useRef, useState } from "react";
import {
  AddPerson,
  ChevronDown,
  Close,
  Hash,
  Mic,
  More,
  PhoneOff,
  Picture,
  Play,
  Plus,
  Screen,
  Send,
  SidebarToggle,
  Stop,
} from "./icons";
import logo from "./logo.svg";
import { ACCEPTED_TYPES, firstImage } from "./image";
import { Lines } from "./Lines";
import { Confirm, Menu, MenuItem, MenuPlace } from "./menu";
import { useToast } from "./toasts";
import { Members, Person, short } from "./Members";
import { RoomChoice, RoomFields, useRoomChoice } from "./RoomForm";
import { canSendBeta } from "./encodeOnce";
import { ShareState } from "./share";
import { Room, ServerStatus, State } from "./state";
import { Video } from "./Video";
import { Voice, VoiceState } from "./voice";
import { Settings } from "./Settings";
import { NetInfo, toPeerNet } from "./netinfo";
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
  /** Our connection, once tested. */
  net?: NetInfo;
  checkingNet: boolean;
  onCheckNet: () => void;
  /** `beta`: the test way, encoded once for everyone (`encodeOnce.ts`). */
  onShare: (room: string, friends: string[], beta?: boolean) => void;
  onStopSharing: () => void;
  onWatch: (id: string) => void;
  onStopWatching: (id: string) => void;
  onSelect: (room: string) => void;
  onSay: (room: string, text: string) => void;
  /** A picture to send to the channel: pasted, dropped or picked. */
  onSendImage: (room: string, file: File) => void;
  onAdd: (choice: RoomChoice) => Promise<boolean>;
  onLeave: (room: string) => void;
};

const SERVER: Record<ServerStatus, { label: string; tone: string; detail: string }> = {
  online: { label: "Online", tone: "good", detail: "Connected to the meeting point" },
  relay: {
    label: "Online",
    tone: "good",
    detail: "Connected to the meeting point; friends can also reach you through its relay",
  },
  connecting: {
    label: "Connecting…",
    tone: "wait",
    detail: "Trying to reach the meeting point",
  },
  none: {
    label: "LAN only",
    tone: "wait",
    detail: "No meeting point: only friends on your network or at saved addresses",
  },
  offline: {
    label: "Offline",
    tone: "bad",
    detail: "Lost the meeting point. Friends already connected stay; new ones may not find you",
  },
};

/**
 * A dot and a word for how we reach the server, plus its name when it has one (`--name` on the
 * server, e.g. "Global SP #1"); only the dot when `compact`.
 */
function ServerBadge({
  status,
  name,
  compact,
}: {
  status: ServerStatus;
  name: string | null;
  compact?: boolean;
}) {
  const { label, tone } = SERVER[status];
  const detail = name
    ? SERVER[status].detail.split("the meeting point").join(name)
    : SERVER[status].detail;
  return (
    <p
      className={`server ${tone}`}
      title={compact ? `${label}: ${detail}` : detail}
      role="status"
      aria-label={compact ? label : undefined}
    >
      <span className="dot" />
      {!compact && label}
      {!compact && name && <span className="server-name">{name}</span>}
    </p>
  );
}

const SIDEBAR_KEY = "nodusvox.sidebarCollapsed";

/** Whether the sidebar is folded to a column of icons. Remembered, and toggled with Ctrl+B. */
function useCollapsed() {
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem(SIDEBAR_KEY) === "1");
  useEffect(() => {
    localStorage.setItem(SIDEBAR_KEY, collapsed ? "1" : "0");
  }, [collapsed]);
  useEffect(() => {
    const keys = (event: KeyboardEvent) => {
      if (event.ctrlKey && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "b") {
        event.preventDefault();
        setCollapsed((value) => !value);
      }
    };
    window.addEventListener("keydown", keys);
    return () => window.removeEventListener("keydown", keys);
  }, []);
  return [collapsed, setCollapsed] as const;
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

/** Set once the beta share's explanation was accepted: later it starts straight away. */
const BETA_SEEN_KEY = "nodusvox.betaShareSeen";

export function Chat(props: Props) {
  const { state, share, voice, voiceControls, onSelect, onSay, onAdd, onLeave } = props;
  const [text, setText] = useState("");
  const [adding, setAdding] = useState(false);
  const [leaving, setLeaving] = useState("");
  /** The channel whose beta share is waiting for "Share (beta)" in the explanation. */
  const [betaFor, setBetaFor] = useState("");
  /** The list under the arrow next to "Share screen": the usual way or the beta. */
  const [shareMenu, setShareMenu] = useState<MenuPlace>();
  const closeShareMenu = useCallback(() => setShareMenu(undefined), []);
  const [menu, setMenu] = useState<{ room: string; place: MenuPlace }>();
  const [settings, setSettings] = useState(false);
  const [collapsed, setCollapsed] = useCollapsed();
  const closeMenu = useCallback(() => setMenu(undefined), []);
  const toast = useToast();
  const form = useRoomChoice("join");
  const speaking = useSpeaking(voiceControls);
  const bottom = useRef<HTMLDivElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  /** A file is being dragged over the chat. */
  const [dropping, setDropping] = useState(false);
  const room = state.rooms.find((r) => r.name === state.current);
  const offers = share.screens.filter((screen) => screen.status !== "watching");
  const watching = share.screens.filter((screen) => screen.status === "watching");
  const alone = !room || Object.keys(room.online).length === 0;

  useEffect(() => {
    bottom.current?.scrollIntoView();
  }, [room?.name, room?.lines.length]);

  /** Whether the chat was at its newest line before something above it (a LIVE card, a screen)
      took room: it then stays there instead of hiding the newest lines. */
  const pinned = useRef(true);
  const watchLines = useCallback((lines: HTMLDivElement | null) => {
    if (!lines) return;
    const observer = new ResizeObserver(() => {
      if (pinned.current) lines.scrollTop = lines.scrollHeight;
    });
    observer.observe(lines);
    return () => observer.disconnect();
  }, []);

  function send(event: FormEvent) {
    event.preventDefault();
    if (room && text.trim()) {
      onSay(room.name, text.trim());
      setText("");
    }
  }

  function sendImage(file: File | undefined) {
    if (room && file) props.onSendImage(room.name, file);
  }

  function drop(event: DragEvent) {
    event.preventDefault();
    setDropping(false);
    sendImage(firstImage(event.dataTransfer));
  }

  async function add(event: FormEvent) {
    event.preventDefault();
    if (await onAdd(form.choice)) {
      form.remember();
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
      net: props.net && toPeerNet(props.net),
    };
    const friends = Object.entries(r.online).map(([id, name]) => {
      const member = voice.members[id]?.room === r.name ? voice.members[id] : undefined;
      return {
        id,
        name,
        live: share.screens.some((screen) => screen.room === r.name && screen.id === id),
        speaking: !!member && speaking.includes(id),
        link: state.links[id],
        net: state.nets[id],
        voice: member,
      };
    });
    return [me, ...friends];
  }

  return (
    <div className={collapsed ? "chat collapsed" : "chat"}>
      {collapsed ? (
        <aside className="rail" aria-label="Sidebar">
          <button
            className="quiet icon-button"
            aria-label="Expand sidebar"
            aria-expanded={false}
            title="Expand sidebar (Ctrl+B)"
            onClick={() => setCollapsed(false)}
          >
            <SidebarToggle open={false} />
          </button>
          <ServerBadge status={state.server} name={state.serverName} compact />
          <nav className="channels" aria-label="Channels">
            {state.rooms.map((r) => {
              const live = share.screens.some((screen) => screen.room === r.name);
              return (
                <button
                  key={r.name}
                  className={r.name === state.current ? "rail-channel active" : "rail-channel"}
                  aria-label={live ? `${r.name}, someone is sharing their screen` : r.name}
                  aria-current={r.name === state.current ? "page" : undefined}
                  title={r.name}
                  onClick={() => onSelect(r.name)}
                  onContextMenu={(event) => {
                    event.preventDefault();
                    setMenu({ room: r.name, place: { x: event.clientX, y: event.clientY } });
                  }}
                >
                  {[...r.name][0]?.toUpperCase()}
                  {live && <span className="live-dot" />}
                </button>
              );
            })}
            <button
              className="rail-channel add"
              aria-label="Add channel"
              title="Add channel"
              onClick={() => {
                setCollapsed(false);
                setAdding(true);
              }}
            >
              <Plus />
            </button>
          </nav>
          <div className="bottom">
            {voice.room && (
              <button
                className="quiet icon-button danger"
                aria-label={`Leave voice in ${voice.room}`}
                title={`Voice connected in #${voice.room}. Click to leave`}
                onClick={() => voiceControls.leave()}
              >
                <PhoneOff />
              </button>
            )}
            <UserBar
              nick={props.nick}
              voice={voice}
              controls={voiceControls}
              onSettings={() => setSettings(true)}
              compact
            />
          </div>
        </aside>
      ) : (
        <aside>
          <div className="brand-row">
            <h1 className="brand">
              <img src={logo} alt="" />
              NodusV
            </h1>
            <button
              className="quiet icon-button"
              aria-label="Collapse sidebar"
              aria-expanded={true}
              title="Collapse sidebar (Ctrl+B)"
              onClick={() => setCollapsed(true)}
            >
              <SidebarToggle open />
            </button>
          </div>
          <ServerBadge status={state.server} name={state.serverName} />
          <nav className="channels" aria-labelledby="channels-title">
            <div className="channels-head">
              <h2 id="channels-title">Channels</h2>
              <button
                className="quiet icon-button"
                aria-label="Add channel"
                aria-expanded={adding}
                title="Add channel"
                onClick={() => setAdding(!adding)}
              >
                <Plus />
              </button>
            </div>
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
            {adding && (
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
      )}

      <main
        className={dropping ? "dropping" : undefined}
        onDragOver={(event) => {
          if (!room || !event.dataTransfer.types.includes("Files")) return;
          event.preventDefault();
          setDropping(true);
        }}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node)) setDropping(false);
        }}
        onDrop={drop}
      >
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
                  {share.beta && <span className="beta">Beta</span>}
                </button>
              ) : (
                <span className="split">
                  <button
                    className="secondary"
                    aria-disabled={alone}
                    title={alone ? "Nobody else is online in this channel" : "Share screen"}
                    onClick={() => !alone && props.onShare(room.name, Object.keys(room.online))}
                  >
                    <Screen />
                    <span className="label">Share screen</span>
                  </button>
                  {canSendBeta() && (
                    <button
                      className="secondary arrow"
                      aria-disabled={alone}
                      aria-label="More ways to share"
                      title={alone ? "Nobody else is online in this channel" : "More ways to share"}
                      aria-haspopup="menu"
                      onClick={(event) => {
                        if (alone) return;
                        const box = event.currentTarget.getBoundingClientRect();
                        setShareMenu({ x: box.right, y: box.bottom + 4, alignRight: true });
                      }}
                    >
                      <ChevronDown />
                    </button>
                  )}
                </span>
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
            {offers.map((screen) => {
              const preview = state.previews[screen.id];
              return (
                <section
                  key={screen.id}
                  className="live-card"
                  aria-label={`${screen.name}'s screen`}
                >
                  {/* Sent every 20 s by the sharer (`preview.ts`); empty until the first arrives. */}
                  {preview && <img src={preview} alt="" />}
                  <div className="live-info">
                    <p>
                      <em>LIVE</em>
                      {screen.beta && <span className="beta">Beta</span>}
                    </p>
                    <b title={screen.name}>
                      {short(screen.name)}'s screen
                      {screen.room !== room.name && <small> in #{screen.room}</small>}
                    </b>
                    {screen.status === "offered" ? (
                      <button className="primary" onClick={() => props.onWatch(screen.id)}>
                        <Play />
                        Watch
                      </button>
                    ) : (
                      <button onClick={() => props.onStopWatching(screen.id)}>
                        Connecting… cancel
                      </button>
                    )}
                  </div>
                </section>
              );
            })}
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
            <div
              className="lines"
              ref={watchLines}
              onScroll={(event) => {
                const lines = event.currentTarget;
                pinned.current = lines.scrollHeight - lines.scrollTop - lines.clientHeight < 40;
              }}
            >
              <Lines lines={room.lines} nick={props.nick} />
              <div ref={bottom} />
            </div>
            <form className="composer" onSubmit={send}>
              <button
                type="button"
                className="quiet icon-button"
                aria-label="Send an image"
                title="Send an image (you can also paste or drop one)"
                onClick={() => picker.current?.click()}
              >
                <Picture />
              </button>
              <input
                ref={picker}
                type="file"
                accept={ACCEPTED_TYPES}
                hidden
                onChange={(e) => {
                  sendImage(e.target.files?.[0]);
                  e.target.value = "";
                }}
              />
              <input
                value={text}
                onChange={(e) => setText(e.target.value)}
                onPaste={(e) => {
                  const file = firstImage(e.clipboardData);
                  if (!file) return;
                  e.preventDefault();
                  sendImage(file);
                }}
                placeholder={`Message ${room.name}`}
                maxLength={2000}
                autoFocus
              />
              <button className="primary icon-button" aria-label="Send" title="Send">
                <Send />
              </button>
            </form>
          </>
        ) : (
          <p className="hint">Add a channel to start talking.</p>
        )}
      </main>
      {menu && <Menu items={menuItems(menu.room)} place={menu.place} onClose={closeMenu} />}
      {shareMenu && room && (
        <Menu
          place={shareMenu}
          onClose={closeShareMenu}
          items={[
            {
              label: "Share screen",
              onSelect: () => props.onShare(room.name, Object.keys(room.online)),
            },
            {
              label: "Share screen (beta)",
              onSelect: () => {
                if (localStorage.getItem(BETA_SEEN_KEY)) {
                  props.onShare(room.name, Object.keys(room.online), true);
                } else setBetaFor(room.name);
              },
            },
          ]}
        />
      )}
      {settings && (
        <Settings
          nick={props.nick}
          voice={voice}
          controls={voiceControls}
          log={state.log}
          net={props.net}
          checkingNet={props.checkingNet}
          onCheckNet={props.onCheckNet}
          onClose={() => setSettings(false)}
        />
      )}
      {betaFor && (
        <Confirm
          title="Share screen (beta)"
          confirm="Share (beta)"
          safe
          onCancel={() => setBetaFor("")}
          onConfirm={() => {
            localStorage.setItem(BETA_SEEN_KEY, "1");
            const r = state.rooms.find((other) => other.name === betaFor);
            if (r) props.onShare(r.name, Object.keys(r.online), true);
            setBetaFor("");
          }}
        >
          A new way of sharing that is still being tested. Your screen is encoded once and the same
          video goes to every friend, so more friends watching costs your computer less. A friend
          with a slow connection gets fewer frames per second instead of a blurrier picture. Friends
          on an older NodusV see you the usual way. If something looks wrong, stop and use Share
          screen as usual.
        </Confirm>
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
