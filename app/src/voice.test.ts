import { beforeEach, expect, test, vi } from "vitest";
import { deferred, FakeConnection, settle } from "./fakes";
import type { Microphone } from "./microphone";
import type { VoiceState } from "./voice";

const openMicrophone = vi.hoisted(() => vi.fn());
vi.mock("./microphone", () => ({ openMicrophone }));
vi.mock("./playback", () => ({ Playback: class {} }));
vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {} });
vi.stubGlobal("RTCPeerConnection", FakeConnection);

const { Voice } = await import("./voice");

function fakeMicrophone() {
  const mic = {
    enabled: true,
    stream: { getTracks: () => [{}], getAudioTracks: () => [{}] } as unknown as MediaStream,
    filtered: true,
    setEnabled: (enabled: boolean) => void (mic.enabled = enabled),
    level: () => 0,
    stop: vi.fn(),
  };
  return mic satisfies Microphone;
}

function newVoice() {
  let state!: VoiceState;
  const report = vi.fn();
  const send = vi.fn(async (_room: string, _to: string, _data: string) => {});
  const voice = new Voice(send, (next) => (state = next), report, () => {});
  const receive = (signal: object, room = "a") =>
    voice.receive(room, "ana", JSON.stringify(signal));
  return { voice, report, send, receive, state: () => state };
}

/** In channel "a" with a connection to each of `friends`. */
async function inCall(...friends: string[]) {
  const mic = fakeMicrophone();
  openMicrophone.mockResolvedValueOnce(mic);
  const call = newVoice();
  await call.voice.join("a", []);
  for (const id of friends) {
    const offer = { kind: "v-offer", session: `${id}-1`, sdp: "theirs" };
    await call.voice.receive("a", id, JSON.stringify(offer));
  }
  return { ...call, mic };
}

beforeEach(() => {
  FakeConnection.all = [];
  openMicrophone.mockReset();
});

test("muting while the microphone is being changed mutes the new one", async () => {
  const { voice } = await inCall("ana");
  const next = fakeMicrophone();
  const replacing = deferred<void>();
  FakeConnection.all[0].sender.replaceTrack.mockReturnValueOnce(replacing.promise);
  openMicrophone.mockResolvedValueOnce(next);

  const change = voice.setMicrophone("other");
  await settle();
  voice.toggleMute();
  replacing.resolve();
  await change;

  expect(next.enabled).toBe(false);
});

test("Mute controls the new microphone even if a connection refused it", async () => {
  const { voice, mic, report } = await inCall("ana", "bruno");
  const next = fakeMicrophone();
  FakeConnection.all[1].sender.replaceTrack.mockRejectedValueOnce(new Error("no"));
  openMicrophone.mockResolvedValueOnce(next);

  await voice.setMicrophone("other");
  voice.toggleMute();

  expect(FakeConnection.all[0].sender.replaceTrack).toHaveBeenCalled();
  expect(next.enabled).toBe(false);
  expect(mic.stop).toHaveBeenCalled();
  expect(report).toHaveBeenCalledOnce();
});

test("leaving while the microphone is being changed closes both", async () => {
  const { voice, mic } = await inCall("ana");
  const next = fakeMicrophone();
  const replacing = deferred<void>();
  FakeConnection.all[0].sender.replaceTrack.mockReturnValueOnce(replacing.promise);
  openMicrophone.mockResolvedValueOnce(next);

  const change = voice.setMicrophone("other");
  await settle();
  voice.leave();
  replacing.resolve();
  await change;

  expect(mic.stop).toHaveBeenCalled();
  expect(next.stop).toHaveBeenCalled();
});

test("leaving the channel while the microphone opens cancels the entry", async () => {
  const { voice, state } = newVoice();
  const mic = fakeMicrophone();
  const opening = deferred<Microphone>();
  openMicrophone.mockReturnValueOnce(opening.promise);

  const join = voice.join("a", []);
  voice.roomLeft("a");
  opening.resolve(mic);
  await join;

  expect(mic.stop).toHaveBeenCalled();
  expect(state().room).toBeUndefined();
});

test("of two entries in a row, the last one wins", async () => {
  const { voice, state } = newVoice();
  const [first, second] = [fakeMicrophone(), fakeMicrophone()];
  const opening = deferred<Microphone>();
  openMicrophone.mockReturnValueOnce(opening.promise).mockResolvedValueOnce(second);

  const join = voice.join("a", []);
  await voice.join("b", []);
  opening.resolve(first);
  await join;

  expect(first.stop).toHaveBeenCalled();
  expect(second.stop).not.toHaveBeenCalled();
  expect(state().room).toBe("b");
});

test("a late mute from an old session keeps the current connection", async () => {
  const { receive, state } = await inCall("ana");

  await receive({ kind: "v-here", session: "ana-1", muted: false });
  await receive({ kind: "v-mute", session: "old", muted: true });
  await receive({ kind: "v-answer", session: "old", sdp: "theirs" });
  expect(FakeConnection.all[0].close).not.toHaveBeenCalled();
  expect(state().members.ana.muted).toBe(false);

  await receive({ kind: "v-mute", session: "ana-1", muted: true });
  expect(state().members.ana.muted).toBe(true);
});

test("signals it does not understand are ignored", async () => {
  const { voice, report, state } = await inCall();
  const unknown = ['{"kind":1}', '{"kind":"v-join"}', '{"kind":"v-new","session":"x"}'];
  for (const data of ["", "null", "[]", ...unknown]) await voice.receive("a", "ana", data);
  expect(state().members).toEqual({});
  expect(report).not.toHaveBeenCalled();
});

test("a friend talking gets the ring, which stays a moment after they stop", async () => {
  const clock = vi.spyOn(performance, "now").mockReturnValue(1000);
  const { voice } = await inCall("ana", "bia");
  FakeConnection.all[0].audioLevel = 0.3;
  voice.speaking();
  await settle();
  expect(voice.speaking()).toEqual(["ana"]);
  await settle();

  // Levels are read in the background and used on the next call.
  FakeConnection.all[0].audioLevel = 0;
  voice.speaking();
  await settle();
  clock.mockReturnValue(1200);
  expect(voice.speaking()).toEqual(["ana"]);
  await settle();
  clock.mockReturnValue(1400);
  expect(voice.speaking()).toEqual([]);
  clock.mockRestore();
});

test("our own ring follows the microphone, and not while muted", async () => {
  const { voice, mic } = await inCall("ana");
  mic.level = () => 0.05;
  expect(voice.speaking()).toEqual(["me"]);
  vi.spyOn(performance, "now").mockReturnValue(performance.now() + 1000);
  voice.toggleMute();
  expect(voice.speaking()).toEqual([]);
  vi.restoreAllMocks();
});
