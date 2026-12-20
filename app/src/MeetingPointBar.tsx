import { useState } from "react";
import { BUILT_IN, loadCustom } from "./meetingPoints";

type Props = {
  /** The meeting point that does not answer. */
  ip: string;
  /** The channels that use it. */
  rooms: string[];
  /** Moves those channels to another meeting point; resolves to whether it worked. */
  onMove: (ip: string) => Promise<boolean>;
  onDismiss: () => void;
};

/**
 * Shown when a channel's meeting point does not answer, usually because an invite carries an old
 * IP. Offers to move the channels to one that works; their invite codes change with it.
 */
export function MeetingPointBar({ ip, rooms, onMove, onDismiss }: Props) {
  const options = [...BUILT_IN, ...loadCustom()].filter((point) => point.ip !== ip);
  const [choice, setChoice] = useState(options[0]?.ip ?? "");
  const [moving, setMoving] = useState(false);
  const channels = rooms.map((room) => `#${room}`).join(", ");

  async function move() {
    setMoving(true);
    await onMove(choice);
    setMoving(false);
  }

  return (
    <div className="update-bar meeting-bar" role="alert">
      <p>
        Cannot reach the meeting point <b>{ip}</b> of {channels}. It may have moved.
      </p>
      {options.length > 0 && (
        <>
          <select
            aria-label="Meeting point to use"
            value={choice}
            onChange={(e) => setChoice(e.target.value)}
          >
            {options.map((point) => (
              <option key={point.ip} value={point.ip}>
                {point.name}
              </option>
            ))}
          </select>
          <button className="primary" onClick={() => void move()} disabled={moving}>
            {moving ? "Moving…" : "Use it"}
          </button>
        </>
      )}
      <button className="quiet" onClick={onDismiss}>
        Later
      </button>
    </div>
  );
}
