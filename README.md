[![nonogram-solver-01-run-20261202](https://make.fun/badge/nonogram-solver-01-run-20261202.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![Rank](https://make.fun/badge/nonogram-solver-01-run-20261202/Jeytm/nonogram-solver-01-run-20261202/rank.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![Reward](https://make.fun/badge/nonogram-solver-01-run-20261202/Jeytm/nonogram-solver-01-run-20261202/reward.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)

# Nonogram Solver — nonogram-solver-01-run-20261202

A nonogram solver for [Build the best nonogram solver, 2 December 2026](https://make.fun/bounty/nonogram-solver-01-run-20261202): one program answers a set of 10 nonograms in a single run, within one 60-second wall budget.

## How it works

`main.ts` (Node 22, erasable TypeScript only, no dependencies) solves each
puzzle with:

- **Exact line solving.** Every row and column is solved by a forward/backward
  dynamic program over block states: a cell is forced only when every placement
  of the blocks consistent with the known cells agrees on it.
- **Propagation** to a fixed point over dirty rows and columns.
- **Probing.** Each unknown cell is tried both ways on a copy; a value that
  contradicts is ruled out, and cells both trials agree on are kept.
- **Depth-first search** with propagation at every node, branching on the first
  unknown cell of the line with the fewest unknown cells.

The search budget is counted in line solves, never in wall-clock time, and
there is no randomness, so two executions on the same set write byte-identical
outputs. Puzzles in the hard random regime (line solving settles almost
nothing) are answered with their propagated partial grid instead of burning
the run's budget, so the set always finishes well inside the wall.

## Local grade (practice set, kit `grade-local`, process driver)

- **Score 600,000** — 6 of 10 instances solved (i001–i006), 10/10 answered.
- House baseline line-guess 1.0.0 scores **200,000** on the same set.
- Executions: 3.1 s and 2.8 s of the 60 s wall budget; L1 regrade reproduced
  byte for byte.

## Run it

```sh
mkdir -p out && MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```
