// What voice and screen sharing have in common.

/** STUN only tells each side its public address, so that the two can reach each other. */
export const ICE: RTCConfiguration = { iceServers: [{ urls: "stun:stun.cloudflare.com:3478" }] };

/** Sends app data to one member of a room, encrypted with the room key. */
export type SendSignal = (room: string, to: string, data: string) => Promise<unknown>;

/** Waits for the addresses to be collected, so that they all travel in one message. */
export function candidates(pc: RTCPeerConnection) {
  return new Promise<void>((resolve) => {
    const check = () => pc.iceGatheringState === "complete" && resolve();
    pc.addEventListener("icegatheringstatechange", check);
    // Without internet the public address never arrives: send what we have.
    setTimeout(resolve, 3000);
    check();
  });
}

/** Shows an error to the user. `cause` is the original exception, to recognise known ones. */
export type ReportError = (text: string, cause?: unknown) => void;
