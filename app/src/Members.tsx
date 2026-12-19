import { useState } from "react";
import { personColor } from "./colors";
import { Direct, Mic, MicOff, NoConnection, Relayed, Unlinked } from "./icons";
import { LinkKind } from "./state";
import { VoiceMember } from "./voice";

/** "Bob (a1b2c3)" → "Bob". The full form stays in the tooltip. */
export const short = (name: string) => name.replace(/ \([^()]*\)$/, "");

export type Person = {
  id: string;
  name: string;
  me?: boolean;
  live: boolean;
  speaking: boolean;
  /** How we reach them; unknown for ourselves. */
  link?: LinkKind;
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
          <Relayed title="Through the server's relay: text only, no voice or video" />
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

/** The people under a room. Clicking a friend who is in voice shows their volume. */
export function Members({ people, onVolume }: Props) {
  const [adjusting, setAdjusting] = useState("");

  return (
    <ul className="members">
      {people.map(({ id, name, me, live, speaking, link, voice }) => {
        const adjustable = !me && voice;
        return (
          <li key={id}>
            <div
              className={adjustable ? "member adjustable" : "member"}
              title={adjustable ? `${name}: click to change the volume` : name}
              onClick={() => adjustable && setAdjusting(adjusting === id ? "" : id)}
            >
              <span
                className={speaking ? "avatar speaking" : "avatar"}
                style={me ? undefined : { background: personColor(id), color: "var(--bg)" }}
              >
                {[...short(name)][0]?.toUpperCase()}
              </span>
              <span className="name" title={name}>
                {short(name)}
              </span>
              {me && <small>(you)</small>}
              {!me && <Link kind={link} />}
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
            </div>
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
                <button className="small" title="Back to 100%" onClick={() => onVolume(id, 1)}>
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
