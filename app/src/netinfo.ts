// What our connection looks like to the internet (public IPv4, IPv6, kind of NAT), and the same
// for each friend, who sends theirs in a small signal. Helps explain why a direct connection fails.

import { isGlobalIPv6, parseCandidate } from "./rtc";

/**
 * "easy": the router gives us the same public port whoever we talk to, so hole punching usually
 * works. "hard": a new port for each destination, which a friend cannot guess.
 */
export type Nat = "easy" | "hard" | "unknown";

/** Our own connection. Addresses stay on this PC: friends only get `PeerNet`. */
export type NetInfo = {
  /** Public IPv4 as a STUN server sees it. */
  v4?: string;
  /** A global IPv6 address of this PC. */
  v6?: string;
  nat: Nat;
};

/** What a friend tells us about their connection. No addresses. */
export type PeerNet = { v4: boolean; v6: boolean; nat: Nat };

/**
 * The same Cloudflare STUN server on two ports. Both answer from one socket of ours: an easy NAT
 * shows the same public port to both, a hard one two different ports.
 */
const SERVERS = ["stun:stun.cloudflare.com:3478", "stun:stun.cloudflare.com:53"];

/** Gathers our addresses once, without connecting to anyone. */
export async function probe(): Promise<NetInfo> {
  const pc = new RTCPeerConnection({ iceServers: SERVERS.map((urls) => ({ urls })) });
  /** Public IPv4 ports by the server that reported them. */
  const ports = new Map<string, Set<number>>();
  let v4: string | undefined;
  let v6: string | undefined;
  let knowsServer = true;
  pc.addEventListener("icecandidate", (event) => {
    const candidate = event.candidate && parseCandidate(event.candidate.candidate);
    if (!candidate) return;
    if (isGlobalIPv6(candidate)) v6 ??= candidate.address;
    if (candidate.type !== "srflx" || candidate.family !== "IPv4") return;
    v4 ??= candidate.address;
    // Which server saw it: on the candidate in newer browsers, on the event in older ones.
    const server =
      (event.candidate as { url?: string | null }).url ?? (event as { url?: string | null }).url;
    if (!server) knowsServer = false;
    ports.set(server ?? "", (ports.get(server ?? "") ?? new Set()).add(candidate.port));
  });
  try {
    // Something to negotiate, or the browser gathers nothing.
    pc.createDataChannel("probe");
    await pc.setLocalDescription(await pc.createOffer());
    await new Promise<void>((resolve) => {
      const check = () => pc.iceGatheringState === "complete" && resolve();
      pc.addEventListener("icegatheringstatechange", check);
      setTimeout(resolve, 6000);
      check();
    });
  } finally {
    pc.close();
  }
  return { v4, v6, nat: natOf(ports, knowsServer) };
}

/**
 * A mapping the same for both servers shows up once (the browser drops the copy) or twice with the
 * same ports; a hard NAT gives each server its own ports.
 */
function natOf(ports: Map<string, Set<number>>, knowsServer: boolean): Nat {
  if (ports.size === 0 || !knowsServer) return "unknown";
  const sets = [...ports.values()].map((set) => [...set].sort().join(","));
  return new Set(sets).size > 1 ? "hard" : "easy";
}

export const toPeerNet = (net: NetInfo): PeerNet => ({ v4: !!net.v4, v6: !!net.v6, nat: net.nat });

export const samePeerNet = (a?: PeerNet, b?: PeerNet) =>
  a?.v4 === b?.v4 && a?.v6 === b?.v6 && a?.nat === b?.nat;

/** The signal friends send each other. Voice and screen sharing ignore it. */
type NetSignal = { kind: "n-info" } & PeerNet;

export const netSignal = (net: PeerNet) => JSON.stringify({ kind: "n-info", ...net });

export function readNetSignal(data: string): PeerNet | undefined {
  try {
    const signal = JSON.parse(data) as NetSignal;
    if (signal.kind !== "n-info") return undefined;
    const nat = ["easy", "hard"].includes(signal.nat) ? signal.nat : "unknown";
    return { v4: !!signal.v4, v6: !!signal.v6, nat };
  } catch {
    return undefined;
  }
}

/** How likely direct connections are, in one word, for the small tag next to a name. */
export type Quality = "good" | "fair" | "poor";

export function quality(net: PeerNet): Quality {
  if (net.v6) return "good";
  if (net.v4 && net.nat === "easy") return "fair";
  return "poor";
}

/** One line on what the connection means for voice and video. */
export function verdict(net: PeerNet, mine: boolean): string {
  if (!net.v4 && !net.v6)
    return mine
      ? "Could not reach the STUN server: a VPN or firewall may block it, and direct voice and video will fail."
      : "Their app could not reach the STUN server: direct voice and video with them will likely fail.";
  if (net.v6)
    return `With IPv6, direct connections work with anyone who also has it. Friends with only IPv4 depend on ${mine ? "your" : "their"} router.`;
  if (net.nat === "easy")
    return `No IPv6, but ${mine ? "your" : "their"} router is friendly: direct connections usually work, though they may fail with a friend behind a hard router. IPv6 would help.`;
  if (net.nat === "hard")
    return `No IPv6, and ${mine ? "your" : "their"} router changes the port for each friend: direct voice and video will fail with many of them. Turning IPv6 on would fix it.`;
  return `No IPv6, and it was not possible to tell how ${mine ? "your" : "their"} router behaves.`;
}
