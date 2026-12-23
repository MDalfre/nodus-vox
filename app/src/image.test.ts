import { expect, test } from "vitest";
import { fit, MAX_SIDE } from "./image";
import { initialState, Line, MAX_IMAGES, reducer, State } from "./state";

test("big pictures shrink to fit, keeping their shape; small ones stay", () => {
  expect(fit(3840, 2160)).toEqual({ width: MAX_SIDE, height: 1080 });
  expect(fit(1000, 4000)).toEqual({ width: 480, height: MAX_SIDE });
  expect(fit(800, 600)).toEqual({ width: 800, height: 600 });
});

test("a channel keeps its latest pictures and clears older ones", () => {
  let state: State = reducer(initialState, {
    type: "roomJoined",
    room: "a",
    invite: "",
    new: true,
    at: 0,
  });
  for (let i = 0; i < MAX_IMAGES + 2; i++) {
    state = reducer(state, {
      type: "image",
      room: "a",
      id: "ana",
      name: "Ana",
      url: `data:${i}`,
      at: i,
    });
  }
  state = reducer(state, { type: "sentImage", room: "a", url: "data:mine", at: 99 });
  const images = state.rooms[0].lines.map((line: Line) =>
    line.kind === "message" ? line.image : undefined,
  );
  expect(images.filter((image) => image === null)).toHaveLength(3);
  expect(images.slice(0, 3)).toEqual([null, null, null]);
  expect(images[images.length - 1]).toBe("data:mine");
});
