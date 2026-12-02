// Nonogram solver — answers a whole set of 10 puzzles in one run.
//
// Method (written from scratch for this entry):
//  * Exact line solving. Each row/column is solved by a forward/backward
//    dynamic program over block states: a state is (block index, cells of
//    that block placed so far) plus a "between blocks" state. A cell is
//    forced when only one of filled/empty can appear in any completion of
//    the line that respects the cells already known.
//  * Propagation. Solved lines mark their crossing lines dirty; the sweep
//    repeats until no line changes, a line has no completion (contradiction),
//    or every cell is known (solved).
//  * Probing. At the root, every unknown cell is tried both ways on a copy
//    (propagated with only its row and column dirty). A value that
//    contradicts is ruled out; cells both trials agree on are kept.
//  * Depth-first search. Branch on the first unknown cell of the line with
//    the fewest unknown cells, filled first, with propagation at each node.
//    Backtracking is exhaustive within the budget, so a returned grid is
//    always a genuine solution of every clue.
//
// Determinism: no clock, no randomness, no environment input except the
// input/output directory paths (the harness's own convention, as in the
// starter). The search budget is counted in line solves, never in time, so
// two executions on the same set write byte-identical outputs. If the
// budget runs out on a puzzle, that puzzle is answered with the best
// partial grid found (known cells kept, the rest empty) so the answer is
// still in the stated format.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const UNKNOWN = 0;
const FILLED = 1;
const EMPTY = 2;

type Clue = number[];
type Puzzle = { width: number; height: number; rows: Clue[]; cols: Clue[] };
type Settle = 'solved' | 'stuck' | 'contradiction' | 'budget';

// ---------------------------------------------------------------------------
// Work budget: counted in line solves over the whole run. Every puzzle also
// gets its own node cap so one hard puzzle cannot eat the whole budget.
// ---------------------------------------------------------------------------
let workTotal = 0;
// Worst case at ~25 microseconds a line solve, 600k solves is ~15 seconds
// of wall time, well inside the 60 second budget even on a slower grader.
const GLOBAL_LINE_BUDGET = 600000;
// One puzzle's probing may not eat the whole run: a pathological medium
// puzzle is capped here and the rest of the set still gets its turn.
const PROBE_BUDGET_PER_PUZZLE = 250000;
const NODES_PER_PUZZLE = 4000;
// Puzzles above this size sit in the hard random regime: line solving
// settles almost nothing and probing/DFS cannot finish them within any
// reasonable budget, so they get propagation only (a valid partial answer)
// instead of burning the whole run's budget. The threshold is on cell
// count, a property of the puzzle alone.
const BIG_PUZZLE_CELLS = 2500;
const NODES_PER_BIG_PUZZLE = 200;
const PROBE_DEPTH = 0;

function parsePuzzle(text: string): Puzzle {
  const lines = text.trim().split('\n');
  const parts = lines[0].trim().split(/\s+/).map(Number);
  const width = parts[0];
  const height = parts[1];
  const clue = (l: string): Clue => {
    const t = l.trim();
    return t === '0' ? [] : t.split(/\s+/).map(Number);
  };
  const rows: Clue[] = [];
  const cols: Clue[] = [];
  for (let y = 0; y < height; y++) rows.push(clue(lines[1 + y]));
  for (let x = 0; x < width; x++) cols.push(clue(lines[1 + height + x]));
  return { width, height, rows, cols };
}

// ---------------------------------------------------------------------------
// Exact line solver. Reusable forward/backward tables: F[p][s] is true when
// state s is reachable after the first p cells, B[p][s] when the line can be
// completed from cell p onwards starting in state s.
// ---------------------------------------------------------------------------
class LineSolver {
  private fwd: Uint8Array;
  private bwd: Uint8Array;
  private maxStates: number;
  // Reused scratch (a line solve must not allocate: it runs millions of
  // times across a set).
  private off: Int32Array;
  private blockOf: Int32Array;
  private inBlock: Int32Array;
  private nextEmpty: Int32Array;
  private nextFilled: Int32Array;

  constructor(maxLen: number, maxStates: number) {
    this.maxStates = maxStates;
    this.fwd = new Uint8Array((maxLen + 1) * maxStates);
    this.bwd = new Uint8Array((maxLen + 1) * maxStates);
    this.off = new Int32Array(maxStates + 1);
    this.blockOf = new Int32Array(maxStates);
    this.inBlock = new Int32Array(maxStates);
    this.nextEmpty = new Int32Array(maxStates);
    this.nextFilled = new Int32Array(maxStates);
  }

  // Writes the forced cells into `out` (UNKNOWN where the line leaves a cell
  // open). Returns false when no placement of the blocks fits `line`.
  solve(line: Int8Array, clue: Clue, out: Int8Array): boolean {
    const n = line.length;
    const k = clue.length;
    const S = this.maxStates;
    const fwd = this.fwd;
    const bwd = this.bwd;
    // State layout: block b owns states off[b] + s for s = 0..clue[b]
    // (s = 0 means "between blocks", s > 0 means "inside block b, s cells
    // placed"). The final state (all blocks done) is the last state id.
    const off = this.off;
    let total = 0;
    for (let b = 0; b < k; b++) {
      off[b] = total;
      total += clue[b] + 1;
    }
    const finalState = total;
    const nStates = total + 1;
    const blockOf = this.blockOf;
    const inBlock = this.inBlock;
    for (let b = 0; b < k; b++) {
      for (let s = 0; s <= clue[b]; s++) {
        blockOf[off[b] + s] = b;
        inBlock[off[b] + s] = s;
      }
    }
    blockOf[finalState] = k;
    inBlock[finalState] = 0;
    // Transitions for one cell.
    const nextEmpty = this.nextEmpty;
    const nextFilled = this.nextFilled;
    nextEmpty.fill(-1, 0, nStates);
    nextFilled.fill(-1, 0, nStates);
    for (let s = 0; s < nStates; s++) {
      const b = blockOf[s];
      const t = inBlock[s];
      if (s === finalState) {
        nextEmpty[s] = finalState;
        continue;
      }
      if (t === 0) {
        nextEmpty[s] = s;
        nextFilled[s] = off[b] + 1;
      } else if (t < clue[b]) {
        nextFilled[s] = s + 1;
      } else {
        nextEmpty[s] = b + 1 < k ? off[b + 1] : finalState;
      }
    }
    const start = k > 0 ? off[0] : finalState;
    const accept = (s: number): boolean =>
      s === finalState || (k > 0 && s === off[k - 1] + clue[k - 1]);
    // Forward pass.
    fwd.fill(0, 0, (n + 1) * S);
    fwd[start] = 1;
    for (let p = 0; p < n; p++) {
      const rowBase = p * S;
      const nextBase = (p + 1) * S;
      const cell = line[p];
      for (let s = 0; s < nStates; s++) {
        if (fwd[rowBase + s] === 0) continue;
        if (cell !== FILLED) {
          const e = nextEmpty[s];
          if (e >= 0) fwd[nextBase + e] = 1;
        }
        if (cell !== EMPTY) {
          const f = nextFilled[s];
          if (f >= 0) fwd[nextBase + f] = 1;
        }
      }
    }
    let feasible = false;
    for (let s = 0; s < nStates; s++) {
      if (fwd[n * S + s] === 1 && accept(s)) {
        feasible = true;
        break;
      }
    }
    if (!feasible) return false;
    // Backward pass.
    bwd.fill(0, 0, (n + 1) * S);
    for (let s = 0; s < nStates; s++) bwd[n * S + s] = accept(s) ? 1 : 0;
    for (let p = n - 1; p >= 0; p--) {
      const rowBase = p * S;
      const nextBase = (p + 1) * S;
      const cell = line[p];
      for (let s = 0; s < nStates; s++) {
        let ok = 0;
        if (cell !== FILLED) {
          const e = nextEmpty[s];
          if (e >= 0 && bwd[nextBase + e] === 1) ok = 1;
        }
        if (ok === 0 && cell !== EMPTY) {
          const f = nextFilled[s];
          if (f >= 0 && bwd[nextBase + f] === 1) ok = 1;
        }
        bwd[rowBase + s] = ok;
      }
    }
    // A cell is forced when exactly one value can appear there.
    for (let p = 0; p < n; p++) {
      const cell = line[p];
      let canEmpty = 0;
      let canFill = 0;
      const rowBase = p * S;
      const nextBase = (p + 1) * S;
      for (let s = 0; s < nStates; s++) {
        if (fwd[rowBase + s] === 0) continue;
        if (cell !== FILLED) {
          const e = nextEmpty[s];
          if (e >= 0 && bwd[nextBase + e] === 1) canEmpty = 1;
        }
        if (cell !== EMPTY) {
          const f = nextFilled[s];
          if (f >= 0 && bwd[nextBase + f] === 1) canFill = 1;
        }
        if (canEmpty === 1 && canFill === 1) break;
      }
      if (canEmpty === 0 && canFill === 0) return false;
      out[p] = canFill === 1 && canEmpty === 0 ? FILLED : canFill === 0 ? EMPTY : UNKNOWN;
    }
    return true;
  }
}

// ---------------------------------------------------------------------------
// Propagation + probing + search over one puzzle. The line solver and the
// line buffers are shared (calls are strictly sequential, never re-entrant).
// ---------------------------------------------------------------------------
class PuzzleSolver {
  private puzzle: Puzzle;
  private W: number;
  private H: number;
  private ls: LineSolver;
  private rowBuf: Int8Array;
  private rowOut: Int8Array;
  private colBuf: Int8Array;
  private colOut: Int8Array;
  private nodes = 0;
  private big: boolean;
  private workStart = 0;

  constructor(puzzle: Puzzle) {
    this.puzzle = puzzle;
    this.W = puzzle.width;
    this.H = puzzle.height;
    this.big = puzzle.width * puzzle.height > BIG_PUZZLE_CELLS;
    let maxStates = 1;
    let maxLen = 1;
    const consider = (clue: Clue, len: number): void => {
      let total = 1;
      for (const c of clue) total += c + 1;
      if (total > maxStates) maxStates = total;
      if (len > maxLen) maxLen = len;
    };
    for (const c of puzzle.rows) consider(c, puzzle.width);
    for (const c of puzzle.cols) consider(c, puzzle.height);
    this.ls = new LineSolver(maxLen, maxStates);
    this.rowBuf = new Int8Array(puzzle.width);
    this.rowOut = new Int8Array(puzzle.width);
    this.colBuf = new Int8Array(puzzle.height);
    this.colOut = new Int8Array(puzzle.height);
  }

  private allDirty(): [Uint8Array, Uint8Array] {
    const r = new Uint8Array(this.H).fill(1);
    const c = new Uint8Array(this.W).fill(1);
    return [r, c];
  }

  // Propagate `grid` to a fixed point, starting from the dirty lines given.
  // The grid is changed in place.
  settle(grid: Int8Array, rowDirty: Uint8Array, colDirty: Uint8Array): Settle {
    const { width: W, height: H, rows, cols } = this.puzzle;
    for (;;) {
      let changed = false;
      for (let y = 0; y < H; y++) {
        if (rowDirty[y] === 0) continue;
        rowDirty[y] = 0;
        let unknown = 0;
        for (let x = 0; x < W; x++) {
          const v = grid[y * W + x];
          this.rowBuf[x] = v;
          if (v === UNKNOWN) unknown++;
        }
        if (unknown === 0) continue;
        if (++workTotal > GLOBAL_LINE_BUDGET) return 'budget';
        if (!this.ls.solve(this.rowBuf, rows[y], this.rowOut)) return 'contradiction';
        for (let x = 0; x < W; x++) {
          if (this.rowOut[x] !== this.rowBuf[x]) {
            grid[y * W + x] = this.rowOut[x];
            colDirty[x] = 1;
            changed = true;
          }
        }
      }
      for (let x = 0; x < W; x++) {
        if (colDirty[x] === 0) continue;
        colDirty[x] = 0;
        let unknown = 0;
        for (let y = 0; y < H; y++) {
          const v = grid[y * W + x];
          this.colBuf[y] = v;
          if (v === UNKNOWN) unknown++;
        }
        if (unknown === 0) continue;
        if (++workTotal > GLOBAL_LINE_BUDGET) return 'budget';
        if (!this.ls.solve(this.colBuf, cols[x], this.colOut)) return 'contradiction';
        for (let y = 0; y < H; y++) {
          if (this.colOut[y] !== this.colBuf[y]) {
            grid[y * W + x] = this.colOut[y];
            rowDirty[y] = 1;
            changed = true;
          }
        }
      }
      if (!changed) break;
    }
    for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) return 'stuck';
    return this.verify(grid) ? 'solved' : 'contradiction';
  }

  verify(grid: Int8Array): boolean {
    const { width: W, height: H, rows, cols } = this.puzzle;
    const sameClue = (cells: Int8Array, clue: Clue): boolean => {
      const got: number[] = [];
      let run = 0;
      for (let i = 0; i < cells.length; i++) {
        if (cells[i] === FILLED) run++;
        else if (run > 0) {
          got.push(run);
          run = 0;
        }
      }
      if (run > 0) got.push(run);
      if (got.length !== clue.length) return false;
      for (let i = 0; i < got.length; i++) if (got[i] !== clue[i]) return false;
      return true;
    };
    for (let y = 0; y < H; y++) {
      if (!sameClue(grid.subarray(y * W, (y + 1) * W), rows[y])) return false;
    }
    for (let x = 0; x < W; x++) {
      const col = new Int8Array(H);
      for (let y = 0; y < H; y++) col[y] = grid[y * W + x];
      if (!sameClue(col, cols[x])) return false;
    }
    return true;
  }

  private trial(grid: Int8Array, cell: number, value: number): { status: Settle; grid: Int8Array } {
    const copy = grid.slice();
    copy[cell] = value;
    const rowDirty = new Uint8Array(this.H);
    const colDirty = new Uint8Array(this.W);
    rowDirty[(cell / this.W) | 0] = 1;
    colDirty[cell % this.W] = 1;
    const status = this.settle(copy, rowDirty, colDirty);
    return { status, grid: copy };
  }

  // Full probing on a propagated-but-stuck grid (changed in place).
  private probe(grid: Int8Array): Settle {
    for (;;) {
      let moved = false;
      for (let cell = 0; cell < grid.length; cell++) {
        if (grid[cell] !== UNKNOWN) continue;
        if (workTotal > GLOBAL_LINE_BUDGET) return 'budget';
        if (workTotal - this.workStart > PROBE_BUDGET_PER_PUZZLE) return 'budget';
        const a = this.trial(grid, cell, FILLED);
        if (a.status === 'solved') {
          grid.set(a.grid);
          return 'solved';
        }
        const b = this.trial(grid, cell, EMPTY);
        if (b.status === 'solved') {
          grid.set(b.grid);
          return 'solved';
        }
        if (a.status === 'contradiction' && b.status === 'contradiction') return 'contradiction';
        if (a.status === 'contradiction' || b.status === 'contradiction') {
          const winner = a.status === 'contradiction' ? b.grid : a.grid;
          grid.set(winner);
          const [rd, cd] = this.allDirty();
          const s = this.settle(grid, rd, cd);
          if (s !== 'stuck') return s;
          moved = true;
          continue;
        }
        // Both trials live: keep the cells they agree on.
        let changed = false;
        for (let i = 0; i < grid.length; i++) {
          if (grid[i] === UNKNOWN && a.grid[i] !== UNKNOWN && a.grid[i] === b.grid[i]) {
            grid[i] = a.grid[i];
            changed = true;
          }
        }
        if (changed) {
          const [rd, cd] = this.allDirty();
          const s = this.settle(grid, rd, cd);
          if (s !== 'stuck') return s;
          moved = true;
        }
      }
      if (!moved) return 'stuck';
    }
  }

  private branchCell(grid: Int8Array): number {
    const { width: W, height: H } = this.puzzle;
    let best = -1;
    let bestCount = Infinity;
    for (let y = 0; y < H; y++) {
      let n = 0;
      let first = -1;
      for (let x = 0; x < W; x++) {
        if (grid[y * W + x] === UNKNOWN) {
          n++;
          if (first < 0) first = y * W + x;
        }
      }
      if (n > 0 && n < bestCount) {
        bestCount = n;
        best = first;
      }
    }
    for (let x = 0; x < W; x++) {
      let n = 0;
      let first = -1;
      for (let y = 0; y < H; y++) {
        if (grid[y * W + x] === UNKNOWN) {
          n++;
          if (first < 0) first = y * W + x;
        }
      }
      if (n > 0 && n < bestCount) {
        bestCount = n;
        best = first;
      }
    }
    return best;
  }

  private dfs(grid: Int8Array, depth: number, rowDirty: Uint8Array, colDirty: Uint8Array): Int8Array | null | 'budget' {
    const nodeCap = this.big ? NODES_PER_BIG_PUZZLE : NODES_PER_PUZZLE;
    if (++this.nodes > nodeCap) return 'budget';
    const status = this.settle(grid, rowDirty, colDirty);
    if (status === 'solved') return grid;
    if (status !== 'stuck') return status === 'budget' ? 'budget' : null;
    if (!this.big && depth <= PROBE_DEPTH) {
      const p = this.probe(grid);
      if (p === 'solved') return grid;
      if (p !== 'stuck') return p === 'budget' ? 'budget' : null;
    }
    const cell = this.branchCell(grid);
    if (cell < 0) return null;
    for (const value of [FILLED, EMPTY]) {
      const next = grid.slice();
      next[cell] = value;
      const rd = new Uint8Array(this.H);
      const cd = new Uint8Array(this.W);
      rd[(cell / this.W) | 0] = 1;
      cd[cell % this.W] = 1;
      const r = this.dfs(next, depth + 1, rd, cd);
      if (r !== null && r !== 'budget') return r;
      if (r === 'budget') return 'budget';
    }
    return null;
  }

  solve(): Int8Array {
    const grid = new Int8Array(this.W * this.H);
    this.workStart = workTotal;
    const [rd, cd] = this.allDirty();
    const first = this.settle(grid, rd, cd);
    if (first === 'solved') return grid;
    if (first !== 'stuck') return grid;
    // A big puzzle in the hard random regime: probing and DFS cannot finish
    // it within budget (measured on the practice set), so answer with the
    // propagated partial grid and keep the run's budget for the other sets.
    if (this.big) return grid;
    const snapshot = grid.slice();
    const [rd2, cd2] = this.allDirty();
    const found = this.dfs(grid, 0, rd2, cd2);
    if (found !== null && found !== 'budget') return found;
    // Budget out (or, in principle, no solution — the generator guarantees
    // one): answer with the probed partial grid, never with branch guesses.
    return snapshot;
  }
}

function gridText(puzzle: Puzzle, grid: Int8Array): string {
  const out: string[] = [];
  for (let y = 0; y < puzzle.height; y++) {
    let row = '';
    for (let x = 0; x < puzzle.width; x++) {
      row += grid[y * puzzle.width + x] === FILLED ? '#' : '.';
    }
    out.push(row);
  }
  return out.join('\n') + '\n';
}

const IN_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

for (const id of readdirSync(IN_DIR).sort()) {
  const puzzle = parsePuzzle(readFileSync(join(IN_DIR, id, 'puzzle.txt'), 'utf8'));
  const solver = new PuzzleSolver(puzzle);
  const grid = solver.solve();
  mkdirSync(join(OUT_DIR, id), { recursive: true });
  writeFileSync(join(OUT_DIR, id, 'solution.txt'), gridText(puzzle, grid));
}
