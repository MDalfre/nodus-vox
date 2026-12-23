import { useEffect, useRef } from "react";
import { PhoneOff } from "./icons";
import { Voice, VoiceState } from "./voice";

type Props = { state: VoiceState; controls: Voice };

/** The bar shows -60 dB to 0 dB, the way ears hear loudness: normal speech fills the middle. */
const FLOOR_DB = -60;
/** How fast the bar follows a louder sound, and how slowly it falls back, like a mixer's meter. */
const RISE_MS = 25;
const FALL_MS = 250;

/** Where on the bar (0 to 1) an RMS level sits. */
export function barPosition(rms: number) {
  if (rms <= 0) return 0;
  const db = 20 * Math.log10(rms);
  return Math.min(1, Math.max(0, 1 - db / FLOOR_DB));
}

/** Eases `shown` towards `target` over `elapsed` ms: fast going up, slow coming down. */
export function easeLevel(shown: number, target: number, elapsed: number) {
  const time = target > shown ? RISE_MS : FALL_MS;
  return shown + (target - shown) * (1 - Math.exp(-elapsed / time));
}

/**
 * Moves while our microphone picks something up. Redrawn on every frame of the screen by changing
 * the bar's transform directly, so React does not render 60 times a second.
 */
function Level({ controls }: { controls: Voice }) {
  const fill = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let shown = 0;
    let last = performance.now();
    let frame = requestAnimationFrame(function draw(now) {
      shown = easeLevel(shown, barPosition(controls.level()), now - last);
      last = now;
      if (fill.current) fill.current.style.transform = `scaleX(${shown.toFixed(3)})`;
      frame = requestAnimationFrame(draw);
    });
    return () => cancelAnimationFrame(frame);
  }, [controls]);
  return (
    <div className="level" role="img" aria-label="Your microphone" title="Your microphone">
      <div ref={fill} />
    </div>
  );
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
