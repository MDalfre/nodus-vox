// Screen sharing over WebRTC (built into WebView2). The room only carries the handshake: the video
// goes straight from the sharer to each viewer, never through the NodusVox server.

/**
 * The sharer announces it is `live`; a viewer asks to `watch`; then they exchange `offer` and
 * `answer`. Nothing is uploaded until someone watches. `share` tells an old session from the current.
 */
type Signal =
  | { kind: "live" | "watch" | "leave" | "stop"; share: string }
  | { kind: "offer" | "answer"; share: string; sdp: string };

/** A screen someone is sharing with us. */
export type Screen = {
  id: string;
  room: string;
  name: string;
  status: "offered" | "connecting" | "watching";
  media?: MediaStream;
};

export type ShareState = {
  /** Room we are sharing our screen with, if any. */
  sharing?: string;
  viewers: number;
  screens: Screen[];
  error: string;
};

export const idle: ShareState = { viewers: 0, screens: [], error: "" };

/** STUN only tells each side its public address, so that the two can reach each other. */
const ICE: RTCConfiguration = { iceServers: [{ urls: "stun:stun.cloudflare.com:3478" }] };
const MAX_BITRATE = 4_000_000;

type Outgoing = {
  room: string;
  share: string;
  media: MediaStream;
  /** Everyone who was told about it. */
  audience: Set<string>;
  /** One connection per friend watching. */
  viewers: Map<string, RTCPeerConnection>;
};
type Incoming = {
  room: string;
  share: string;
  name: string;
  /** We asked to watch. */
  wanted: boolean;
  pc?: RTCPeerConnection;
  media?: MediaStream;
};

export class ScreenShare {
  private outgoing?: Outgoing;
  private incoming = new Map<string, Incoming>();
  private error = "";

  constructor(
    private send: (room: string, to: string, data: string) => Promise<unknown>,
    private changed: (state: ShareState) => void,
  ) {}

  /** Opens the system picker and tells everyone in `friends` that we are live. */
  async start(room: string, friends: string[]) {
    this.stop();
    let media: MediaStream;
    try {
      media = await navigator.mediaDevices.getDisplayMedia({
        video: { width: { max: 1280 }, height: { max: 720 }, frameRate: { max: 30 } },
        // Leaves this app's own sound out, so that friends do not hear themselves back.
        audio: { restrictOwnAudio: true } as MediaTrackConstraints,
      });
    } catch (e) {
      // Closing the picker is not an error worth showing.
      if ((e as Error).name !== "NotAllowedError") this.fail(`Could not capture the screen: ${e}`);
      return;
    }
    const share = crypto.randomUUID();
    this.outgoing = { room, share, media, audience: new Set(), viewers: new Map() };
    this.error = "";
    // The system's own "stop sharing" button.
    media.getVideoTracks()[0].onended = () => this.stop();
    friends.forEach((id) => this.announce(id));
    this.publish();
  }

  stop() {
    const out = this.outgoing;
    if (!out) return;
    this.outgoing = undefined;
    out.media.getTracks().forEach((track) => track.stop());
    out.viewers.forEach((pc) => pc.close());
    out.audience.forEach((id) => this.signal(out.room, id, { kind: "stop", share: out.share }));
    this.publish();
  }

  watch(id: string) {
    const incoming = this.incoming.get(id);
    if (!incoming) return;
    incoming.wanted = true;
    this.error = "";
    this.signal(incoming.room, id, { kind: "watch", share: incoming.share });
    this.publish();
  }

  stopWatching(id: string) {
    const incoming = this.incoming.get(id);
    if (!incoming) return;
    this.disconnect(incoming);
    this.signal(incoming.room, id, { kind: "leave", share: incoming.share });
    this.publish();
  }

  friendJoined(room: string, id: string) {
    if (this.outgoing?.room === room) this.announce(id);
  }

  friendLeft(room: string, id: string) {
    if (this.outgoing?.room === room) {
      this.outgoing.audience.delete(id);
      this.dropViewer(id);
    }
    if (this.incoming.get(id)?.room === room) this.forget(id);
  }

  roomLeft(room: string) {
    if (this.outgoing?.room === room) this.stop();
    for (const [id, incoming] of this.incoming) {
      if (incoming.room === room) this.forget(id);
    }
  }

  async receive(room: string, from: string, name: string, data: string) {
    try {
      const signal = JSON.parse(data) as Signal;
      const incoming = this.incoming.get(from);
      const current = incoming?.share === signal.share ? incoming : undefined;
      const mine = this.outgoing?.share === signal.share ? this.outgoing : undefined;
      switch (signal.kind) {
        case "live":
          if (current) return;
          this.forget(from);
          this.incoming.set(from, { room, share: signal.share, name, wanted: false });
          return this.publish();
        case "stop":
          if (current) this.forget(from);
          return;
        case "watch":
          if (!mine) return;
          this.dropViewer(from);
          return await this.offer(from);
        case "leave":
          if (mine) this.dropViewer(from);
          return;
        case "offer":
          if (current?.wanted) await this.answer(from, current, signal.sdp);
          return;
        case "answer":
          if (mine) await this.accept(from, signal.sdp);
      }
    } catch (e) {
      this.fail(`Screen sharing with ${name} failed: ${e}`);
    }
  }

  private announce(id: string) {
    const out = this.outgoing;
    if (!out) return;
    out.audience.add(id);
    this.signal(out.room, id, { kind: "live", share: out.share });
  }

  /** Sharer side: a new connection for one viewer. */
  private async offer(id: string) {
    const out = this.outgoing;
    if (!out) return;
    const pc = new RTCPeerConnection(ICE);
    out.viewers.set(id, pc);
    for (const track of out.media.getTracks()) {
      if (track.kind === "video") track.contentHint = "motion";
      const transceiver = pc.addTransceiver(track, { direction: "sendonly", streams: [out.media] });
      if (track.kind === "video") preferH264(transceiver);
    }
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === "failed") {
        this.dropViewer(id);
        this.fail("Could not open a direct video connection to a friend.");
      } else this.publish();
    };
    await pc.setLocalDescription(await pc.createOffer());
    await candidates(pc);
    if (this.outgoing !== out || out.viewers.get(id) !== pc) return;
    this.signal(out.room, id, { kind: "offer", share: out.share, sdp: pc.localDescription!.sdp });
    this.publish();
  }

  /** Sharer side: the viewer accepted. */
  private async accept(from: string, sdp: string) {
    const pc = this.outgoing?.viewers.get(from);
    if (!pc) return;
    await pc.setRemoteDescription({ type: "answer", sdp });
    for (const sender of pc.getSenders()) {
      if (sender.track?.kind !== "video") continue;
      const parameters = sender.getParameters();
      parameters.encodings.forEach((encoding) => (encoding.maxBitrate = MAX_BITRATE));
      await sender.setParameters(parameters);
    }
  }

  /** Viewer side. */
  private async answer(from: string, incoming: Incoming, sdp: string) {
    incoming.pc?.close();
    const pc = new RTCPeerConnection(ICE);
    incoming.pc = pc;
    pc.ontrack = (event) => {
      incoming.media = event.streams[0];
      this.publish();
    };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === "failed") {
        this.disconnect(incoming);
        this.fail(`Could not open a direct video connection to ${incoming.name}.`);
      }
    };
    await pc.setRemoteDescription({ type: "offer", sdp });
    await pc.setLocalDescription(await pc.createAnswer());
    await candidates(pc);
    if (incoming.pc !== pc) return;
    this.signal(incoming.room, from, {
      kind: "answer",
      share: incoming.share,
      sdp: pc.localDescription!.sdp,
    });
  }

  private signal(room: string, to: string, signal: Signal) {
    void this.send(room, to, JSON.stringify(signal));
  }

  private dropViewer(id: string) {
    this.outgoing?.viewers.get(id)?.close();
    if (this.outgoing?.viewers.delete(id)) this.publish();
  }

  /** Stops receiving, but remembers that the screen is there. */
  private disconnect(incoming: Incoming) {
    incoming.pc?.close();
    incoming.pc = incoming.media = undefined;
    incoming.wanted = false;
  }

  private forget(id: string) {
    const incoming = this.incoming.get(id);
    if (!incoming) return;
    this.disconnect(incoming);
    this.incoming.delete(id);
    this.publish();
  }

  private fail(error: string) {
    this.error = error;
    this.publish();
  }

  private publish() {
    const viewers = [...(this.outgoing?.viewers.values() ?? [])];
    this.changed({
      sharing: this.outgoing?.room,
      viewers: viewers.filter((pc) => pc.connectionState === "connected").length,
      screens: [...this.incoming].map(([id, { room, name, wanted, media }]) => ({
        id,
        room,
        name,
        media,
        status: media ? "watching" : wanted ? "connecting" : "offered",
      })),
      error: this.error,
    });
  }
}

/** H.264 is the codec graphics cards encode in hardware. */
function preferH264(transceiver: RTCRtpTransceiver) {
  const codecs = RTCRtpSender.getCapabilities("video")?.codecs ?? [];
  const rank = (codec: { mimeType: string }) => (codec.mimeType === "video/H264" ? 0 : 1);
  transceiver.setCodecPreferences([...codecs].sort((a, b) => rank(a) - rank(b)));
}

/** Waits for the addresses to be collected, so that they all travel in one message. */
function candidates(pc: RTCPeerConnection) {
  return new Promise<void>((resolve) => {
    const check = () => pc.iceGatheringState === "complete" && resolve();
    pc.addEventListener("icegatheringstatechange", check);
    // Without internet the public address never arrives: send what we have.
    setTimeout(resolve, 3000);
    check();
  });
}
