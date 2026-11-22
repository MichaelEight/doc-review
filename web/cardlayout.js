// Where the margin cards go. Pure functions over measured numbers, so the rules can be tested
// without a browser. All positions are in margin coordinates (px from the margin's top).

// How far below a passage a comment may start and still count as "on the same passage".
export const NEAR = 24;
// A long passage only claims comments that start close to its own start, so one comment on a whole
// section does not fold every comment inside it.
export const REACH = 120;

// Groups comments on the same passage. items: [{ id, box: {top, bottom} | null, want }], sorted by
// `want`. Returns the group index per item and which ids are folded ("mini"): in each group one card
// is shown in full, the active one if the group has it, else the first. Items without a box (the
// draft, text not on screen) are groups of their own. `keep` ids are never folded.
export function groupCards(items, active, keep = []) {
  const g = new Array(items.length);
  let n = -1;
  let end = -Infinity;
  items.forEach((x, i) => {
    if (!x.box || x.want > end || keep.includes(x.id)) {
      n++;
      end = -Infinity;
    }
    g[i] = n;
    end = x.box && !keep.includes(x.id) ? Math.max(end, Math.min(x.box.bottom, x.box.top + REACH) + NEAR) : -Infinity;
  });
  const lead = new Map();
  items.forEach((x, i) => {
    if (!lead.has(g[i]) || x.id === active) lead.set(g[i], x.id);
  });
  const mini = new Set(items.filter((x, i) => lead.get(g[i]) !== x.id && !keep.includes(x.id)).map((x) => x.id));
  return { g, mini };
}

// Positions for cards sorted by `want`: [{ want, h, g }]. With an active card (index `ai`, wanted
// at `activeAt`), that card is placed first and never moves for the others: the rest stack below
// and above it. Cards that end up above `floor` do not fit and are reported hidden. Without an
// active card, cards stack downwards from `floor`, each at its passage when there is room.
export function placeCards(cards, { ai = -1, activeAt = 0, floor = 0, gap = 10, groupGap = 6 } = {}) {
  const pos = new Array(cards.length);
  const gapAfter = (i) => (cards[i + 1] && cards[i + 1].g === cards[i].g ? groupGap : gap);
  if (ai >= 0) {
    pos[ai] = Math.max(floor, activeAt);
    for (let i = ai + 1; i < cards.length; i++) pos[i] = Math.max(cards[i].want, pos[i - 1] + cards[i - 1].h + gapAfter(i - 1));
    for (let i = ai - 1; i >= 0; i--) pos[i] = Math.min(cards[i].want, pos[i + 1] - cards[i].h - gapAfter(i));
  } else {
    for (let i = 0; i < cards.length; i++) pos[i] = Math.max(cards[i].want, i ? pos[i - 1] + cards[i - 1].h + gapAfter(i - 1) : floor);
  }
  return { pos, hidden: pos.map((p) => p < floor) };
}

// Where the active card's top goes. box: its passage (margin coords) or null; view: the visible
// band {top, bottom}; h: card height; want: fallback. The card follows the middle of the view while
// that is inside the passage and stops at the passage's first or last line. While the passage is on
// screen the card is kept fully on screen; once it has scrolled away the card goes with it.
export function activeTop(box, view, h, want) {
  let p = want;
  if (box) {
    const mid = (view.top + view.bottom) / 2;
    p = Math.min(Math.max(mid, box.top), box.bottom) - h / 2;
  }
  const seen = !box || (box.bottom > view.top && box.top < view.bottom);
  if (seen) p = h >= view.bottom - view.top ? view.top : Math.min(Math.max(p, view.top), view.bottom - h);
  return p;
}
