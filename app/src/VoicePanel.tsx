import { useEffect, useState } from "react";
import { PhoneOff } from "./icons";
import { Voice, VoiceState } from "./voice";

type Props = { state: VoiceState; controls: Voice };

/** Moves while our microphone picks something up. */
function Level({ controls }: { controls: Voice }) {
  const [level, setLevel] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setLevel(controls.level()), 100);
    return () => clearInterval(timer);
  }, [controls]);
  return <meter title="Your microphone" min={0} max={1} value={level} />;
}

/** Above the user bar while we are in a voice channel. */
export function VoicePanel({ state, controls }: Props) {
  return (
    <div className="voicebar">
      <div className="voice-status">
        <p>
          <b>Voice connected</b>
          <small>#{state.room}</small>
        </p>
        <button
          className="quiet icon-button danger"
          aria-label="Leave voice"
          title="Leave voice"
          onClick={() => controls.leave()}
        >
          <PhoneOff />
        </button>
      </div>
      <Level controls={controls} />
    </div>
  );
}
