// One voice channel per room. Everyone in it connects directly to everyone else (full mesh).

import { Microphone, openMicrophone } from "./microphone";
import { candidates, ICE, SendSignal } from "./rtc";

/**
 * Who enters says `v-join`; whoever is already there answers `v-here`. Each entry has a random
 * `session`, and of any two the one with the smaller session makes the offer, so they never both do.
 */
type Signal =
  | { kind: "v-join" | "v-here" | "v-mute"; session: string; muted: boolean }
  | { kind: "v-offer" | "v-answer"; session: string; sdp: string }
  | { kind: "v-leave"; session: string };

/** Someone else in a voice channel. */
export type VoiceMember = { room: string; muted: boolean; failed: boolean };

export type VoiceState = {
  /** Room whose voice channel we are in, if any. */
  room?: string;
  muted: boolean;
  members: Record<string, VoiceMember>;
  error: string;
};

export const silent: VoiceState = { muted: false, members: {}, error: "" };

/** Opus, plenty for speech. */
const MAX_BITRATE = 48_000;

type Member = VoiceMember & { session: string; pc?: RTCPeerConnection; audio?: HTMLAudioElement };
type Mine = { room: string; session: string; mic: Microphone; audience: Set<string> };

export class Voice {
  private mine?: Mine;
  private members = new Map<string, Member>();
  private muted = false;
  private joining = false;
  private error = "";

  constructor(
    private send: SendSignal,
    private changed: (state: VoiceState) => void,
  ) {}

  async join(room: string, friends: string[]) {
    if (this.joining || this.mine?.room === room) return;
    this.joining = true;
    try {
      this.leave();
      const mic = await openMicrophone();
      mic.setEnabled(!this.muted);
      this.mine = { room, session: crypto.randomUUID(), mic, audience: new Set() };
      this.error = mic.filtered ? "" : "The noise filter could not start; using the basic one.";
      friends.forEach((id) => this.greet(id, "v-join"));
    } catch (e) {
      this.error = `Could not use the microphone: ${(e as Error).message}`;
    } finally {
      this.joining = false;
      this.publish();
    }
  }

  leave() {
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

  toggleMute() {
    this.muted = !this.muted;
    const mine = this.mine;
    if (mine) {
      mine.mic.setEnabled(!this.muted);
      mine.audience.forEach((id) =>
        this.signal(mine.room, id, { kind: "v-mute", session: mine.session, muted: this.muted }),
      );
    }
    this.publish();
  }

  /** Loudness of our microphone, from 0 to 1. */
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

  friendJoined(room: string, id: string) {
    if (this.mine?.room === room) this.greet(id, "v-join");
  }

  friendLeft(room: string, id: string) {
    if (this.mine?.room === room) this.mine.audience.delete(id);
    if (this.members.get(id)?.room === room) this.forget(id);
  }

  roomLeft(room: string) {
    if (this.mine?.room === room) this.leave();
    for (const [id, member] of this.members) {
      if (member.room === room) this.forget(id);
    }
  }

  async receive(room: string, from: string, data: string) {
    const signal = JSON.parse(data) as Signal;
    // Screen sharing uses the same channel.
    if (!signal.kind.startsWith("v-")) return;
    if (signal.kind === "v-leave") {
      if (this.members.get(from)?.session === signal.session) this.forget(from);
      return;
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
          await limitBitrate(member.pc);
      }
    } catch (e) {
      this.error = `Voice connection failed: ${e}`;
      this.publish();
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
    member.pc = pc;
    pc.ontrack = (event) => {
      member.audio = new Audio();
      member.audio.srcObject = event.streams[0];
      member.audio.play().catch((e) => {
        this.error = `Could not play a friend's voice: ${e.message}`;
        this.publish();
      });
    };
    pc.onconnectionstatechange = () => {
      member.failed = pc.connectionState === "failed";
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
  }

  private async answer(id: string, member: Member, mine: Mine, offer: string) {
    const pc = this.connection(member, mine);
    await pc.setRemoteDescription({ type: "offer", sdp: offer });
    await pc.setLocalDescription(await pc.createAnswer());
    await limitBitrate(pc);
    await candidates(pc);
    if (member.pc !== pc) return;
    const sdp = pc.localDescription!.sdp;
    this.signal(mine.room, id, { kind: "v-answer", session: mine.session, sdp });
  }

  private signal(room: string, to: string, signal: Signal) {
    void this.send(room, to, JSON.stringify(signal));
  }

  private disconnect(member: Member) {
    member.pc?.close();
    if (member.audio) member.audio.srcObject = null;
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
      members: Object.fromEntries(
        [...this.members].map(([id, { room, muted, failed }]) => [id, { room, muted, failed }]),
      ),
      error: this.error,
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
