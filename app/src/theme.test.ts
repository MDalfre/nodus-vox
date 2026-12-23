import { expect, test } from "vitest";
import { dayLabel } from "./Lines";
import { previewSize } from "./preview";
import { initialState, reducer } from "./state";

test("a preview fits in 640 × 360, keeping the screen's shape", () => {
  expect(previewSize(1280, 720)).toEqual({ width: 640, height: 360 });
  expect(previewSize(2560, 1080)).toEqual({ width: 640, height: 270 });
  expect(previewSize(1080, 1920)).toEqual({ width: 203, height: 360 });
  expect(previewSize(320, 200)).toEqual({ width: 320, height: 200 });
});

test("days read as Today, Yesterday, then the date", () => {
  const now = new Date(2026, 11, 23, 10, 0).getTime();
  expect(dayLabel(new Date(2026, 11, 23, 0, 5).getTime(), now)).toBe("Today");
  expect(dayLabel(new Date(2026, 11, 22, 23, 59).getTime(), now)).toBe("Yesterday");
  expect(dayLabel(new Date(2026, 11, 20, 12, 0).getTime(), now)).not.toMatch(/Today|Yesterday/);
});

test("the latest preview of each friend's screen is kept", () => {
  let state = reducer(initialState, {
    type: "screenPreview",
    room: "a",
    id: "ana",
    url: "data:1",
    at: 0,
  });
  state = reducer(state, { type: "screenPreview", room: "a", id: "ana", url: "data:2", at: 1 });
  expect(state.previews).toEqual({ ana: "data:2" });
});
