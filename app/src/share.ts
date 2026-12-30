// Screen sharing over WebRTC (built into WebView2). The room only carries the handshake: the video
// goes straight from the sharer to each viewer, never through the NodusVox server.
//
// The screen is encoded once and the same frames go to everyone over a data channel
// (`encodeOnce.ts`); its sound goes as a usual WebRTC audio track, which costs little per viewer.
//
// The fallback is a usual WebRTC video, encoded once per viewer from the same capture. It is used
// for a viewer who does not ask for the first way in `watch` (an older app, a window that cannot
// decode it, or one that got no picture), for everyone if our encoder fails, and when the sharer
// picks it by hand. In the signals the first way is called `beta`, its name when it was a test.

import { canDecodeOnce, canEncodeOnce, CHANNEL, FrameDecoder, FrameEncoder, ViewerFeed } from "./encodeOnce";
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
import { RECONNECT_MS } from "./sounds";

/**
 * The sharer announces it is `live`; a viewer asks to `watch`; then they exchange `offer` and
 * `answer`. Nothing is uploaded until someone watches. `share` tells an old session from the current.
 */
type Signal =
  /**
   * `beta`: encoded once (on `live`), or able to watch it so (on `watch`). `replaces`: the same
   * screen as that share, started again the fallback way; who was watching goes on.
   */
  | { kind: "live" | "watch"; share: string; beta?: boolean; replaces?: string }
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
};

export type ShareState = {
  /** Room we are sharing our screen with, if any. */
  sharing?: string;
  viewers: number;
  screens: Screen[];
};

export const idle: ShareState = { viewers: 0, screens: [] };

const MAX_BITRATE = 4_000_000;
/** How often friends are told again that we are live. Rare: it may go through the relay, 1 MiB an hour. */
export const LIVE_AGAIN_MS = 60_000;
/** Connected for this long and still no picture: ask for the fallback. */
const NO_PICTURE_MS = 8_000;

type Outgoing = {
  room: string;
  share: string;
  media: MediaStream;
  /** Everyone who was told about it. */
  audience: Set<string>;
  /** One connection per friend watching. */
  viewers: Map<string, RTCPeerConnection>;
  /** When each friend who watched left (`Infinity` while watching), to tell a reconnection. */
  seen: Map<string, number>;
  /** Unless it is the fallback: the one encoder, started with the first viewer who can decode it. */
  once?: { encoder?: FrameEncoder; feeds: Map<string, ViewerFeed> };
};
type Incoming = {
  room: string;
  share: string;
  name: string;
  /** We asked to watch. */
  wanted: boolean;
  /** Encoded once, and this window can decode it. */
  once: boolean;
  pc?: RTCPeerConnection;
  media?: MediaStream;
  decoder?: FrameDecoder;
  /** Encoded once only: the decoded screen and its sound, joined into `media` once the screen shows. */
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
    /** A friend started watching our screen. */
    private viewerJoined: () => void = () => {},
  ) {}

  /** The screen we are capturing, while we share. */
  capture(): MediaStreamTrack | undefined {
    return this.outgoing?.media.getVideoTracks()[0];
  }

  /**
   * Opens the system picker and tells everyone in `friends` that we are live. `compatible`: use
   * the fallback from the start.
   */
  async start(room: string, friends: string[], compatible = false) {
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
    this.outgoing = { room, share, media, audience: new Set(), viewers: new Map(), seen: new Map() };
    if (!compatible && canEncodeOnce()) this.outgoing.once = { feeds: new Map() };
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
    out.once?.feeds.forEach((feed) => feed.close());
    out.once?.encoder?.stop();
    out.audience.forEach((id) => this.signal(out.room, id, { kind: "stop", share: out.share }));
    this.publish();
  }

  watch(id: string) {
    const incoming = this.incoming.get(id);
    if (!incoming) return;
    incoming.wanted = true;
    this.signal(incoming.room, id, { kind: "watch", share: incoming.share, beta: incoming.once });
    this.publish();
  }

  stopWatching(id: string) {
    const incoming = this.incoming.get(id);
    if (!incoming) return;
    this.disconnect(incoming);
    this.signal(incoming.room, id, { kind: "leave", share: incoming.share });
    this.publish();
  }

  /** Tells everyone again that we are live, for who missed it. Those who know ignore it. */
  announceAgain() {
    this.outgoing?.audience.forEach((id) => this.announce(id));
  }

  /** They arrived, or asked what is going on (`ask.ts`). */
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
        case "live": {
          if (current) return;
          const goOn = incoming?.wanted && incoming.share === signal.replaces;
          this.forget(from);
          this.incoming.set(from, {
            room,
            share: signal.share,
            name,
            wanted: false,
            once: signal.beta === true && canDecodeOnce(),
          });
          return goOn ? this.watch(from) : this.publish();
        }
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

  private announce(id: string, replaces?: string) {
    const out = this.outgoing;
    if (!out) return;
    out.audience.add(id);
    this.signal(out.room, id, { kind: "live", share: out.share, beta: !!out.once, replaces });
  }

  /** Sharer side: a new connection for one viewer. `once`: the viewer can decode what is encoded once. */
  private async offer(id: string, once: boolean) {
    const out = this.outgoing;
    if (!out) return;
    const pc = new RTCPeerConnection(ICE);
    watchAttempts(pc);
    out.viewers.set(id, pc);
    if (out.once && once) {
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
      } else {
        if (pc.connectionState === "connected") this.arrived(out, id);
        this.publish();
      }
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

  /** Sharer side: a friend is watching. Coming back after a short break is not news. */
  private arrived(out: Outgoing, id: string) {
    const left = out.seen.get(id) ?? -Infinity;
    out.seen.set(id, Infinity);
    if (performance.now() - left >= RECONNECT_MS) this.viewerJoined();
  }

  /**
   * Sharer side: encoding once failed, so everyone gets the usual video. It is a new share to them;
   * apps older than 0.5.2 do not know `replaces` and show the LIVE card again.
   */
  private fallBack(out: Outgoing, error: unknown) {
    if (this.outgoing !== out || !out.once) return;
    this.log(`Screen share: encoding once failed, using the fallback: ${error}`);
    const old = out.share;
    [...out.viewers.keys()].forEach((id) => this.dropViewer(id));
    out.once.encoder?.stop();
    out.once = undefined;
    out.share = crypto.randomUUID();
    out.audience.forEach((id) => this.announce(id, old));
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

  /** Sharer side: a data channel for this viewer, fed by the one encoder. */
  private feed(out: Outgoing, id: string, pc: RTCPeerConnection) {
    const once = out.once!;
    const channel = pc.createDataChannel("screen", CHANNEL);
    if (!once.encoder) {
      const [track] = out.media.getVideoTracks();
      track.contentHint = "motion";
      once.encoder = new FrameEncoder(
        track,
        (frame) => once.feeds.forEach((feed) => feed.push(frame)),
        (codec) => once.feeds.forEach((feed) => feed.configure(codec)),
        this.log,
        (e) => this.fallBack(out, e),
      );
    }
    const encoder = once.encoder;
    once.feeds.get(id)?.close();
    once.feeds.set(id, new ViewerFeed(channel, () => encoder.codec, () => encoder.requestKeyFrame()));
  }

  /** Viewer side. */
  private async answer(from: string, incoming: Incoming, sdp: string) {
    this.disconnect(incoming);
    incoming.wanted = true;
    const pc = new RTCPeerConnection(ICE);
    watchAttempts(pc);
    incoming.pc = pc;
    pc.ontrack = (event) => {
      if (incoming.pc !== pc) return;
      if (incoming.once) {
        incoming.audio = event.track;
        return this.join(incoming);
      }
      incoming.media = event.streams[0];
      this.publish();
    };
    pc.ondatachannel = ({ channel }) => {
      if (!incoming.once || incoming.pc !== pc) return channel.close();
      incoming.decoder?.close();
      incoming.decoder = new FrameDecoder(
        channel,
        (media) => {
          if (incoming.pc !== pc) return;
          incoming.video = media.getVideoTracks()[0];
          this.join(incoming);
        },
        (e) => this.askFallback(from, incoming, pc, String(e)),
      );
    };
    let waiting: ReturnType<typeof setTimeout> | undefined;
    pc.onconnectionstatechange = async () => {
      if (pc.connectionState === "connected" && incoming.once) {
        waiting ??= setTimeout(() => {
          if (!incoming.video) this.askFallback(from, incoming, pc, "no picture");
        }, NO_PICTURE_MS);
      }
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

  /** Viewer side: what is encoded once does not work here, so ask for the usual video. */
  private askFallback(from: string, incoming: Incoming, pc: RTCPeerConnection, reason: string) {
    // Another connection took its place, or we stopped watching.
    if (incoming.pc !== pc || !incoming.once) return;
    this.log(`Video from ${incoming.name}: ${reason}, asking for the fallback.`);
    this.disconnect(incoming);
    incoming.once = false;
    this.watch(from);
  }

  /**
   * Viewer of a screen encoded once: shows the screen, with its sound if that arrived. A new stream each time, so that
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
    const once = out?.once;
    if (once?.feeds.has(id)) {
      once.feeds.get(id)!.close();
      once.feeds.delete(id);
      // Nobody left to encode for.
      if (once.feeds.size === 0) {
        once.encoder?.stop();
        once.encoder = undefined;
      }
    }
    if (out?.seen.has(id)) out.seen.set(id, performance.now());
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
      viewers: viewers.filter((pc) => pc.connectionState === "connected").length,
      screens: [...this.incoming].map(([id, { room, name, wanted, media }]) => ({
        id,
        room,
        name,
        media,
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
