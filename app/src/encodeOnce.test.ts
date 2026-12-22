import { expect, test, vi } from "vitest";
import { Frame, layerFor, pack, Reassembler, ViewerFeed } from "./encodeOnce";

/** Frames in the encoder's order: a key frame, then layers 2 1 2 0 2 1 2 0 ... */
function frames(count: number, size = 10): Frame[] {
  const out: Frame[] = [];
  let last = [1, 1, 1];
  for (let seq = 1; seq <= count; seq++) {
    const key = seq === 1;
    const layer = key ? 0 : [0, 2, 1, 2][(seq - 1) % 4];
    const ref = key ? seq : layer === 2 ? Math.max(last[0], last[1]) : last[0];
    if (key) last = [seq, seq, seq];
    else last[layer] = seq;
    out.push({ seq, key, layer, ref, timestamp: seq * 1000, data: new Uint8Array(size).fill(seq) });
  }
  return out;
}

function receiver() {
  const decoded: number[] = [];
  const needKey = vi.fn();
  let now = 0;
  const assembler = new Reassembler((f) => decoded.push(f.seq), needKey, () => now);
  const give = (...list: Frame[]) => list.forEach((f) => pack(f).forEach((p) => assembler.piece(p)));
  return { decoded, needKey, assembler, give, wait: (ms: number) => (now += ms) };
}

test("a large frame is split and put back together, in any order", () => {
  const big = { ...frames(1)[0], data: new Uint8Array(50_000).map((_, i) => i % 251) };
  const parts = pack(big);
  expect(parts.length).toBeGreaterThan(1);
  const got: Frame[] = [];
  const assembler = new Reassembler((f) => got.push(f), () => {});
  [...parts].reverse().forEach((p) => assembler.piece(p));
  expect(got).toHaveLength(1);
  expect(got[0].data).toEqual(big.data);
});

test("losing an upper-layer frame costs only that frame", () => {
  const { decoded, needKey, give } = receiver();
  const all = frames(9);
  give(...all.filter((f) => f.seq !== 3)); // seq 3 is layer 1; seq 4 (layer 2) builds on it
  expect(decoded).toEqual([1, 2, 5, 6, 7, 8, 9]);
  expect(needKey).not.toHaveBeenCalled();
});

test("losing a layer 0 frame stops until a key frame, and asks for one", () => {
  const { decoded, needKey, give } = receiver();
  const all = frames(9);
  give(...all.filter((f) => f.seq !== 5)); // seq 5 is layer 0: 6..9 all build on it
  expect(decoded).toEqual([1, 2, 3, 4]);
  expect(needKey).toHaveBeenCalled();
  give({ ...all[0], seq: 10, ref: 10, data: new Uint8Array(4) });
  expect(decoded).toEqual([1, 2, 3, 4, 10]);
});

test("newer frames that do not need a half-arrived one go ahead of it", () => {
  const { decoded, give, assembler } = receiver();
  const all = frames(5);
  give(all[0]);
  const [first, ...rest] = pack({ ...all[2], data: new Uint8Array(40_000) });
  assembler.piece(first);
  give(all[3], all[4]); // 4 waits for 3; 5 (layer 0) only needs 1
  expect(decoded).toEqual([1, 5]);
  rest.forEach((p) => assembler.piece(p));
  expect(decoded).toEqual([1, 5]); // 3 and 4 came too late
});

test("a frame waits for the one it needs if that one is still arriving", () => {
  const { decoded, give, assembler } = receiver();
  const all = frames(4);
  give(all[0]);
  const [first, ...rest] = pack({ ...all[2], data: new Uint8Array(40_000) });
  assembler.piece(first);
  give(all[3]); // seq 4 builds on seq 3, which is half there
  expect(decoded).toEqual([1]);
  rest.forEach((p) => assembler.piece(p));
  expect(decoded).toEqual([1, 3, 4]);
});

test("a frame that never completes is given up after a while", () => {
  const { decoded, give, assembler, wait } = receiver();
  const all = frames(6);
  give(all[0]);
  assembler.piece(pack({ ...all[2], data: new Uint8Array(40_000) })[0]);
  give(all[3]); // builds on the half frame 3: waits
  expect(decoded).toEqual([1]);
  wait(1000);
  assembler.tick();
  // 3 never completes, so 4 is dropped; 5 (layer 0) and 6 (layer 2) build on 1 and 5.
  give(all[4], all[5]);
  expect(decoded).toEqual([1, 5, 6]);
});

test("old frames are skipped once a newer key frame is complete", () => {
  const { decoded, give } = receiver();
  const all = frames(4);
  give(all[1], all[2]); // no key frame yet: nothing to build on
  give({ ...all[0], seq: 5, ref: 5 });
  expect(decoded).toEqual([5]);
});

test("the busier a friend's connection, the fewer layers they get", () => {
  expect(layerFor(0)).toBe(2);
  expect(layerFor(150_000)).toBe(1);
  expect(layerFor(400_000)).toBe(0);
  expect(layerFor(1_000_000)).toBe(-1);
});

function fakeChannel() {
  return {
    readyState: "open",
    bufferedAmount: 0,
    binaryType: "",
    sent: [] as unknown[],
    send(data: unknown) {
      this.sent.push(data);
    },
    close() {},
    onopen: null,
    onmessage: null,
  };
}

test("a friend who falls behind gets only what they can still decode", () => {
  const channel = fakeChannel();
  const needKey = vi.fn();
  const feed = new ViewerFeed(channel as unknown as RTCDataChannel, () => "avc1", needKey);
  const all = frames(9);
  const seqs = () =>
    channel.sent.flatMap((d) => (d instanceof ArrayBuffer ? [new DataView(d).getUint32(4)] : []));

  feed.push(all[1]); // before any key frame: useless
  expect(seqs()).toEqual([]);
  expect(needKey).toHaveBeenCalled();

  feed.push(all[0]);
  feed.push(all[1]);
  channel.bufferedAmount = 150_000; // layer 1 at most
  feed.push(all[2]);
  feed.push(all[3]); // layer 2: left out
  channel.bufferedAmount = 0;
  feed.push(all[4]);
  expect(seqs()).toEqual([1, 2, 3, 5]);
  expect(feed.dropped).toBe(2);
});
