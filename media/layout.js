// Column layout for the diagram. Shared by the webview (window.DBLayout) and test.js (require).
// Referenced tables go left, tables that point at them go to the right; unlinked tables sit in the last columns.
(function (exports) {
  const GAP_X = 120, GAP_Y = 40, MAX_H = 1600; // ponytail: fixed spacing; tune here

  // sizes: { [table]: { w, h } }  ->  { [table]: { x, y } }
  exports.layout = function (tables, edges, sizes) {
    const names = tables.map(t => t.name), parents = {}, kids = {};
    for (const n of names) { parents[n] = []; kids[n] = []; }
    for (const e of edges) if (e.from !== e.to && parents[e.from] && kids[e.to]) { parents[e.from].push(e.to); kids[e.to].push(e.from); }

    // rank = longest chain of references above a table (cycles are cut where they're found)
    const rank = {}, onPath = new Set();
    const rankOf = n => {
      if (n in rank) return rank[n];
      if (onPath.has(n)) return 0;
      onPath.add(n);
      const r = parents[n].reduce((max, p) => Math.max(max, rankOf(p) + 1), 0);
      onPath.delete(n);
      return (rank[n] = r);
    };
    const linked = names.filter(n => parents[n].length || kids[n].length);
    linked.forEach(rankOf);
    const top = linked.reduce((max, n) => Math.max(max, rank[n]), -1);
    for (const n of names) if (!(n in rank)) rank[n] = top + 1;

    const cols = [];
    for (const n of names) (cols[rank[n]] = cols[rank[n]] || []).push(n);

    // Order each column by the average position of its neighbours, a few sweeps each way, to untangle lines.
    const at = {};
    const index = () => cols.forEach(c => c && c.forEach((n, i) => (at[n] = i)));
    const avg = ns => (ns.length ? ns.reduce((s, n) => s + at[n], 0) / ns.length : Infinity);
    index();
    for (let pass = 0; pass < 4; pass++) {
      const order = pass % 2 ? [...cols.keys()].reverse() : [...cols.keys()];
      for (const r of order) {
        if (!cols[r] || r > top) continue;
        const key = {};
        for (const n of cols[r]) { const a = avg([...parents[n], ...kids[n]]); key[n] = a === Infinity ? at[n] : a; }
        cols[r].sort((a, b) => key[a] - key[b]);
        index();
      }
    }

    // Place columns left to right; a column taller than MAX_H wraps into another column.
    const pos = {};
    let x = 0;
    for (const c of cols) {
      if (!c) continue;
      let y = 0, w = 0;
      for (const n of c) {
        const s = sizes[n] || { w: 200, h: 100 };
        if (y && y + s.h > MAX_H) { x += w + GAP_X / 2; y = 0; w = 0; }
        pos[n] = { x, y };
        y += s.h + GAP_Y;
        w = Math.max(w, s.w);
      }
      x += w + GAP_X;
    }
    return pos;
  };

  // Right-angled path from s to t ({ x, y } on card edges; dir 1 = heading right) that stays clear of `boxes`
  // ({ x1, y1, x2, y2 }, the other tables plus a margin). A line passing behind a table looks like it belongs to it.
  // lane(x) nudges a vertical so lines sharing a gap don't sit on top of each other.
  exports.route = function (s, t, dir, boxes, lane = x => x) {
    const freeH = (y, xa, xb) => boxes.every(r => y <= r.y1 || y >= r.y2 || Math.max(xa, xb) <= r.x1 || Math.min(xa, xb) >= r.x2);
    const freeV = (x, ya, yb) => boxes.every(r => x <= r.x1 || x >= r.x2 || Math.max(ya, yb) <= r.y1 || Math.min(ya, yb) >= r.y2);
    const mid = lane((s.x + t.x) / 2), direct = `M${s.x},${s.y} H${mid} V${t.y} H${t.x}`;
    if (freeH(s.y, s.x, mid) && freeV(mid, s.y, t.y) && freeH(t.y, mid, t.x)) return direct;
    // Tables in between: step out beside the source, cross on the clear horizontal nearest the middle, step in beside the target.
    // ponytail: candidates are just above/below the tables in the way; O(edges x tables²) worst case, fine for hundreds of tables.
    const x1 = lane(s.x + dir * 24), x2 = lane(t.x - dir * 24), want = (s.y + t.y) / 2, ys = [s.y, t.y];
    for (const r of boxes) if (r.x2 > Math.min(x1, x2) && r.x1 < Math.max(x1, x2)) ys.push(r.y1 - 4, r.y2 + 4);
    const y = ys.sort((p, q) => Math.abs(p - want) - Math.abs(q - want)).find(y => freeH(y, x1, x2) && freeV(x1, s.y, y) && freeV(x2, y, t.y));
    return y == null ? direct : `M${s.x},${s.y} H${x1} V${y} H${x2} V${t.y} H${t.x}`;
  };
})(typeof module === 'object' ? module.exports : (window.DBLayout = {}));
