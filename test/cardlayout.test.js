import { test } from "node:test";
import assert from "node:assert/strict";
import { groupCards, placeCards, activeTop } from "../web/cardlayout.js";
import { mainCluster } from "../web/pdfmatch.js";

const item = (id, top, bottom = top + 20) => ({ id, box: { top, bottom }, want: top - 10 });

test("comments on the same passage fold behind the first, or behind the active one", () => {
  const items = [item("a", 100), item("b", 110), item("c", 130), item("d", 600)];
  const { g, mini } = groupCards(items, null);
  assert.deepEqual(g, [0, 0, 0, 1]);
  assert.deepEqual([...mini].sort(), ["b", "c"]);
  const on = groupCards(items, "c");
  assert.deepEqual([...on.mini].sort(), ["a", "b"]);
});

test("a long passage only claims comments that start near its start", () => {
  const items = [item("sec", 100, 2000), item("near", 150), item("far", 900)];
  const { g } = groupCards(items, null);
  assert.equal(g[0], g[1]);
  assert.notEqual(g[1], g[2]);
});

test("the draft and comments without text on screen are never folded", () => {
  const items = [item("a", 100), { id: "draft", box: { top: 105, bottom: 120 }, want: 95 }, { id: "x", box: null, want: 0 }];
  items.sort((p, q) => p.want - q.want);
  const { mini } = groupCards(items, null, ["draft"]);
  assert.equal(mini.has("draft"), false);
  assert.equal(mini.has("x"), false);
});

test("the active card stays where it is wanted even when many cards sit above it", () => {
  // 40 tall cards all wanting the top of the document, then the active one at 500.
  const cards = Array.from({ length: 40 }, (_, i) => ({ want: i, h: 200, g: i }));
  cards.push({ want: 490, h: 300, g: 99 }, { want: 495, h: 100, g: 100 });
  const ai = 40;
  const { pos, hidden } = placeCards(cards, { ai, activeAt: 480, floor: 0 });
  assert.equal(pos[ai], 480);
  assert.equal(hidden[ai], false);
  assert.ok(pos[ai + 1] >= 480 + 300);
  assert.ok(hidden.slice(0, 40).some(Boolean));
  // Visible cards never overlap.
  const shown = cards.map((c, i) => [pos[i], pos[i] + c.h, hidden[i]]).filter((x) => !x[2]).sort((p, q) => p[0] - q[0]);
  for (let i = 1; i < shown.length; i++) assert.ok(shown[i][0] >= shown[i - 1][1]);
});

test("the active card is never placed above the floor", () => {
  const { pos } = placeCards([{ want: 0, h: 50, g: 0 }], { ai: 0, activeAt: -30, floor: 40 });
  assert.equal(pos[0], 40);
});

test("without an active card, cards stack down at their passages", () => {
  const { pos, hidden } = placeCards([{ want: 10, h: 50, g: 0 }, { want: 20, h: 30, g: 0 }, { want: 300, h: 30, g: 1 }], { floor: 0 });
  assert.deepEqual(pos, [10, 66, 300]);
  assert.deepEqual(hidden, [false, false, false]);
});

test("the active card follows the view inside its passage and stays on screen", () => {
  const view = { top: 1000, bottom: 1600 };
  // Passage spans the whole view: card centred on the view.
  assert.equal(activeTop({ top: 500, bottom: 3000 }, view, 200, 490), 1200);
  // Passage on screen near the top: card at the passage, clamped into the view.
  assert.equal(activeTop({ top: 1020, bottom: 1040 }, view, 200, 1010), 1000);
  // Passage scrolled away: the card goes with it.
  assert.equal(activeTop({ top: 100, bottom: 120 }, view, 200, 90), 20);
  // No passage: kept in view.
  assert.equal(activeTop(null, view, 200, 0), 1000);
});

const H = () => 800;
const r = (page, y, h = 12) => ({ page, x: 70, y, w: 300, h });

test("a title that also feeds every running head keeps only the title", () => {
  const rects = [r(1, 100), r(1, 125), r(1, 150), r(2, 30), r(3, 30), r(4, 30)];
  assert.deepEqual(mainCluster(rects, H), rects.slice(0, 3));
});

test("a passage across a page break stays whole", () => {
  const rects = [r(3, 740), r(3, 760), r(4, 60), r(4, 80)];
  assert.equal(mainCluster(rects, H).length, 4);
});

test("a caption repeated on a later page keeps the first copy on a tie", () => {
  const rects = [r(8, 300), r(8, 315), r(10, 300), r(10, 315)];
  assert.deepEqual(mainCluster(rects, H), rects.slice(0, 2));
});
