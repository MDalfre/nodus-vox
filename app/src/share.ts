// Screen sharing over WebRTC (built into WebView2). The room only carries the handshake: the video
// goes straight from the sharer to each viewer, never through the NodusVox server.
//
// A share is either the usual one (WebRTC encodes the screen once per viewer) or the beta one
// (`encodeOnce.ts`: encoded once, the same frames sent to everyone over a data channel; the screen's
// sound still goes as a usual WebRTC audio track, which costs little per viewer). A viewer
// gets the beta way only if they ask for it in `watch`; older apps, and windows that cannot decode
// it, get the usual video from the same capture.

import { canSendBeta, canWatchBeta, CHANNEL, FrameDecoder, FrameEncoder, ViewerFeed } from "./encodeOnce";
import {
  addCandidate,
  addWaitingCandidates,
  candidates,
  describeFailure,
  ICE,
  Log,
  parseSignal,
  ReportError,
  SendSignal,
  trickleLate,
  watchAttempts,
} from "./rtc";

/**
 * The sharer announces it is `live`; a viewer asks to `watch`; then they exchange `offer` and
 * `answer`. Nothing is uploaded until someone watches. `share` tells an old session from the current.
 */
type Signal =
  /** `beta`: shared the beta way (on `live`), or able to watch it so (on `watch`). */
  | { kind: "live" | "watch"; share: string; beta?: boolean }
  | { kind: "leave" | "stop"; share: string }
  | { kind: "offer" | "answer"; share: string; sdp: string }
  /** An address found after the offer or answer went out. */
  | { kind: "candidate"; share: string; candidate: RTCIceCandidateInit };

/** `undefined` for signals that are not about screens, or that this version does not understand. */
function readSignal(data: string): Signal | undefined {
  const signal = parseSignal(data);
  if (typeof signal?.share !== "string") return undefined;
  switch (signal.kind) {
    case "live":
    case "watch":
    case "leave":
    case "stop":
      return signal as Signal;
    case "offer":
    case "answer":
      return typeof signal.sdp === "string" ? (signal as Signal) : undefined;
    case "candidate":
      return signal.candidate && typeof signal.candidate === "object"
        ? (signal as Signal)
        : undefined;
  }
}

/** A screen someone is sharing with us. */
export type Screen = {
  id: string;
  room: string;
  name: string;
  status: "offered" | "connecting" | "watching";
  media?: MediaStream;
  /** Shared, and watched, the beta way. */
  beta: boolean;
};

export type ShareState = {
  /** Room we are sharing our screen with, if any. */
  sharing?: string;
  /** Our share is the beta one. */
  beta?: boolean;
  viewers: number;
  screens: Screen[];
};

export const idle: ShareState = { viewers: 0, screens: [] };

const MAX_BITRATE = 4_000_000;

type Outgoing = {
  room: string;
  share: string;
  media: MediaStream;
  /** Everyone who was told about it. */
  audience: Set<string>;
  /** One connection per friend watching. */
  viewers: Map<string, RTCPeerConnection>;
  /** Only for a beta share: the one encoder, started with the first beta viewer. */
  beta?: { encoder?: FrameEncoder; feeds: Map<string, ViewerFeed> };
};
type Incoming = {
  room: string;
  share: string;
  name: string;
  /** We asked to watch. */
  wanted: boolean;
  /** Shared the beta way, and this window can watch it so. */
  beta: boolean;
  pc?: RTCPeerConnection;
  media?: MediaStream;
  decoder?: FrameDecoder;
  /** Beta only: the decoded screen and its sound, joined into `media` once the screen shows. */
  video?: MediaStreamTrack;
  audio?: MediaStreamTrack;
};

/** A WebRTC connection that is up or coming up. */
function isLive(pc?: RTCPeerConnection) {
  return pc?.connectionState === "connected" || pc?.connectionState === "connecting";
}

export class ScreenShare {
  private outgoing?: Outgoing;
  /** The share waiting for the system picker. Cleared to cancel it. */
  private picking?: { room: string };
  private incoming = new Map<string, Incoming>();

  constructor(
    private send: SendSignal,
    private changed: (state: ShareState) => void,
    private report: ReportError,
    private log: Log,
  ) {}

  /** The screen we are capturing, while we share. */
  capture(): MediaStreamTrack | undefined {
    return this.outgoing?.media.getVideoTracks()[0];
  }

  /** Opens the system picker and tells everyone in `friends` that we are live. */
  async start(room: string, friends: string[], beta = false) {
    // One picker at a time: a second click must not start a second capture.
    if (this.picking) return;
    this.stop();
    const picking = { room };
    this.picking = picking;
    let media: MediaStream;
    try {
      media = await navigator.mediaDevices.getDisplayMedia({
        video: { width: { max: 1280 }, height: { max: 720 }, frameRate: { max: 30 } },
        // Leaves this app's own sound out, so that friends do not hear themselves back.
        audio: { restrictOwnAudio: true } as MediaTrackConstraints,
      });
    } catch (e) {
      const cancelled = this.picking !== picking;
      if (!cancelled) this.picking = undefined;
      // Closing the picker is not an error worth showing.
      if (!cancelled && (e as Error).name !== "NotAllowedError")
        this.fail(`Could not capture the screen: ${e}`, e);
      return;
    }
    // Left the channel while the picker was open.
    if (this.picking !== picking) return media.getTracks().forEach((track) => track.stop());
    this.picking = undefined;
    const share = crypto.randomUUID();
    this.outgoing = { room, share, media, audience: new Set(), viewers: new Map() };
    if (beta && canSendBeta()) this.outgoing.beta = { feeds: new Map() };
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
    out.beta?.feeds.forEach((feed) => feed.close());
    out.beta?.encoder?.stop();
    out.audience.forEach((id) => this.signal(out.room, id, { kind: "stop", share: out.share }));
    this.publish();
  }

  watch(id: string) {
    const incoming = this.incoming.get(id);
    if (!incoming) return;
    incoming.wanted = true;
    this.signal(incoming.room, id, { kind: "watch", share: incoming.share, beta: incoming.beta });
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

  /**
   * The text link to a friend closed. That alone says nothing about the video, which runs on its
   * own direct connection: a relayed text link is cut every so often. A live video connection is
   * kept; a real departure ends it through a `leave`/`stop` signal or the connection failing.
   */
  friendLeft(room: string, id: string) {
    if (this.outgoing?.room === room) {
      this.outgoing.audience.delete(id);
      if (!isLive(this.outgoing.viewers.get(id))) this.dropViewer(id);
    }
    const incoming = this.incoming.get(id);
    if (incoming?.room === room && !isLive(incoming.pc)) this.forget(id);
  }

  roomLeft(room: string) {
    if (this.picking?.room === room) this.picking = undefined;
    if (this.outgoing?.room === room) this.stop();
    for (const [id, incoming] of this.incoming) {
      if (incoming.room === room) this.forget(id);
    }
  }

  async receive(room: string, from: string, name: string, data: string) {
    const signal = readSignal(data);
    if (!signal) return;
    try {
      const incoming = this.incoming.get(from);
      const current = incoming?.share === signal.share ? incoming : undefined;
      const mine = this.outgoing?.share === signal.share ? this.outgoing : undefined;
      switch (signal.kind) {
        case "live":
          if (current) return;
          this.forget(from);
          this.incoming.set(from, {
            room,
            share: signal.share,
            name,
            wanted: false,
            beta: signal.beta === true && canWatchBeta(),
          });
          return this.publish();
        case "stop":
          if (current) this.forget(from);
          return;
        case "watch":
          if (!mine) return;
          this.dropViewer(from);
          return await this.offer(from, signal.beta === true);
        case "leave":
          if (mine) this.dropViewer(from);
          return;
        case "offer":
          if (current?.wanted) await this.answer(from, current, signal.sdp);
          return;
        case "answer":
          if (mine) await this.accept(from, signal.sdp);
          return;
        case "candidate": {
          const pc = mine ? mine.viewers.get(from) : current?.pc;
          if (pc) await addCandidate(pc, signal.candidate);
        }
      }
    } catch (e) {
      this.fail(`Screen sharing with ${name} failed: ${e}`);
    }
  }

  private announce(id: string) {
    const out = this.outgoing;
    if (!out) return;
    out.audience.add(id);
    this.signal(out.room, id, { kind: "live", share: out.share, beta: !!out.beta });
  }

  /** Sharer side: a new connection for one viewer. `beta`: the viewer can watch the beta way. */
  private async offer(id: string, beta: boolean) {
    const out = this.outgoing;
    if (!out) return;
    const pc = new RTCPeerConnection(ICE);
    watchAttempts(pc);
    out.viewers.set(id, pc);
    if (out.beta && beta) {
      this.feed(out, id, pc);
      for (const track of out.media.getAudioTracks())
        pc.addTransceiver(track, { direction: "sendonly", streams: [out.media] });
    } else
      for (const track of out.media.getTracks()) {
        if (track.kind === "video") track.contentHint = "motion";
        const transceiver = pc.addTransceiver(track, { direction: "sendonly", streams: [out.media] });
        if (track.kind === "video") preferH264(transceiver);
      }
    pc.onconnectionstatechange = async () => {
      if (pc.connectionState === "failed") {
        this.log(`Video to ${id.slice(-6)} failed: ${await describeFailure(pc)}`);
        this.dropViewer(id);
        this.fail(
          "Could not open a direct video connection to a friend. Details in Settings > Network log.",
        );
      } else this.publish();
    };
    await pc.setLocalDescription(await pc.createOffer());
    await candidates(pc);
    if (this.outgoing !== out || out.viewers.get(id) !== pc) return;
    this.signal(out.room, id, { kind: "offer", share: out.share, sdp: pc.localDescription!.sdp });
    trickleLate(pc, (candidate) =>
      this.signal(out.room, id, { kind: "candidate", share: out.share, candidate }),
    );
    this.publish();
  }

  /** Sharer side: the viewer accepted. */
  private async accept(from: string, sdp: string) {
    const pc = this.outgoing?.viewers.get(from);
    if (!pc) return;
    await pc.setRemoteDescription({ type: "answer", sdp });
    await addWaitingCandidates(pc);
    for (const sender of pc.getSenders()) {
      if (sender.track?.kind !== "video") continue;
      const parameters = sender.getParameters();
      parameters.encodings.forEach((encoding) => (encoding.maxBitrate = MAX_BITRATE));
      await sender.setParameters(parameters);
    }
  }

  /** Sharer side, beta: a data channel for this viewer, fed by the one encoder. */
  private feed(out: Outgoing, id: string, pc: RTCPeerConnection) {
    const beta = out.beta!;
    const channel = pc.createDataChannel("screen", CHANNEL);
    if (!beta.encoder) {
      const [track] = out.media.getVideoTracks();
      track.contentHint = "motion";
      beta.encoder = new FrameEncoder(
        track,
        (frame) => beta.feeds.forEach((feed) => feed.push(frame)),
        (codec) => beta.feeds.forEach((feed) => feed.configure(codec)),
        this.log,
        (e) => this.fail(`Beta screen sharing stopped: ${e}`, e),
      );
    }
    const encoder = beta.encoder;
    beta.feeds.get(id)?.close();
    beta.feeds.set(id, new ViewerFeed(channel, () => encoder.codec, () => encoder.requestKeyFrame()));
  }

  /** Viewer side. */
  private async answer(from: string, incoming: Incoming, sdp: string) {
    this.disconnect(incoming);
    incoming.wanted = true;
    const pc = new RTCPeerConnection(ICE);
    watchAttempts(pc);
    incoming.pc = pc;
    pc.ontrack = (event) => {
      if (incoming.beta) {
        incoming.audio = event.track;
        return this.join(incoming);
      }
      incoming.media = event.streams[0];
      this.publish();
    };
    pc.ondatachannel = ({ channel }) => {
      if (!incoming.beta || incoming.pc !== pc) return channel.close();
      incoming.decoder?.close();
      incoming.decoder = new FrameDecoder(
        channel,
        (media) => {
          if (incoming.pc !== pc) return;
          incoming.video = media.getVideoTracks()[0];
          this.join(incoming);
        },
        (e) => this.fail(`Beta screen from ${incoming.name} stopped: ${e}`, e),
      );
    };
    pc.onconnectionstatechange = async () => {
      if (pc.connectionState === "failed") {
        this.log(`Video from ${incoming.name} failed: ${await describeFailure(pc)}`);
        this.disconnect(incoming);
        this.fail(
          `Could not open a direct video connection to ${incoming.name}. Details in Settings > Network log.`,
        );
      }
    };
    await pc.setRemoteDescription({ type: "offer", sdp });
    await addWaitingCandidates(pc);
    await pc.setLocalDescription(await pc.createAnswer());
    await candidates(pc);
    if (incoming.pc !== pc) return;
    this.signal(incoming.room, from, {
      kind: "answer",
      share: incoming.share,
      sdp: pc.localDescription!.sdp,
    });
    trickleLate(pc, (candidate) =>
      this.signal(incoming.room, from, { kind: "candidate", share: incoming.share, candidate }),
    );
  }

  /**
   * Beta viewer: shows the screen, with its sound if that arrived. A new stream each time, so that
   * the video element picks up a sound that came after the picture.
   */
  private join(incoming: Incoming) {
    if (!incoming.video) return;
    incoming.media = new MediaStream([incoming.video, ...(incoming.audio ? [incoming.audio] : [])]);
    this.publish();
  }

  private signal(room: string, to: string, signal: Signal) {
    void this.send(room, to, JSON.stringify(signal));
  }

  private dropViewer(id: string) {
    const out = this.outgoing;
    out?.viewers.get(id)?.close();
    const beta = out?.beta;
    if (beta?.feeds.has(id)) {
      beta.feeds.get(id)!.close();
      beta.feeds.delete(id);
      // Nobody left to encode for.
      if (beta.feeds.size === 0) {
        beta.encoder?.stop();
        beta.encoder = undefined;
      }
    }
    if (out?.viewers.delete(id)) this.publish();
  }

  /** Stops receiving, but remembers that the screen is there. */
  private disconnect(incoming: Incoming) {
    incoming.pc?.close();
    incoming.decoder?.close();
    incoming.pc = incoming.media = incoming.decoder = undefined;
    incoming.video = incoming.audio = undefined;
    incoming.wanted = false;
  }

  private forget(id: string) {
    const incoming = this.incoming.get(id);
    if (!incoming) return;
    this.disconnect(incoming);
    this.incoming.delete(id);
    this.publish();
  }

  private fail(error: string, cause?: unknown) {
    this.report(error, cause);
    this.publish();
  }

  private publish() {
    const viewers = [...(this.outgoing?.viewers.values() ?? [])];
    this.changed({
      sharing: this.outgoing?.room,
      beta: !!this.outgoing?.beta,
      viewers: viewers.filter((pc) => pc.connectionState === "connected").length,
      screens: [...this.incoming].map(([id, { room, name, wanted, media, beta }]) => ({
        id,
        room,
        name,
        media,
        beta,
        status: media ? "watching" : wanted ? "connecting" : "offered",
      })),
    });
  }
}

/** H.264 is the codec graphics cards encode in hardware. */
function preferH264(transceiver: RTCRtpTransceiver) {
  const codecs = RTCRtpSender.getCapabilities("video")?.codecs ?? [];
  const rank = (codec: { mimeType: string }) => (codec.mimeType === "video/H264" ? 0 : 1);
  transceiver.setCodecPreferences([...codecs].sort((a, b) => rank(a) - rank(b)));
}
