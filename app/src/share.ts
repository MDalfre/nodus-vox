// Screen sharing over WebRTC (built into WebView2). The room only carries the handshake: the video
// goes straight from the sharer to each viewer, never through the NodusVox server.

/** One connection per viewer; `share` tells apart an old handshake from the current one. */
type Signal =
  | { kind: "offer"; share: string; sdp: string }
  | { kind: "answer"; share: string; sdp: string }
  | { kind: "stop"; share: string };

/** A screen someone is showing us. */
export type Watching = { id: string; room: string; name: string; media: MediaStream };

export type ShareState = {
  /** Room we are sharing our screen with, if any. */
  sharing?: string;
  viewers: number;
  watching: Watching[];
  error: string;
};

export const idle: ShareState = { viewers: 0, watching: [], error: "" };

/** STUN only tells each side its public address, so that the two can reach each other. */
const ICE: RTCConfiguration = { iceServers: [{ urls: "stun:stun.cloudflare.com:3478" }] };
const MAX_BITRATE = 4_000_000;

type Outgoing = {
  room: string;
  share: string;
  media: MediaStream;
  viewers: Map<string, RTCPeerConnection>;
};
type Incoming = { room: string; share: string; name: string; pc: RTCPeerConnection; media?: MediaStream };

export class ScreenShare {
  private outgoing?: Outgoing;
  private incoming = new Map<string, Incoming>();
  private error = "";

  constructor(
    private send: (room: string, to: string, data: string) => Promise<unknown>,
    private changed: (state: ShareState) => void,
  ) {}

  /** Opens the system picker and offers the chosen screen to everyone in `friends`. */
  async start(room: string, friends: string[]) {
    this.stop();
    let media: MediaStream;
    try {
      media = await navigator.mediaDevices.getDisplayMedia({
        video: { width: { max: 1280 }, height: { max: 720 }, frameRate: { max: 30 } },
        audio: true,
      });
    } catch (e) {
      // Closing the picker is not an error worth showing.
      if ((e as Error).name !== "NotAllowedError") this.fail(`Could not capture the screen: ${e}`);
      return;
    }
    const share = crypto.randomUUID();
    this.outgoing = { room, share, media, viewers: new Map() };
    this.error = "";
    // The system's own "stop sharing" button.
    media.getVideoTracks()[0].onended = () => this.stop();
    this.publish();
    await Promise.all(friends.map((id) => this.offer(id)));
  }

  stop() {
    const out = this.outgoing;
    if (!out) return;
    this.outgoing = undefined;
    out.media.getTracks().forEach((track) => track.stop());
    for (const [id, pc] of out.viewers) {
      pc.close();
      this.signal(out.room, id, { kind: "stop", share: out.share });
    }
    this.publish();
  }

  friendJoined(room: string, id: string) {
    if (this.outgoing?.room === room) void this.offer(id);
  }

  friendLeft(room: string, id: string) {
    if (this.outgoing?.room === room) this.dropViewer(id);
    if (this.incoming.get(id)?.room === room) this.dropIncoming(id);
  }

  roomLeft(room: string) {
    if (this.outgoing?.room === room) this.stop();
    for (const [id, incoming] of this.incoming) {
      if (incoming.room === room) this.dropIncoming(id);
    }
  }

  async receive(room: string, from: string, name: string, data: string) {
    try {
      const signal = JSON.parse(data) as Signal;
      if (signal.kind === "offer") await this.answer(room, from, name, signal);
      else if (signal.kind === "answer") await this.accept(from, signal);
      else if (this.incoming.get(from)?.share === signal.share) this.dropIncoming(from);
    } catch (e) {
      this.fail(`Screen sharing with ${name} failed: ${e}`);
    }
  }

  /** Sharer side: a new connection for one viewer. */
  private async offer(id: string) {
    const out = this.outgoing;
    if (!out || out.viewers.has(id)) return;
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
  private async accept(from: string, signal: Extract<Signal, { kind: "answer" }>) {
    const pc = this.outgoing?.share === signal.share && this.outgoing.viewers.get(from);
    if (!pc) return;
    await pc.setRemoteDescription({ type: "answer", sdp: signal.sdp });
    for (const sender of pc.getSenders()) {
      if (sender.track?.kind !== "video") continue;
      const parameters = sender.getParameters();
      parameters.encodings.forEach((encoding) => (encoding.maxBitrate = MAX_BITRATE));
      await sender.setParameters(parameters);
    }
  }

  /** Viewer side. */
  private async answer(
    room: string,
    from: string,
    name: string,
    signal: Extract<Signal, { kind: "offer" }>,
  ) {
    this.dropIncoming(from);
    const pc = new RTCPeerConnection(ICE);
    const incoming: Incoming = { room, share: signal.share, name, pc };
    this.incoming.set(from, incoming);
    pc.ontrack = (event) => {
      incoming.media = event.streams[0];
      this.publish();
    };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === "failed") {
        this.dropIncoming(from);
        this.fail(`Could not open a direct video connection to ${name}.`);
      }
    };
    await pc.setRemoteDescription({ type: "offer", sdp: signal.sdp });
    await pc.setLocalDescription(await pc.createAnswer());
    await candidates(pc);
    if (this.incoming.get(from) !== incoming) return;
    this.signal(room, from, { kind: "answer", share: signal.share, sdp: pc.localDescription!.sdp });
  }

  private signal(room: string, to: string, signal: Signal) {
    void this.send(room, to, JSON.stringify(signal));
  }

  private dropViewer(id: string) {
    this.outgoing?.viewers.get(id)?.close();
    if (this.outgoing?.viewers.delete(id)) this.publish();
  }

  private dropIncoming(id: string) {
    this.incoming.get(id)?.pc.close();
    if (this.incoming.delete(id)) this.publish();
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
      watching: [...this.incoming].flatMap(([id, { room, name, media }]) =>
        media ? [{ id, room, name, media }] : [],
      ),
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
