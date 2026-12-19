// What voice and screen sharing have in common.

/** STUN only tells each side its public address, so that the two can reach each other. */
export const ICE: RTCConfiguration = { iceServers: [{ urls: "stun:stun.cloudflare.com:3478" }] };

/** Sends app data to one member of a room, encrypted with the room key. */
export type SendSignal = (room: string, to: string, data: string) => Promise<unknown>;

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

/** Adds an address the friend sent late. */
export async function addCandidate(pc: RTCPeerConnection, candidate: RTCIceCandidateInit) {
  if (pc.signalingState === "closed") return;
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

type CandidateStats = {
  candidateType?: string;
  address?: string;
  port?: number;
  protocol?: string;
};

const KINDS: Record<string, string> = {
  host: "local",
  srflx: "public (STUN)",
  prflx: "public (seen by the friend)",
  relay: "relay",
};

function listCandidates(all: CandidateStats[]) {
  const unique = new Set(
    all.map((c) => `${KINDS[c.candidateType ?? ""] ?? c.candidateType} ${c.address}:${c.port}`),
  );
  return unique.size > 0 ? [...unique].join(", ") : "none";
}

/**
 * Why a connection failed, for the network log: the addresses each side offered and how the
 * attempts between them went. Must run before the connection is closed.
 */
export async function describeFailure(pc: RTCPeerConnection) {
  const local: CandidateStats[] = [];
  const remote: CandidateStats[] = [];
  const pairs: Record<string, number> = {};
  try {
    (await pc.getStats()).forEach((report) => {
      if (report.type === "local-candidate") local.push(report);
      if (report.type === "remote-candidate") remote.push(report);
      if (report.type === "candidate-pair") pairs[report.state] = (pairs[report.state] ?? 0) + 1;
    });
  } catch {
    return "no details (the connection was already closed)";
  }
  const tried = Object.entries(pairs).map(([state, count]) => `${count} ${state}`);
  const hints: string[] = [];
  if (!local.some((c) => c.candidateType === "srflx"))
    hints.push("we never learned our public address: a VPN or firewall may block STUN");
  if (!remote.some((c) => c.candidateType === "srflx" || c.candidateType === "prflx"))
    hints.push("the friend sent no public address: their VPN or firewall may block STUN");
  return [
    `ours: ${listCandidates(local)}`,
    `theirs: ${listCandidates(remote)}`,
    `attempts: ${tried.length > 0 ? tried.join(", ") : "none"}`,
    ...hints,
  ].join("; ");
}

/** Writes a line in the network log. */
export type Log = (text: string) => void;
