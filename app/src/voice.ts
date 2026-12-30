// One voice channel per room. Everyone in it connects directly to everyone else (full mesh).

import { Microphone, openMicrophone } from "./microphone";
import { Playback } from "./playback";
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
 * Who enters says `v-join`; whoever is already there answers `v-here`. Each entry has a random
 * `session`, and of any two the one with the smaller session makes the offer, so they never both do.
 */
type Signal =
  | { kind: "v-join" | "v-here" | "v-mute"; session: string; muted: boolean }
  | { kind: "v-offer" | "v-answer"; session: string; sdp: string }
  | { kind: "v-leave"; session: string }
  /** An address found after the offer or answer went out. */
  | { kind: "v-candidate"; session: string; candidate: RTCIceCandidateInit };

/** `undefined` for signals that are not about voice, or that this version does not understand. */
function readSignal(data: string): Signal | undefined {
  const signal = parseSignal(data);
  if (typeof signal?.session !== "string") return undefined;
  switch (signal.kind) {
    case "v-join":
    case "v-here":
    case "v-mute":
      return typeof signal.muted === "boolean" ? (signal as Signal) : undefined;
    case "v-offer":
    case "v-answer":
      return typeof signal.sdp === "string" ? (signal as Signal) : undefined;
    case "v-candidate":
      return signal.candidate && typeof signal.candidate === "object"
        ? (signal as Signal)
        : undefined;
    case "v-leave":
      return signal as Signal;
  }
}

/** Someone else in a voice channel. */
export type VoiceMember = {
  room: string;
  muted: boolean;
  failed: boolean;
  /** How loud we play them: 1 is normal, up to 2. */
  volume: number;
};

export type VoiceState = {
  /** Room whose voice channel we are in, if any. */
  room?: string;
  muted: boolean;
  /** Hearing nobody (which also mutes us, as in Discord). */
  deafened: boolean;
  members: Record<string, VoiceMember>;
  /** The chosen microphone; empty for the system's default. */
  microphone: string;
};

const MICROPHONE_KEY = "nodusvox.microphone";
/** By PeerId, so that a friend keeps their volume across sessions. */
const VOLUMES_KEY = "nodusvox.volumes";

export const silent: VoiceState = {
  muted: false,
  deafened: false,
  members: {},
  microphone: localStorage.getItem(MICROPHONE_KEY) ?? "",
};

/** Above this audio level (what WebRTC reports for a friend), someone counts as speaking. */
const SPEAKING = 0.02;
/** The same for our own microphone, measured as RMS before sending. */
const ME_SPEAKING = 0.012;
/** How long someone still counts as speaking after going quiet, so the ring does not blink. */
const SPEAKING_HOLD_MS = 300;

/** Opus, plenty for speech. */
const MAX_BITRATE = 48_000;

type Member = Omit<VoiceMember, "volume"> & {
  session: string;
  pc?: RTCPeerConnection;
  audio?: Playback;
};
type Mine = { room: string; session: string; mic: Microphone; audience: Set<string> };

export class Voice {
  private mine?: Mine;
  private members = new Map<string, Member>();
  private muted = false;
  private deafened = false;
  /** Whether we were muted before deafening, to go back to it. */
  private mutedBeforeDeafen = false;
  /** The entry waiting for the microphone to open. Replaced or cleared to cancel it. */
  private joining?: { room: string };
  private microphone = silent.microphone;
  private volumes: Record<string, number> = JSON.parse(localStorage.getItem(VOLUMES_KEY) ?? "{}");
  /** Each friend's latest received audio level, read from the connection's stats. */
  private levels = new Map<string, number>();
  private readingLevels = false;
  /** When each id ("me" for ourselves) was last heard above the speaking level. */
  private lastLoud = new Map<string, number>();

  constructor(
    private send: SendSignal,
    private changed: (state: VoiceState) => void,
    private report: ReportError,
    private log: Log,
  ) {}

  async join(room: string, friends: string[]) {
    if ((this.joining ?? this.mine)?.room === room) return;
    this.leave();
    const joining = { room };
    this.joining = joining;
    try {
      const mic = await openMicrophone(this.microphone);
      // Left, or entered another channel, while the microphone was opening.
      if (this.joining !== joining) return mic.stop();
      mic.setEnabled(!this.muted);
      this.mine = { room, session: crypto.randomUUID(), mic, audience: new Set() };
      if (!mic.filtered) this.report("The noise filter could not start; using the basic one.");
      friends.forEach((id) => this.greet(id, "v-join"));
    } catch (e) {
      if (this.joining === joining)
        this.report(`Could not use the microphone: ${(e as Error).message}`, e);
    } finally {
      if (this.joining === joining) this.joining = undefined;
      this.publish();
    }
  }

  leave() {
    this.joining = undefined;
    const mine = this.mine;
    if (!mine) return;
    this.mine = undefined;
    mine.mic.stop();
    this.members.forEach((member) => this.disconnect(member));
    mine.audience.forEach((id) =>
      this.signal(mine.room, id, { kind: "v-leave", session: mine.session }),
    );
    this.publish();
  }

  /** Unmuting while deafened brings the sound back too, as in Discord. */
  toggleMute() {
    if (this.deafened) {
      this.mutedBeforeDeafen = false;
      return this.toggleDeafen();
    }
    this.setMuted(!this.muted);
  }

  toggleDeafen() {
    this.deafened = !this.deafened;
    this.members.forEach((member) => member.audio?.setDeafened(this.deafened));
    if (this.deafened) {
      this.mutedBeforeDeafen = this.muted;
      this.setMuted(true);
    } else {
      this.setMuted(this.mutedBeforeDeafen);
    }
  }

  private setMuted(muted: boolean) {
    const changed = this.muted !== muted;
    this.muted = muted;
    const mine = this.mine;
    if (mine && changed) {
      mine.mic.setEnabled(!this.muted);
      mine.audience.forEach((id) =>
        this.signal(mine.room, id, { kind: "v-mute", session: mine.session, muted: this.muted }),
      );
    }
    this.publish();
  }

  /** Changes microphone, in the middle of a call too: the connections stay up. */
  async setMicrophone(deviceId: string) {
    this.microphone = deviceId;
    localStorage.setItem(MICROPHONE_KEY, deviceId);
    this.publish();
    const mine = this.mine;
    if (!mine) return;
    try {
      const mic = await openMicrophone(deviceId);
      // Left the channel, or chose another one, while this one was opening.
      if (this.mine !== mine || this.microphone !== deviceId) return mic.stop();
      mic.setEnabled(!this.muted);
      // Ours from here on, before any `await`: Mute and Leave must act on the microphone that
      // friends are about to hear, even if some connection below refuses it.
      const old = mine.mic;
      mine.mic = mic;
      const [track] = mic.stream.getAudioTracks();
      const pcs = [...this.members.values()].flatMap(({ pc }) => pc ?? []);
      const replaced = await Promise.allSettled(
        pcs.flatMap((pc) =>
          pc.getSenders().map((sender) =>
            sender.replaceTrack(track).catch((e) => {
              // One that closed meanwhile no longer needs it.
              if (pc.signalingState !== "closed") throw e;
            }),
          ),
        ),
      );
      old.stop();
      const failure = replaced.find((result) => result.status === "rejected");
      if (failure)
        this.report(
          "A friend may not hear the new microphone: leave the voice channel and enter again.",
          failure.reason,
        );
    } catch (e) {
      this.report(`Could not use that microphone: ${(e as Error).message}`, e);
    }
  }

  setVolume(id: string, volume: number) {
    this.volumes[id] = volume;
    localStorage.setItem(VOLUMES_KEY, JSON.stringify(this.volumes));
    this.members.get(id)?.audio?.setVolume(volume);
    this.publish();
  }

  /**
   * Who is talking right now; "me" for ourselves. Call it a few times per second: friends' levels
   * come from the stats, read in the background and used on the next call.
   */
  speaking() {
    void this.readLevels();
    const now = performance.now();
    if (this.level() > ME_SPEAKING) this.lastLoud.set("me", now);
    for (const id of this.members.keys()) {
      if ((this.levels.get(id) ?? 0) > SPEAKING) this.lastLoud.set(id, now);
    }
    return [...this.lastLoud]
      .filter(([id, at]) => now - at < SPEAKING_HOLD_MS && (id === "me" || this.members.has(id)))
      .map(([id]) => id);
  }

  /**
   * The level a friend's packets carry (`getSynchronizationSources`) stays near 0 in WebView2,
   * because our voice goes through the noise filter first; the stats measure what we decoded.
   */
  private async readLevels() {
    if (this.readingLevels) return;
    this.readingLevels = true;
    try {
      await Promise.all(
        [...this.members].map(async ([id, { pc }]) => {
          let level = 0;
          (await pc?.getStats())?.forEach((report) => {
            if (report.type === "inbound-rtp" && report.kind === "audio") level = report.audioLevel ?? 0;
          });
          this.levels.set(id, level);
        }),
      );
      for (const id of this.levels.keys()) if (!this.members.has(id)) this.levels.delete(id);
    } catch {
      // A connection closed while we read it: the next call tries again.
    } finally {
      this.readingLevels = false;
    }
  }

  /** Loudness of our microphone (RMS), from 0 to 1. */
  level() {
    return this.muted ? 0 : (this.mine?.mic.level() ?? 0);
  }

  /**
   * Turns the microphone off and on again. Seen in real use: friends only heard someone after they
   * pressed Mute and Unmute. The cause is unknown, so this does the same once a friend connects.
   */
  private restartMicrophone() {
    this.mine?.mic.setEnabled(false);
    setTimeout(() => this.mine?.mic.setEnabled(!this.muted), 200);
  }

  /** They arrived, or asked what is going on (`ask.ts`). */
  friendJoined(room: string, id: string) {
    if (this.mine?.room === room) this.greet(id, "v-join");
  }

  /** The text link closed; a live voice connection runs on its own and is kept (see share.ts). */
  friendLeft(room: string, id: string) {
    if (this.mine?.room === room) this.mine.audience.delete(id);
    const member = this.members.get(id);
    const state = member?.pc?.connectionState;
    if (member?.room === room && state !== "connected" && state !== "connecting") this.forget(id);
  }

  roomLeft(room: string) {
    if ((this.joining ?? this.mine)?.room === room) this.leave();
    for (const [id, member] of this.members) {
      if (member.room === room) this.forget(id);
    }
  }

  async receive(room: string, from: string, data: string) {
    // Screen sharing uses the same channel.
    const signal = readSignal(data);
    if (!signal) return;
    if (signal.kind === "v-leave") {
      if (this.members.get(from)?.session === signal.session) this.forget(from);
      return;
    }
    if (signal.kind === "v-candidate") {
      const known = this.members.get(from);
      if (known?.session === signal.session && known.pc) {
        await addCandidate(known.pc, signal.candidate).catch(() => {});
      }
      return;
    }
    if (signal.kind === "v-mute" || signal.kind === "v-answer") {
      // These only make sense for a session we know: a late one must not replace the current.
      const known = this.members.get(from);
      if (known?.session !== signal.session || known.room !== room) return;
    }
    const member = this.member(from, room, signal.session);
    const mine = this.mine?.room === room ? this.mine : undefined;
    try {
      switch (signal.kind) {
        case "v-join":
        case "v-here":
          member.muted = signal.muted;
          this.publish();
          if (!mine) return;
          if (signal.kind === "v-join") this.greet(from, "v-here");
          if (mine.session < member.session && !member.pc) await this.offer(from, member, mine);
          return;
        case "v-mute":
          member.muted = signal.muted;
          return this.publish();
        case "v-offer":
          if (mine) await this.answer(from, member, mine, signal.sdp);
          return;
        case "v-answer":
          if (!member.pc) return;
          await member.pc.setRemoteDescription({ type: "answer", sdp: signal.sdp });
          await addWaitingCandidates(member.pc);
          await limitBitrate(member.pc);
      }
    } catch (e) {
      this.report(`Voice connection failed: ${e}`, e);
    }
  }

  /** Tells a friend we are in the channel. */
  private greet(id: string, kind: "v-join" | "v-here") {
    const mine = this.mine;
    if (!mine) return;
    mine.audience.add(id);
    this.signal(mine.room, id, { kind, session: mine.session, muted: this.muted });
  }

  private member(id: string, room: string, session: string): Member {
    let member = this.members.get(id);
    if (member && (member.session !== session || member.room !== room)) {
      this.forget(id);
      member = undefined;
    }
    if (!member) {
      member = { room, session, muted: false, failed: false };
      this.members.set(id, member);
    }
    return member;
  }

  private connection(member: Member, mine: Mine) {
    this.disconnect(member);
    const pc = new RTCPeerConnection(ICE);
    watchAttempts(pc);
    member.pc = pc;
    pc.ontrack = (event) => {
      const id = [...this.members].find(([, other]) => other === member)?.[0] ?? "";
      member.audio?.stop();
      member.audio = new Playback(event.streams[0], this.volumes[id] ?? 1);
      member.audio.setDeafened(this.deafened);
      member.audio.play().catch((e) => {
        this.report(`Could not play a friend's voice: ${e.message}`, e);
      });
    };
    pc.onconnectionstatechange = async () => {
      member.failed = pc.connectionState === "failed";
      if (member.failed) {
        const id = [...this.members].find(([, other]) => other === member)?.[0] ?? "";
        this.log(`Voice with ${id.slice(-6)} failed: ${await describeFailure(pc)}`);
      }
      if (pc.connectionState === "connected") this.restartMicrophone();
      this.publish();
    };
    mine.mic.stream.getTracks().forEach((track) => pc.addTrack(track, mine.mic.stream));
    return pc;
  }

  private async offer(id: string, member: Member, mine: Mine) {
    const pc = this.connection(member, mine);
    await pc.setLocalDescription(await pc.createOffer());
    await candidates(pc);
    if (member.pc !== pc) return;
    const sdp = pc.localDescription!.sdp;
    this.signal(mine.room, id, { kind: "v-offer", session: mine.session, sdp });
    this.trickle(pc, mine, id);
  }

  private async answer(id: string, member: Member, mine: Mine, offer: string) {
    const pc = this.connection(member, mine);
    await pc.setRemoteDescription({ type: "offer", sdp: offer });
    await addWaitingCandidates(pc);
    await pc.setLocalDescription(await pc.createAnswer());
    await limitBitrate(pc);
    await candidates(pc);
    if (member.pc !== pc) return;
    const sdp = pc.localDescription!.sdp;
    this.signal(mine.room, id, { kind: "v-answer", session: mine.session, sdp });
    this.trickle(pc, mine, id);
  }

  /** Sends the addresses found after the offer or answer. */
  private trickle(pc: RTCPeerConnection, mine: Mine, id: string) {
    trickleLate(pc, (candidate) =>
      this.signal(mine.room, id, { kind: "v-candidate", session: mine.session, candidate }),
    );
  }

  private signal(room: string, to: string, signal: Signal) {
    void this.send(room, to, JSON.stringify(signal));
  }

  private disconnect(member: Member) {
    member.pc?.close();
    member.audio?.stop();
    member.pc = member.audio = undefined;
    member.failed = false;
  }

  private forget(id: string) {
    const member = this.members.get(id);
    if (!member) return;
    this.disconnect(member);
    this.members.delete(id);
    this.publish();
  }

  private publish() {
    this.changed({
      room: this.mine?.room,
      muted: this.muted,
      deafened: this.deafened,
      members: Object.fromEntries(
        [...this.members].map(([id, { room, muted, failed }]) => [
          id,
          { room, muted, failed, volume: this.volumes[id] ?? 1 },
        ]),
      ),
      microphone: this.microphone,
    });
  }
}

async function limitBitrate(pc: RTCPeerConnection) {
  for (const sender of pc.getSenders()) {
    const parameters = sender.getParameters();
    parameters.encodings.forEach((encoding) => (encoding.maxBitrate = MAX_BITRATE));
    await sender.setParameters(parameters);
  }
}
