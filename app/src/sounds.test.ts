import { expect, test } from "vitest";
import { Arrivals } from "./sounds";

test("friends already in the channel when we enter make no sound", () => {
  const arrivals = new Arrivals();
  arrivals.setRooms(["a"], 0);
  expect(arrivals.joined("a", "ana", 1_000)).toBe(false);
  expect(arrivals.joined("a", "bob", 60_000)).toBe(true);
});

test("coming back to a channel counts as entering it again", () => {
  const arrivals = new Arrivals();
  arrivals.setRooms(["a"], 0);
  arrivals.setRooms(["a", "b"], 60_000);
  expect(arrivals.joined("a", "ana", 61_000)).toBe(true);
  arrivals.setRooms(["b"], 70_000);
  arrivals.setRooms(["a"], 80_000);
  expect(arrivals.joined("a", "bob", 81_000)).toBe(false);
});

test("a short reconnection makes no sound, a real return does", () => {
  const arrivals = new Arrivals();
  arrivals.setRooms(["a"], 0);
  arrivals.friendLeft("a", "ana", 60_000);
  expect(arrivals.joined("a", "ana", 70_000)).toBe(false);
  expect(arrivals.joined("a", "ana", 120_000)).toBe(true);
});
