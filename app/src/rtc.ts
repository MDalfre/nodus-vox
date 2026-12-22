// What voice and screen sharing have in common.

/** STUN only tells each side its public address, so that the two can reach each other. */
export const ICE: RTCConfiguration = { iceServers: [{ urls: "stun:stun.cloudflare.com:3478" }] };

/** Sends app data to one member of a room, encrypted with the room key. */
export type SendSignal = (room: string, to: string, data: string) => Promise<unknown>;

/**
 * Reads a friend's signal. It may come from another version of the app, so only the basics are
 * certain: an object with a text `kind`. `undefined` for anything else.
 */
export function parseSignal(data: string): ({ kind: string } & Record<string, unknown>) | undefined {
  try {
    const signal = JSON.parse(data);
    return typeof signal?.kind === "string" ? signal : undefined;
  } catch {
    return undefined;
  }
}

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

/**
 * After the description went out: sends each address found later (a slow STUN answer, say), so
 * that the friend still gets it. One found just before may be sent twice; that is harmless.
 */
export function trickleLate(pc: RTCPeerConnection, send: (candidate: RTCIceCandidateInit) => void) {
  pc.addEventListener("icecandidate", (event) => {
    if (event.candidate) send(event.candidate.toJSON());
  });
}

/** Addresses that arrived before the friend's description, applied once it is set. */
const waiting = new WeakMap<RTCPeerConnection, RTCIceCandidateInit[]>();
/** Every address the friend sent after their description, for the network log. */
const received = new WeakMap<RTCPeerConnection, string[]>();

/** Adds an address the friend sent late. */
export async function addCandidate(pc: RTCPeerConnection, candidate: RTCIceCandidateInit) {
  if (pc.signalingState === "closed") return;
  if (candidate.candidate) received.set(pc, [...(received.get(pc) ?? []), candidate.candidate]);
  if (!pc.remoteDescription) {
    waiting.set(pc, [...(waiting.get(pc) ?? []), candidate]);
    return;
  }
  await pc.addIceCandidate(candidate);
}

/** Call right after `setRemoteDescription`. */
export async function addWaitingCandidates(pc: RTCPeerConnection) {
  const candidates = waiting.get(pc) ?? [];
  waiting.delete(pc);
  for (const candidate of candidates) await pc.addIceCandidate(candidate);
}

/** One address of a side, read from an `a=candidate:` line. */
export type Candidate = {
  type: string;
  address: string;
  port: number;
  family: "IPv4" | "IPv6" | "hidden";
};

/**
 * `candidate:1 1 udp 2122 191.0.2.1 54558 typ srflx raddr 0.0.0.0 rport 0`: the fields are
 * foundation, component, protocol, priority, address, port, "typ", type.
 */
export function parseCandidate(line: string): Candidate | undefined {
  const fields = line.replace(/^a=/, "").split(" ");
  if (!fields[0]?.startsWith("candidate:") || fields[6] !== "typ") return undefined;
  const address = fields[4];
  // A local address hidden behind a random name, for privacy.
  const family = address.endsWith(".local") ? "hidden" : address.includes(":") ? "IPv6" : "IPv4";
  return { type: fields[7], address, port: Number(fields[5]), family };
}

/** The addresses in a description plus any sent separately. */
function candidatesOf(sdp: string | undefined, extra: string[] = []) {
  const lines = (sdp ?? "").split(/\r?\n/).filter((line) => line.startsWith("a=candidate:"));
  return [...lines, ...extra].map(parseCandidate).filter((c): c is Candidate => !!c);
}

/** IPv6 that reaches the internet (not `fe80::`, `fc00::` and the like). */
export const isGlobalIPv6 = (c: Candidate) => c.family === "IPv6" && /^[23]/.test(c.address);

/** Is this address one the internet can reach: a public IPv4 from STUN or any global IPv6. */
const isPublic = (c: Candidate) =>
  c.type === "srflx" || c.type === "prflx" || (c.type === "host" && isGlobalIPv6(c));

const KINDS: Record<string, string> = {
  host: "local",
  srflx: "public (STUN)",
  prflx: "public (seen by the friend)",
  relay: "relay",
};

function listCandidates(all: Candidate[]) {
  const unique = new Set(
    all.map((c) =>
      c.family === "hidden"
        ? "local (hidden)"
        : `${KINDS[c.type] ?? c.type} ${c.family === "IPv6" ? `[${c.address}]` : c.address}:${c.port}`,
    ),
  );
  return unique.size > 0 ? [...unique].join(", ") : "none";
}

/** The last count of attempts by state, kept because the browser drops failed ones. */
const attempts = new WeakMap<RTCPeerConnection, Record<string, number>>();

/**
 * Notes how the attempts between the two sides are going, once a second, until the connection is
 * up or gives up. Call right after creating the connection.
 */
export function watchAttempts(pc: RTCPeerConnection) {
  const timer = setInterval(async () => {
    if (["connected", "failed", "closed"].includes(pc.connectionState)) {
      clearInterval(timer);
      return;
    }
    const pairs: Record<string, number> = {};
    try {
      (await pc.getStats()).forEach((report) => {
        if (report.type === "candidate-pair") pairs[report.state] = (pairs[report.state] ?? 0) + 1;
      });
    } catch {
      return;
    }
    if (Object.keys(pairs).length > 0) attempts.set(pc, pairs);
  }, 1000);
}

/**
 * Why a connection failed, for the network log: the addresses each side offered and how the
 * attempts between them went. Must run before the connection is closed.
 */
export async function describeFailure(pc: RTCPeerConnection) {
  const local = candidatesOf(pc.localDescription?.sdp);
  const remote = candidatesOf(pc.remoteDescription?.sdp, received.get(pc));
  const tried = Object.entries(attempts.get(pc) ?? {}).map(([state, count]) => `${count} ${state}`);
  const hints: string[] = [];
  const ourV6 = local.some(isGlobalIPv6);
  const theirV6 = remote.some(isGlobalIPv6);
  if (!local.some(isPublic))
    hints.push("we never learned our public address: a VPN or firewall may block STUN");
  else if (remote.length > 0 && !remote.some(isPublic))
    hints.push("the friend offered no public address: their VPN or firewall may block STUN");
  if (theirV6 && !ourV6)
    hints.push("they have IPv6 and we do not: turning IPv6 on in our router would likely fix this");
  else if (ourV6 && !theirV6)
    hints.push("we have IPv6 and they do not: IPv6 on their side would likely fix this");
  else if (!ourV6 && local.some(isPublic) && remote.some(isPublic))
    hints.push("neither side has IPv6, and the IPv4 routers (NAT) did not let it through");
  return [
    `ours: ${listCandidates(local)}`,
    `theirs: ${listCandidates(remote)}`,
    `attempts: ${tried.length > 0 ? tried.join(", ") : "none"}`,
    ...hints,
  ].join("; ");
}

/** Writes a line in the network log. */
export type Log = (text: string) => void;
