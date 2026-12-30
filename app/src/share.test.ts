import { beforeEach, expect, test, vi } from "vitest";
import { askSignal, isAsk } from "./ask";
import { deferred, fakeStream } from "./fakes";
import { idle, ScreenShare } from "./share";

const getDisplayMedia = vi.fn();
vi.stubGlobal("navigator", { mediaDevices: { getDisplayMedia } });

function newShare() {
  let state = idle;
  const report = vi.fn();
  const share = new ScreenShare(async () => {}, (next) => (state = next), report, () => {});
  return { share, report, state: () => state };
}

beforeEach(() => void getDisplayMedia.mockReset());

test("leaving the channel while the picker is open cancels the capture", async () => {
  const { share, state } = newShare();
  const { media, track } = fakeStream();
  const picking = deferred<MediaStream>();
  getDisplayMedia.mockReturnValueOnce(picking.promise);

  const start = share.start("a", []);
  share.roomLeft("a");
  picking.resolve(media);
  await start;

  expect(track.stop).toHaveBeenCalled();
  expect(state().sharing).toBeUndefined();
});

test("a second click does not open a second picker", async () => {
  const { share, state } = newShare();
  const picking = deferred<MediaStream>();
  getDisplayMedia.mockReturnValueOnce(picking.promise);

  const start = share.start("a", []);
  await share.start("a", []);
  picking.resolve(fakeStream().media);
  await start;

  expect(getDisplayMedia).toHaveBeenCalledOnce();
  expect(state().sharing).toBe("a");
});

test("it can share again after the picker was closed", async () => {
  const { share, report, state } = newShare();
  getDisplayMedia
    .mockRejectedValueOnce(Object.assign(new Error(), { name: "NotAllowedError" }))
    .mockResolvedValueOnce(fakeStream().media);

  await share.start("a", []);
  await share.start("a", []);

  expect(report).not.toHaveBeenCalled();
  expect(state().sharing).toBe("a");
});

test("signals it does not understand are ignored", async () => {
  const { share, report } = newShare();
  for (const data of ["", "null", '{"kind":"live"}', '{"kind":"n-info","v4":true}'])
    await share.receive("a", "ana", "Ana", data);
  expect(report).not.toHaveBeenCalled();
});

test("a share that replaces the one being watched goes on by itself", async () => {
  const sent: { kind: string; share: string }[] = [];
  const share = new ScreenShare(
    async (_room, _to, data) => void sent.push(JSON.parse(data)),
    () => {},
    () => {},
    () => {},
  );
  const live = (id: string, replaces?: string) =>
    share.receive("a", "ana", "Ana", JSON.stringify({ kind: "live", share: id, replaces }));

  await live("one");
  await live("two", "one");
  expect(sent).toEqual([]); // not watching: nothing starts by itself
  share.watch("ana");
  await live("three", "two");
  await live("four");

  expect(sent.map(({ kind, share }) => [kind, share])).toEqual([
    ["watch", "two"],
    ["watch", "three"],
  ]);
});

/** Ana shares her screen in "a"; Bruno only gets what she sends while `link.up`. */
async function anaShares() {
  const link = { up: true };
  let seen = idle;
  const bruno = new ScreenShare(async () => {}, (next) => (seen = next), () => {}, () => {});
  const ana = new ScreenShare(
    async (room, _to, data) => void (link.up && (await bruno.receive(room, "ana", "Ana", data))),
    () => {},
    () => {},
    () => {},
  );
  getDisplayMedia.mockResolvedValueOnce(fakeStream().media);
  link.up = false;
  await ana.start("a", ["bruno"]);
  link.up = true;
  return { ana, bruno, screens: () => seen.screens.map(({ id, status }) => [id, status]) };
}

test("a friend who missed that we are live learns it by asking, or on the next repeat", async () => {
  const asked = await anaShares();
  expect(asked.screens()).toEqual([]);
  asked.ana.friendJoined("a", "bruno"); // what an ask does
  expect(asked.screens()).toEqual([["ana", "offered"]]);

  const waited = await anaShares();
  waited.ana.announceAgain();
  expect(waited.screens()).toEqual([["ana", "offered"]]);
});

test("hearing again that a friend is live does not disturb who is watching", async () => {
  const { ana, bruno, screens } = await anaShares();
  ana.announceAgain();
  bruno.watch("ana");
  ana.announceAgain();
  ana.friendJoined("a", "bruno");
  expect(screens()).toEqual([["ana", "connecting"]]);
});

test("an ask is told apart from the other signals", async () => {
  expect(isAsk(askSignal())).toBe(true);
  for (const data of ["", "null", '{"kind":"live","share":"x"}']) expect(isAsk(data)).toBe(false);
  const { share, report } = newShare(); // what an older app does with it
  await share.receive("a", "ana", "Ana", askSignal());
  expect(report).not.toHaveBeenCalled();
});
