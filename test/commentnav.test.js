import { test } from "node:test";
import assert from "node:assert/strict";
import { commentOrder, jumpTarget } from "../web/commentnav.js";

const items = [{ id: "c", start: 30 }, { id: "gone", start: null }, { id: "a", start: 10 }, { id: "b", start: 20 }];

test("comments run in document order, with detached ones last", () => {
  assert.deepEqual(commentOrder(items).map((x) => x.id), ["a", "b", "c", "gone"]);
});

test("stepping from a comment moves one along and wraps at both ends", () => {
  assert.equal(jumpTarget(items, "a", 1), "b");
  assert.equal(jumpTarget(items, "b", -1), "a");
  assert.equal(jumpTarget(items, "gone", 1), "a");
  assert.equal(jumpTarget(items, "a", -1), "gone");
});

test("with nothing active the step starts from the view", () => {
  assert.equal(jumpTarget(items, null, 1, 15), "b");
  assert.equal(jumpTarget(items, null, -1, 15), "a");
  assert.equal(jumpTarget(items, "draft", 1, 25), "c");
  // Past the last comment going forward, before the first going back: wrap.
  assert.equal(jumpTarget(items, null, 1, 99), "a");
  assert.equal(jumpTarget(items, null, -1, 0), "gone");
  assert.equal(jumpTarget([], null, 1), null);
});

test("resolving moves on to the next comment still open, wrapping round", async () => {
  const { nextOpen } = await import("../web/commentnav.js");
  const list = [{ id: "a", start: 10, open: true }, { id: "b", start: 20, open: false }, { id: "c", start: 30, open: true }, { id: "gone", start: null, open: true }];
  assert.equal(nextOpen(list, "a"), "c");
  assert.equal(nextOpen(list, "c"), "gone");
  assert.equal(nextOpen(list, "gone"), "a");
  assert.equal(nextOpen([{ id: "a", start: 1, open: true }], "a"), null);
});
