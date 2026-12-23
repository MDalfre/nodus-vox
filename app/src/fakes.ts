// Stand-ins for the browser's media, for the tests: Node has none.

import { vi } from "vitest";

/** A promise resolved by hand, to act while something is still pending. */
export function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

/** Lets everything that is ready to run do so. */
export const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

export function fakeStream() {
  const track = { kind: "video", stop: vi.fn(), onended: null };
  return {
    track,
    media: { getTracks: () => [track], getVideoTracks: () => [track] } as unknown as MediaStream,
  };
}

export class FakeConnection extends EventTarget {
  static all: FakeConnection[] = [];
  iceGatheringState = "complete";
  connectionState = "new";
  signalingState = "stable";
  localDescription = { sdp: "ours" };
  sender = {
    replaceTrack: vi.fn(async (_track: unknown) => {}),
    getParameters: () => ({ encodings: [] }),
    setParameters: async () => {},
  };

  constructor() {
    super();
    FakeConnection.all.push(this);
  }

  /** What `getStats` says we receive from the friend. */
  audioLevel = 0;

  addTrack() {}
  getSenders = () => [this.sender];
  getStats = async () =>
    new Map([["in", { type: "inbound-rtp", kind: "audio", audioLevel: this.audioLevel }]]);
  createOffer = async () => ({});
  createAnswer = async () => ({});
  setLocalDescription = async () => {};
  setRemoteDescription = async () => {};
  close = vi.fn(() => {
    this.connectionState = this.signalingState = "closed";
  });
}
