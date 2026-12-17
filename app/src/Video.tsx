import { useEffect, useRef } from "react";
import { Watching } from "./share";

/** A friend's screen. Double click for full screen. */
export function Video({ screen }: { screen: Watching }) {
  const video = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    if (video.current) video.current.srcObject = screen.media;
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
      <figcaption>{screen.name}'s screen</figcaption>
    </figure>
  );
}
