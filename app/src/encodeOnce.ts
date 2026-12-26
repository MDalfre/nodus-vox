// How a screen is shared: encode it ONCE (H.264, on the graphics card when there is one)
// and send the same frames to every viewer over a WebRTC data channel. The frames come in temporal
// layers (0, 2, 1, 2, 0, ...): a frame only refers to frames of its own layer or a lower one, so the
// sender can leave the upper layers out for a friend whose connection is backing up. Everyone gets
// the same picture; a slower friend gets fewer frames per second. A viewer always moves on to the
// newest frame it can show and asks for a key frame when it lost one it needed.

/** One encoded frame. `ref` is the frame it was predicted from (itself for a key frame). */
export type Frame = {
  seq: number;
  key: boolean;
  layer: number;
  ref: number;
  timestamp: number;
  data: Uint8Array;
};

/** The control messages that travel as text on the channel. */
type Control = { kind: "config"; codec: string } | { kind: "key" };

/** H.264 High, level 4.0: up to 1080p30. */
const CODEC = "avc1.640028";
const BITRATE = 3_000_000;
const FRAME_RATE = 30;
/** A key frame at least this often, so that a viewer who lost one does not wait long. */
const KEY_EVERY_MS = 4000;
/** Requests for a key frame closer than this are served by the same one. */
const KEY_REQUEST_GAP_MS = 500;
/** Kept small: some WebRTC implementations refuse larger data channel messages. */
const FRAGMENT = 16 * 1024;
const HEADER = 24;
const VERSION = 1;
/** A frame still incomplete after this is given up. */
const FRAME_TIMEOUT_MS = 300;
/** With no new frame for this long the screen is not changing: the last one is used again. */
const STILL_MS = 200;
/** On a still screen the viewer shows the last frame again this often. */
const SHOW_AGAIN_MS = 500;
/** This many decoder errors with no picture in between: this window cannot decode the video. */
const MAX_DECODER_ERRORS = 5;

/** Whether this window can share this way. */
export function canEncodeOnce() {
  return typeof VideoEncoder !== "undefined" && typeof MediaStreamTrackProcessor !== "undefined";
}

/** Whether this window can watch a screen shared this way. */
export function canDecodeOnce() {
  return typeof VideoDecoder !== "undefined" && typeof MediaStreamTrackGenerator !== "undefined";
}

/** The data channel options: late pieces are dropped instead of holding the newer ones back. */
export const CHANNEL: RTCDataChannelInit = { ordered: false, maxPacketLifeTime: FRAME_TIMEOUT_MS };

/**
 * Which frames can be decoded, given the ones before them: a key frame always, any other frame
 * only if the one it refers to was decoded (or, on the sending side, sent). Only recent frames are
 * remembered.
 */
export class Chain {
  private have = new Set<number>();
  private order: number[] = [];

  /** Nothing usable yet: only a key frame can start. */
  get broken() {
    return this.order.length === 0;
  }

  accepts(frame: Pick<Frame, "key" | "ref">) {
    return frame.key || this.have.has(frame.ref);
  }

  add(frame: Pick<Frame, "seq" | "key">) {
    if (frame.key) this.reset();
    this.have.add(frame.seq);
    this.order.push(frame.seq);
    if (this.order.length > 64) this.have.delete(this.order.shift()!);
  }

  reset() {
    this.have.clear();
    this.order = [];
  }
}

/**
 * The highest layer worth sending to a friend, from how much is still waiting in their channel:
 * all of them while it flows, fewer as it backs up, and -1 (only key frames) when far behind.
 */
export function layerFor(buffered: number) {
  if (buffered < 96 * 1024) return 2;
  if (buffered < 256 * 1024) return 1;
  if (buffered < 512 * 1024) return 0;
  return -1;
}
/** Past this, not even key frames are queued: they would only arrive late. */
const BUFFER_FULL = 2 * 1024 * 1024;

/** Splits a frame into channel messages, each with a header that places it. */
export function pack(frame: Frame): ArrayBuffer[] {
  const count = Math.max(1, Math.ceil(frame.data.byteLength / (FRAGMENT - HEADER)));
  const parts: ArrayBuffer[] = [];
  for (let index = 0; index < count; index++) {
    const piece = frame.data.subarray(index * (FRAGMENT - HEADER), (index + 1) * (FRAGMENT - HEADER));
    const buffer = new ArrayBuffer(HEADER + piece.byteLength);
    const view = new DataView(buffer);
    view.setUint8(0, VERSION);
    view.setUint8(1, frame.key ? 1 : 0);
    view.setUint8(2, frame.layer);
    view.setUint32(4, frame.seq);
    view.setUint32(8, frame.ref);
    view.setUint16(12, index);
    view.setUint16(14, count);
    view.setFloat64(16, frame.timestamp);
    new Uint8Array(buffer, HEADER).set(piece);
    parts.push(buffer);
  }
  return parts;
}

type Partial = { frame: Omit<Frame, "data">; pieces: (Uint8Array | undefined)[]; got: number; since: number };

/**
 * Puts frames back together from pieces that may come out of order or not at all, and hands them
 * out in order, always skipping ahead to the newest frame that can be decoded.
 */
export class Reassembler {
  private partial = new Map<number, Partial>();
  private ready = new Map<number, Frame>();
  private chain = new Chain();
  private last = -1;

  constructor(
    private decode: (frame: Frame) => void,
    /** A frame needed by the next ones is lost: ask the sender for a key frame. */
    private needKey: () => void,
    private now = () => performance.now(),
  ) {}

  /** Takes one channel message. */
  piece(buffer: ArrayBuffer) {
    if (buffer.byteLength < HEADER) return;
    const view = new DataView(buffer);
    if (view.getUint8(0) !== VERSION) return;
    const seq = view.getUint32(4);
    if (seq <= this.last) return;
    const index = view.getUint16(12);
    const count = view.getUint16(14);
    let partial = this.partial.get(seq);
    if (!partial) {
      partial = {
        frame: {
          seq,
          key: (view.getUint8(1) & 1) === 1,
          layer: view.getUint8(2),
          ref: view.getUint32(8),
          timestamp: view.getFloat64(16),
        },
        pieces: new Array(count),
        got: 0,
        since: this.now(),
      };
      this.partial.set(seq, partial);
    }
    if (index >= count || partial.pieces[index]) return;
    partial.pieces[index] = new Uint8Array(buffer, HEADER);
    partial.got++;
    if (partial.got < count) return;
    this.partial.delete(seq);
    const data = new Uint8Array(partial.pieces.reduce((sum, p) => sum + p!.byteLength, 0));
    let at = 0;
    for (const p of partial.pieces) {
      data.set(p!, at);
      at += p!.byteLength;
    }
    this.ready.set(seq, { ...partial.frame, data });
    this.flush();
  }

  /** Called every so often: gives up frames that will not complete, and moves on. */
  tick() {
    const now = this.now();
    for (const [seq, partial] of this.partial)
      if (now - partial.since > FRAME_TIMEOUT_MS) this.partial.delete(seq);
    this.flush();
  }

  /**
   * Decodes what can be decoded, in order. A frame waiting for the one it builds on does not hold
   * back newer frames that do not need it: those go first, and the waiting one is then too old.
   */
  private flush() {
    // A complete key frame makes everything older useless: jump to the newest one.
    const keys = [...this.ready.values()].filter((f) => f.key).map((f) => f.seq);
    if (keys.length > 0) this.dropBefore(Math.max(...keys));
    for (const seq of [...this.ready.keys()].sort((a, b) => a - b)) {
      const frame = this.ready.get(seq)!;
      if (seq <= this.last) {
        this.ready.delete(seq);
        continue;
      }
      if (this.chain.accepts(frame)) {
        this.ready.delete(seq);
        this.chain.add(frame);
        this.last = seq;
        this.decode(frame);
        continue;
      }
      // What it needs may still be on its way.
      if (this.partial.has(frame.ref) || this.ready.has(frame.ref)) continue;
      // Lost what it builds on. Above layer 0 that costs this frame only; at layer 0 every later
      // frame is lost too, until a key frame.
      this.ready.delete(seq);
      if (frame.layer === 0) {
        this.chain.reset();
        this.needKey();
      }
    }
  }

  private dropBefore(seq: number) {
    for (const other of this.ready.keys()) if (other < seq) this.ready.delete(other);
    for (const other of this.partial.keys()) if (other < seq) this.partial.delete(other);
  }
}

/** Sharer side: the frames of one friend, picked by how well their connection keeps up. */
export class ViewerFeed {
  private chain = new Chain();
  /** Frames left out because the connection was behind, for the network log. */
  dropped = 0;
  sent = 0;

  constructor(
    private channel: RTCDataChannel,
    codec: () => string,
    private needKey: () => void,
  ) {
    channel.binaryType = "arraybuffer";
    channel.onopen = () => {
      this.control({ kind: "config", codec: codec() });
      needKey();
    };
    channel.onmessage = (event) => {
      if (typeof event.data !== "string") return;
      try {
        if ((JSON.parse(event.data) as Control).kind === "key") needKey();
      } catch {
        // Not ours.
      }
    };
  }

  /** Sends the frame, or leaves it out if the friend is behind or could not decode it anyway. */
  push(frame: Frame) {
    if (this.channel.readyState !== "open") return;
    const buffered = this.channel.bufferedAmount;
    const fits = frame.key ? buffered < BUFFER_FULL : frame.layer <= layerFor(buffered);
    if (!fits || !this.chain.accepts(frame)) {
      this.dropped++;
      // Left out a frame the next ones build on: they cannot be decoded until a key frame.
      if (!frame.key && frame.layer === 0) this.chain.reset();
      if (this.chain.broken) this.needKey();
      return;
    }
    this.chain.add(frame);
    this.sent++;
    for (const part of pack(frame)) this.channel.send(part);
  }

  /** The encoder changed (a new size, say): tells the friend how to decode what follows. */
  configure(codec: string) {
    if (this.channel.readyState === "open") this.control({ kind: "config", codec });
  }

  close() {
    this.channel.close();
  }

  private control(message: Control) {
    this.channel.send(JSON.stringify(message));
  }
}

/** Sharer side: encodes the screen once and hands every frame to `onFrame`. */
export class FrameEncoder {
  private encoder?: VideoEncoder;
  private reader: ReadableStreamDefaultReader<VideoFrame>;
  private size = "";
  private seq = 0;
  /** Last frame number of each layer, to know what the next frame refers to. */
  private lastOf = [0, 0, 0];
  private lastKey = 0;
  private keyWanted = true;
  private keyAskedAt = 0;
  private stopped = false;
  /** The screen as it is now, for a key frame while it does not change. */
  private latest?: VideoFrame;
  private latestAt = 0;
  /** Number of the last key frame, to know if anything came after it. */
  private keySeq = 0;
  private timer: ReturnType<typeof setInterval>;
  codec = CODEC;

  constructor(
    track: MediaStreamTrack,
    private onFrame: (frame: Frame) => void,
    private onConfig: (codec: string) => void,
    private log: (text: string) => void,
    private fail: (error: unknown) => void,
  ) {
    this.reader = new MediaStreamTrackProcessor({ track }).readable.getReader();
    this.timer = setInterval(() => void this.refresh(), STILL_MS);
    void this.run();
  }

  /** A friend needs a key frame; several asking at once get the same one. */
  requestKeyFrame() {
    const now = performance.now();
    if (now - this.keyAskedAt < KEY_REQUEST_GAP_MS) return;
    this.keyAskedAt = now;
    this.keyWanted = true;
  }

  stop() {
    this.stopped = true;
    clearInterval(this.timer);
    this.latest?.close();
    this.latest = undefined;
    void this.reader.cancel().catch(() => {});
    if (this.encoder?.state !== "closed") this.encoder?.close();
  }

  private async run() {
    try {
      for (;;) {
        const { value: frame, done } = await this.reader.read();
        if (done || this.stopped) return frame?.close();
        this.latest?.close();
        this.latest = frame.clone();
        this.latestAt = performance.now();
        try {
          await this.encode(frame);
        } finally {
          frame.close();
        }
      }
    } catch (e) {
      if (!this.stopped) this.fail(e);
    }
  }

  /**
   * A screen that does not change gives no new frames, so a friend who starts watching, or who lost
   * the last change, would wait for the next one: sends the screen as it is again, as a key frame.
   */
  private async refresh() {
    const now = performance.now();
    const outdated = this.seq !== this.keySeq && now - this.lastKey > KEY_EVERY_MS;
    if (!this.latest || now - this.latestAt < STILL_MS || !(this.keyWanted || outdated)) return;
    // Time goes on for the encoder, in microseconds.
    const timestamp = this.latest.timestamp + Math.round((now - this.latestAt) * 1000);
    let frame: VideoFrame | undefined;
    try {
      frame = new VideoFrame(this.latest, { timestamp });
      await this.encode(frame);
    } catch (e) {
      if (!this.stopped) this.fail(e);
    } finally {
      frame?.close();
    }
  }

  private async encode(frame: VideoFrame) {
    // Encoders want even sizes.
    const width = frame.displayWidth & ~1;
    const height = frame.displayHeight & ~1;
    if (`${width}x${height}` !== this.size) await this.configure(width, height);
    const encoder = this.encoder;
    if (!encoder || encoder.state !== "configured" || this.stopped) return;
    // The encoder is behind: skip this frame rather than add delay.
    if (encoder.encodeQueueSize > 2) return;
    const now = performance.now();
    const keyFrame = this.keyWanted || now - this.lastKey > KEY_EVERY_MS;
    if (keyFrame) {
      this.keyWanted = false;
      this.lastKey = now;
    }
    encoder.encode(frame, { keyFrame });
  }

  private async configure(width: number, height: number) {
    this.size = `${width}x${height}`;
    if (this.encoder?.state !== "closed") this.encoder?.close();
    const base: VideoEncoderConfig = {
      codec: CODEC,
      width,
      height,
      bitrate: BITRATE,
      framerate: FRAME_RATE,
      latencyMode: "realtime",
      avc: { format: "annexb" },
    };
    // Best first: the graphics card with layers, then anything with layers, then without.
    const tries: [VideoEncoderConfig, string][] = [
      [{ ...base, hardwareAcceleration: "prefer-hardware", scalabilityMode: "L1T3" }, "graphics card, 3 layers"],
      [{ ...base, scalabilityMode: "L1T3" }, "3 layers"],
      [{ ...base, hardwareAcceleration: "prefer-hardware" }, "graphics card, no layers"],
      [base, "no layers"],
    ];
    for (const [config, label] of tries) {
      if (!(await VideoEncoder.isConfigSupported(config)).supported) continue;
      if (this.stopped) return;
      this.encoder = new VideoEncoder({
        output: (chunk, metadata) => this.output(chunk, metadata),
        error: (e) => this.fail(e),
      });
      this.encoder.configure(config);
      this.keyWanted = true;
      this.onConfig(this.codec);
      this.log(`Screen share: encoding ${width}x${height} once with H.264 (${label}).`);
      return;
    }
    throw new Error(`no H.264 encoder for ${width}x${height}`);
  }

  private output(chunk: EncodedVideoChunk, metadata?: EncodedVideoChunkMetadata) {
    const seq = ++this.seq;
    const key = chunk.type === "key";
    const layer = Math.min(2, metadata?.svc?.temporalLayerId ?? 0);
    // Layer 0 refers to the last layer 0, layer 1 too, layer 2 to the nearest lower one.
    const ref = key ? seq : layer === 2 ? Math.max(this.lastOf[0], this.lastOf[1]) : this.lastOf[0];
    if (key) {
      this.lastOf = [seq, seq, seq];
      this.keySeq = seq;
    }
    else this.lastOf[layer] = seq;
    const data = new Uint8Array(chunk.byteLength);
    chunk.copyTo(data);
    this.onFrame({ seq, key, layer, ref, timestamp: chunk.timestamp, data });
  }
}

/** Viewer side: decodes the frames arriving on the channel into a video track. */
export class FrameDecoder {
  private decoder?: VideoDecoder;
  private generator = new MediaStreamTrackGenerator({ kind: "video" });
  private writer = this.generator.writable.getWriter();
  private writing = false;
  private assembler: Reassembler;
  private timer: ReturnType<typeof setInterval>;
  private keyAskedAt = 0;
  private codec = "";
  /** In a row, with no picture in between. */
  private errors = 0;
  /** The last frame shown, and when. */
  private latest?: VideoFrame;
  private latestAt = 0;
  /** The friend's screen, once its first frame was shown. */
  media?: MediaStream;

  constructor(
    private channel: RTCDataChannel,
    private onFirstFrame: (media: MediaStream) => void,
    private fail: (error: unknown) => void,
  ) {
    channel.binaryType = "arraybuffer";
    this.assembler = new Reassembler(
      (frame) => this.decode(frame),
      () => this.askKey(),
    );
    this.timer = setInterval(() => {
      this.assembler.tick();
      this.showAgain();
    }, 100);
    channel.onmessage = (event) => {
      if (typeof event.data === "string") this.control(event.data);
      else this.assembler.piece(event.data as ArrayBuffer);
    };
  }

  close() {
    clearInterval(this.timer);
    this.channel.close();
    if (this.decoder?.state !== "closed") this.decoder?.close();
    this.latest?.close();
    this.latest = undefined;
    this.generator.stop();
  }

  private control(text: string) {
    try {
      const message = JSON.parse(text) as Control;
      if (message.kind === "config" && typeof message.codec === "string") {
        this.codec = message.codec;
        this.newDecoder();
      }
    } catch {
      // Not ours.
    }
  }

  private newDecoder() {
    if (this.decoder?.state !== "closed") this.decoder?.close();
    this.decoder = new VideoDecoder({
      output: (frame) => this.show(frame),
      error: (e) => {
        // A bad frame: start again from the next key frame.
        console.warn("screen decoder:", e);
        if (++this.errors >= MAX_DECODER_ERRORS) return this.fail(e);
        this.newDecoder();
        this.askKey();
      },
    });
    this.decoder.configure({ codec: this.codec, optimizeForLatency: true });
  }

  private decode(frame: Frame) {
    const decoder = this.decoder;
    if (!decoder || decoder.state !== "configured") return this.askKey();
    // Behind: only a key frame can catch up.
    if (decoder.decodeQueueSize > 3 && !frame.key) return;
    try {
      decoder.decode(
        new EncodedVideoChunk({
          type: frame.key ? "key" : "delta",
          timestamp: frame.timestamp,
          data: frame.data,
        }),
      );
    } catch (e) {
      console.warn("screen decode:", e);
      this.askKey();
    }
  }

  /** Shows a decoded frame, unless the previous one is still being shown: newest wins. */
  private show(frame: VideoFrame) {
    this.errors = 0;
    if (this.writing) return frame.close();
    this.latest?.close();
    this.latest = frame.clone();
    this.write(frame);
    if (!this.media) {
      this.media = new MediaStream([this.generator]);
      this.onFirstFrame(this.media);
    }
  }

  /**
   * A video element only shows frames that arrive after it exists. On a screen that does not change
   * the only one may have come before, so it is shown again every so often.
   */
  private showAgain() {
    const passed = performance.now() - this.latestAt;
    if (!this.latest || this.writing || passed < SHOW_AGAIN_MS) return;
    const timestamp = this.latest.timestamp + Math.round(passed * 1000);
    const again = new VideoFrame(this.latest, { timestamp });
    this.latest.close();
    this.latest = again.clone();
    this.write(again);
  }

  private write(frame: VideoFrame) {
    this.writing = true;
    this.latestAt = performance.now();
    this.writer
      .write(frame)
      .catch((e) => this.fail(e))
      .finally(() => (this.writing = false));
  }

  private askKey() {
    const now = performance.now();
    if (now - this.keyAskedAt < KEY_REQUEST_GAP_MS || this.channel.readyState !== "open") return;
    this.keyAskedAt = now;
    this.channel.send(JSON.stringify({ kind: "key" } satisfies Control));
  }
}

// Chromium's insertable streams, not in TypeScript's DOM types yet.
declare global {
  class MediaStreamTrackProcessor {
    constructor(init: { track: MediaStreamTrack });
    readonly readable: ReadableStream<VideoFrame>;
  }
  class MediaStreamTrackGenerator extends MediaStreamTrack {
    constructor(init: { kind: "video" | "audio" });
    readonly writable: WritableStream<VideoFrame>;
  }
}
