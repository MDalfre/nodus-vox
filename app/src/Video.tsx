import { useEffect, useRef } from "react";
import { Screen } from "./share";

type Props = { screen: Screen; onStop: () => void };

/** A friend's screen. Double click for full screen. */
export function Video({ screen, onStop }: Props) {
  const video = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    if (video.current) video.current.srcObject = screen.media ?? null;
  }, [screen.media]);

  return (
    <figure>
      <video
        ref={video}
        autoPlay
        playsInline
        controls
        onDoubleClick={() => void video.current?.requestFullscreen()}
      />
      <figcaption>
        <span>
          {screen.name}'s screen
          {screen.beta && (
            <span className="beta" title="Beta screen sharing, still being tested. No sound yet.">
              Beta · no sound
            </span>
          )}
        </span>
        <button className="small" onClick={onStop}>
          Stop watching
        </button>
      </figcaption>
    </figure>
  );
}
