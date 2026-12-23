import { useState } from "react";
import { personColor } from "./colors";
import { Direct, Mic, MicOff, NoConnection, Relayed, Speaker, Unlinked } from "./icons";
import { LinkKind } from "./state";
import { PeerNet, quality, verdict } from "./netinfo";
import { VoiceMember } from "./voice";

/** "Bob (a1b2c3)" → "Bob". The full form stays in the tooltip. */
export const short = (name: string) => name.replace(/ \([^()]*\)$/, "");

type AvatarProps = { id: string; name: string; me?: boolean; speaking?: boolean; big?: boolean };

/** A circle with someone's first letter, in their colour; ours in the accent colour. */
export function Avatar({ id, name, me, speaking, big }: AvatarProps) {
  const classes = ["avatar", me && "mine", speaking && "speaking", big && "big"].filter(Boolean);
  return (
    <span
      className={classes.join(" ")}
      style={me ? undefined : { background: personColor(id), color: "var(--bg)" }}
      aria-hidden
    >
      {[...short(name)][0]?.toUpperCase()}
    </span>
  );
}

export type Person = {
  id: string;
  name: string;
  me?: boolean;
  live: boolean;
  speaking: boolean;
  /** How we reach them; unknown for ourselves. */
  link?: LinkKind;
  /** What their connection allows; unknown until they tell us (older versions never do). */
  net?: PeerNet;
  /** Set while they are in the voice channel of this room. */
  voice?: Pick<VoiceMember, "muted" | "failed" | "volume">;
};

type Props = { people: Person[]; onVolume: (id: string, volume: number) => void };

/** One small icon for how we reach a friend. */
export function Link({ kind }: { kind?: LinkKind }) {
  switch (kind) {
    case "direct":
      return (
        <span className="link">
          <Direct title="Direct connection" />
        </span>
      );
    case "relayed":
      return (
        <span className="link relayed">
          <Relayed title="Through the meeting point's relay: text only, no voice or video" />
        </span>
      );
    case "none":
      return (
        <span className="link none">
          <Unlinked title="No connection right now" />
        </span>
      );
    default:
      return null;
  }
}

const ROUTER = { easy: "friendly", hard: "hard (new port per friend)", unknown: "unknown" };

/** "v6" or "v4", coloured by how likely direct voice and video are. Details in the tooltip. */
export function NetTag({ net, mine }: { net?: PeerNet; mine?: boolean }) {
  if (!net) return null;
  const details = [
    `IPv4: ${net.v4 ? "yes" : "no"}`,
    `IPv6: ${net.v6 ? "yes" : "no"}`,
    `Router: ${ROUTER[net.nat]}`,
  ].join(" · ");
  return (
    <span className={`net ${quality(net)}`} title={`${details}\n${verdict(net, !!mine)}`}>
      {net.v6 ? "v6" : "v4"}
    </span>
  );
}

/**
 * The people under a room. A friend in voice is a button: clicking it, right clicking it or the
 * speaker that shows on hover opens their volume.
 */
export function Members({ people, onVolume }: Props) {
  const [adjusting, setAdjusting] = useState("");
  const toggle = (id: string) => setAdjusting(adjusting === id ? "" : id);

  return (
    <ul className="members">
      {people.map(({ id, name, me, live, speaking, link, net, voice }) => {
        const adjustable = !me && voice;
        const row = (
          <>
            <Avatar id={id} name={name} me={me} speaking={speaking} />
            <span className="name">{short(name)}</span>
            {me && <small>(you)</small>}
            {!me && <Link kind={link} />}
            <NetTag net={net} mine={me} />
            {voice &&
              (voice.failed ? (
                <NoConnection title="No direct connection" />
              ) : voice.muted ? (
                <MicOff title="Muted" />
              ) : (
                <Mic title="In voice" />
              ))}
            {voice && voice.volume !== 1 && <small>{Math.round(voice.volume * 100)}%</small>}
            {live && <em>LIVE</em>}
          </>
        );
        return (
          <li key={id} className={adjustable ? "adjustable" : undefined}>
            {adjustable ? (
              <div className="member-row">
                <button
                  className="member"
                  aria-expanded={adjusting === id}
                  title={`${name}: click or right click to change the volume`}
                  onClick={() => toggle(id)}
                  onContextMenu={(event) => {
                    event.preventDefault();
                    toggle(id);
                  }}
                >
                  {row}
                </button>
                <button
                  className="quiet icon-button speaker"
                  aria-label={`Volume of ${short(name)}`}
                  title="Volume"
                  onClick={() => toggle(id)}
                >
                  <Speaker />
                </button>
              </div>
            ) : (
              <div className="member" title={name}>
                {row}
              </div>
            )}
            {adjustable && adjusting === id && (
              <div className="volume">
                <input
                  type="range"
                  aria-label={`Volume of ${name}`}
                  min={0}
                  max={200}
                  step={5}
                  value={Math.round(voice.volume * 100)}
                  onChange={(e) => onVolume(id, Number(e.target.value) / 100)}
                />
                <button
                  className="quiet icon-button"
                  aria-label="Back to 100%"
                  title="Back to 100%"
                  onClick={() => onVolume(id, 1)}
                >
                  ↺
                </button>
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}
