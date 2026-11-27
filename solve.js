// A faster drop-in for makefun-diff 1.0.0: run(input) returns make.fun's own
// patch of { old, new }, a string, exactly as the reference does, for every
// input. Same rule, quicker route: lines are cut after every "\n" (a "\r" is
// part of its line, a last line with no "\n" is a line too); the common prefix
// of lines is kept, then the common suffix of the lines left; between them
// Myers's greedy search keeps on each diagonal the path reaching furthest
// into the old text, taking the deletion when a deletion and an insertion
// reach the same point, never moving past either text's end, pruning no edge
// diagonal, and following every run of equal lines as far as it goes; the
// first path to reach both ends is the script. The patch is then written the
// reference's way: "makefun-diff/1 old=N new=M hunks=H deleted=D inserted=I",
// hunks of "@ os ol ns nl" with up to 3 kept lines before and after each
// change run, runs at most 6 kept lines apart sharing a hunk, deletions
// before insertions in a run, a line with no newline written with one and
// followed by "%", identical texts the first line alone.
//
// Speed comes from doing the same search without the reference's per-step
// objects: lines are hashed to small ids once per case (equal lines share an
// id, so id equality is line equality), the search keeps its furthest points
// in flat Int32Array rows, one row per edit depth, and the script is read
// back by replaying the very same choice at each step, guards included.
// Nothing is kept from one case to the next: every run call builds its own
// tables and drops them.

/** The patch's first word. */
const FORMAT = 'makefun-diff/1';

/** The kept lines a hunk shows before and after each change run. */
const CONTEXT = 3;

/** Run kinds: a kept, a deleted, an inserted line. */
const KEEP = 0;
const DELETE = 1;
const INSERT = 2;

/** A text's lines, each with its "\n" (the last one without, when the text does not end in one). */
function tokenize(text) {
  const lines = [];
  let start = 0;
  for (;;) {
    const i = text.indexOf('\n', start);
    if (i === -1) break;
    lines.push(text.slice(start, i + 1));
    start = i + 1;
  }
  if (start < text.length) lines.push(text.slice(start));
  return lines;
}

/** The runs of the edit script of a into b: [[kind, count], ...], in order, merged. */
function editRuns(a, b) {
  const N = a.length;
  const M = b.length;
  if (N === 0 && M === 0) return [];

  // trace[d] holds the furthest old-lines-consumed x on each diagonal k of
  // depth d, at index k + d, stored as x + 1 (0 where no path reached that
  // diagonal). A row is zero-filled, so nothing needs marking: a diagonal
  // a path never reached simply stays 0. Rows are Uint16 when the texts
  // are short enough for x + 1 to fit (the generator draws at most 40,000
  // lines), Int32 otherwise. Row d starts at d = 0 with the snake from
  // (0, 0); each deeper row is built from the one before.
  //   The forward pass needs no tie-break: the furthest point on a
  // diagonal is the larger of the two candidates (a deletion's xDown + 1,
  // an insertion's xRight), whichever way a tie falls, so it is a max.
  // The deletion-on-a-tie rule only decides which path the script takes,
  // and that is replayed, guards included, when the script is read back.
  const Row = N <= 65000 && M <= 65000 ? Uint16Array : Int32Array;
  const trace = [];
  let cur = new Row(1);
  let x = 0;
  let y = 0;
  while (x < N && a[x] === b[y]) {
    x++;
    y++;
  }
  cur[0] = x + 1;
  trace.push(cur);
  let D = 0;
  let K = 0;
  if (x !== N || y !== M) {
    outer: for (let d = 1; ; d++) {
      const prev = trace[d - 1];
      cur = new Row(2 * d + 1);
      const edge = 2 * d - 2;
      for (let j = 0; j <= 2 * d; j += 2) {
        const k = j - d;
        // The deletion's path comes from diagonal k - 1, the insertion's
        // from k + 1, both at depth d - 1; the edges have only one of them.
        const pDown = j >= 2 ? prev[j - 2] : 0;
        const pRight = j <= edge ? prev[j] : 0;
        // A move past the end of either text is no candidate: a deletion
        // needs xDown < N, an insertion xRight - k <= M.
        let x = -1;
        if (pDown !== 0 && pDown <= N) x = pDown;
        if (pRight !== 0 && pRight - k <= M + 1) {
          const ix = pRight - 1;
          if (ix > x) x = ix;
        }
        if (x < 0) continue;
        y = x - k;
        // Follow every run of equal lines as far as it goes. One bound
        // check is enough: y only runs past M while x is still a number,
        // and then b[y] is undefined, which no line equals.
        while (x < N && a[x] === b[y]) {
          x++;
          y++;
        }
        cur[j] = x + 1;
        if (x === N && y === M) {
          D = d;
          K = k;
          trace.push(cur);
          break outer;
        }
      }
      trace.push(cur);
    }
  }

  // Read the script back: from the end, replay the same choice at each
  // depth, guards included, so the path is the search's own. Between the
  // d-th edit and the snake that followed it, every line is kept. The
  // choice is the reference's: the candidate further into the old text,
  // the deletion when both reach one point.
  const rev = [];
  x = trace[D][K + D] - 1;
  y = x - K;
  let k = K;
  for (let d = D; d >= 1; d--) {
    const prev = trace[d - 1];
    const j = k + d;
    const pDown = j >= 2 ? prev[j - 2] : 0;
    const pRight = j <= 2 * d - 2 ? prev[j] : 0;
    const xDown = pDown === 0 ? -1 : pDown - 1;
    const xRight = pRight === 0 ? -1 : pRight - 1;
    const canRemove = xDown >= 0 && xDown < N;
    const canAdd = xRight >= 0 && xRight - k <= M;
    const byDeletion = canRemove ? xDown : -2;
    const byInsertion = canAdd ? xRight - 1 : -2;
    const isDel = byDeletion >= byInsertion;
    const x0 = isDel ? xDown + 1 : xRight;
    const y0 = x0 - k;
    const keep = x - x0;
    if (keep > 0) rev.push([KEEP, keep]);
    rev.push([isDel ? DELETE : INSERT, 1]);
    x = isDel ? x0 - 1 : x0;
    y = isDel ? y0 : y0 - 1;
    k = isDel ? k - 1 : k + 1;
  }
  if (x > 0) rev.push([KEEP, x]);

  // Forward order, neighbours of one kind joined.
  const runs = [];
  for (let i = rev.length - 1; i >= 0; i--) {
    const r = rev[i];
    const last = runs[runs.length - 1];
    if (last !== undefined && last[0] === r[0]) last[1] += r[1];
    else runs.push([r[0], r[1]]);
  }
  return runs;
}

/** A line as the patch writes it: its op, the line, a newline, and "%" on a line of its own when it had none. */
function written(op, line) {
  return line.endsWith('\n') ? op + line : op + line + '\n%\n';
}

/** make.fun's own patch of input.old into input.new, as one string. */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  const aLines = tokenize(input.old);
  const bLines = tokenize(input.new);
  const n = aLines.length;
  const m = bLines.length;

  // One id per distinct line, shared by both texts, so id equality is
  // line equality and the search compares integers.
  const ids = new Map();
  let nextId = 0;
  const a = new Int32Array(n);
  for (let i = 0; i < n; i++) {
    const s = aLines[i];
    let id = ids.get(s);
    if (id === undefined) {
      id = nextId++;
      ids.set(s, id);
    }
    a[i] = id;
  }
  const b = new Int32Array(m);
  for (let i = 0; i < m; i++) {
    const s = bLines[i];
    let id = ids.get(s);
    if (id === undefined) {
      id = nextId++;
      ids.set(s, id);
    }
    b[i] = id;
  }

  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && a[n - 1 - suffix] === b[m - 1 - suffix]) suffix++;
  const middle = editRuns(a.subarray(prefix, n - suffix), b.subarray(prefix, m - suffix));

  const runs = [];
  const pushRun = (kind, count) => {
    if (count <= 0) return;
    const last = runs[runs.length - 1];
    if (last !== undefined && last[0] === kind) last[1] += count;
    else runs.push([kind, count]);
  };
  pushRun(KEEP, prefix);
  for (let i = 0; i < middle.length; i++) pushRun(middle[i][0], middle[i][1]);
  pushRun(KEEP, suffix);

  // The change runs: each a stretch of deletions and insertions between two kept lines, at old line o and new line p.
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (let i = 0; i < runs.length; i++) {
    const kind = runs[i][0];
    const count = runs[i][1];
    if (kind === KEEP) {
      o += count;
      p += count;
      continue;
    }
    let c = changes[changes.length - 1];
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (kind === DELETE) {
      c.dels += count;
      o += count;
      deleted += count;
    } else {
      c.ins += count;
      p += count;
      inserted += count;
    }
  }

  // The hunks: change runs at most 2 * CONTEXT kept lines apart share one.
  const hunks = [];
  for (let i = 0; i < changes.length; i++) {
    const c = changes[i];
    const h = hunks[hunks.length - 1];
    const prev = h !== undefined ? h[h.length - 1] : undefined;
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 2 * CONTEXT) h.push(c);
    else hunks.push([c]);
  }
  const out = [`${FORMAT} old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (let hi = 0; hi < hunks.length; hi++) {
    const h = hunks[hi];
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = Math.max(0, first.o - CONTEXT);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(CONTEXT, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (let ci = 0; ci < h.length; ci++) {
      const c = h[ci];
      for (; at < c.o; at++) out.push(written('=', aLines[at]));
      for (let i = 0; i < c.dels; i++) out.push(written('-', aLines[c.o + i]));
      for (let i = 0; i < c.ins; i++) out.push(written('+', bLines[c.p + i]));
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) out.push(written('=', aLines[at]));
  }
  return out.join('');
}
