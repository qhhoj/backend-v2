import type { ChildProcess } from 'node:child_process';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import {
  KNAPSACK,
  SIEVE,
  SIEVE_RENAMED,
  lineCount,
} from '../../../test/similarity-fixtures';
import { ENGINE_SOURCE } from './similarity-engine.script';
import { familyOf } from './similarity-languages';
import {
  EngineShutdownError,
  SimilarityEngine,
  SimilarityEngineError,
} from './similarity-engine';
import type { EngineRequest, LineRange } from './similarity-engine';

const cpp = familyOf('C++')!;
const pascal = familyOf('Pascal')!;
const request = (
  submissions: EngineRequest['submissions'],
  overrides: Partial<EngineRequest> = {},
): EngineRequest => ({
  family: cpp,
  submissions,
  minSimilarity: 0.5,
  maxPairs: 2000,
  timeoutMs: 50_000,
  ...overrides,
});

/** Exposes the running child so tests can look at the OS process. */
class InspectableEngine extends SimilarityEngine {
  childPid(): number | undefined {
    return this.activeChild?.pid;
  }

  childHandle(): ChildProcess | null {
    return this.activeChild;
  }
}

const isRunning = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

const twoCopies = (): EngineRequest['submissions'] => [
  { id: 'sub-1', user: 'ann', source: SIEVE },
  { id: 'sub-2', user: 'bob', source: SIEVE_RENAMED },
];

/** Same two blocks in opposite order: the matches cannot merge into one fragment. */
const swappedBlocks = (): EngineRequest['submissions'] => [
  { id: 'sub-1', user: 'ann', source: SIEVE + KNAPSACK },
  { id: 'sub-2', user: 'bob', source: KNAPSACK + SIEVE },
];

describe('SimilarityEngine', () => {
  const engine = new InspectableEngine();
  const pairsOf = async (engineRequest: EngineRequest) =>
    (await engine.compare(engineRequest)).pairs;

  it('scores a copy with renamed variables high and an unrelated solution low', async () => {
    const pairs = await pairsOf(
      request(
        [
          { id: 'sub-1', user: 'ann', source: SIEVE },
          { id: 'sub-2', user: 'bob', source: SIEVE_RENAMED },
          { id: 'sub-3', user: 'cat', source: KNAPSACK },
        ],
        { minSimilarity: 0 },
      ),
    );
    const between = (left: string, right: string) =>
      pairs.find((pair) => pair.leftId === left && pair.rightId === right);
    expect(between('sub-1', 'sub-2')!.similarity).toBeGreaterThan(0.9);
    expect(between('sub-1', 'sub-3')!.similarity).toBeLessThan(0.2);
    expect(pairs[0]).toMatchObject({ leftId: 'sub-1', rightId: 'sub-2' });
  });

  it('drops pairs under the minimum similarity', async () => {
    const pairs = await pairsOf(
      request([
        { id: 'sub-1', user: 'ann', source: SIEVE },
        { id: 'sub-2', user: 'bob', source: SIEVE_RENAMED },
        { id: 'sub-3', user: 'cat', source: KNAPSACK },
      ]),
    );
    expect(pairs.map((pair) => `${pair.leftId}/${pair.rightId}`)).toEqual([
      'sub-1/sub-2',
    ]);
  });

  it('never pairs two submissions of the same user, and pairs two users once however often they submitted', async () => {
    const pairs = await pairsOf(
      request([
        { id: 'sub-1', user: 'ann', source: SIEVE },
        { id: 'sub-2', user: 'ann', source: SIEVE },
        { id: 'sub-3', user: 'bob', source: SIEVE_RENAMED },
      ]),
    );
    expect(pairs).toHaveLength(1);
    expect(pairs[0].rightId).toBe('sub-3');
  });

  it('spends maxPairs on distinct user pairs, one per two users however often they submitted, and counts what the cap left out', async () => {
    const resubmissions = Array.from({ length: 50 }, (_item, index) => [
      { id: `a${String(index).padStart(2, '0')}`, user: 'ann', source: SIEVE },
      {
        id: `b${String(index).padStart(2, '0')}`,
        user: 'bob',
        source: SIEVE_RENAMED,
      },
    ]).flat();
    const submissions = [
      ...resubmissions,
      { id: 'c0', user: 'cat', source: KNAPSACK },
      { id: 'd0', user: 'dan', source: KNAPSACK + '\n' + SIEVE },
    ];
    const userPair = (pair: { leftId: string; rightId: string }) =>
      pair.leftId[0] + pair.rightId[0];
    const { pairs, droppedByCap } = await engine.compare(
      request(submissions, { maxPairs: 2 }),
    );
    expect(pairs.map(userPair)).toEqual(['ab', 'cd']);
    // dan's file holds SIEVE too, so ann/dan and bob/dan clear the minimum (about 56%): the two the cap left out.
    expect(droppedByCap).toBe(2);
  }, 30_000);

  it('puts the lower submission id on the left whatever the input order, ranges following', async () => {
    const shifted = '// a\n'.repeat(5) + SIEVE_RENAMED;
    const [pair] = await pairsOf(
      request([
        { id: 'sub-9', user: 'ann', source: SIEVE },
        { id: 'sub-2', user: 'bob', source: shifted },
      ]),
    );
    expect([pair.leftId, pair.rightId]).toEqual(['sub-2', 'sub-9']);
    // The left side is the longer, shifted file: its matches run past the last line of the right one.
    for (const fragment of pair.fragments) {
      expect(fragment.leftEnd).toBeGreaterThan(lineCount(SIEVE));
      expect(fragment.leftEnd).toBeLessThanOrEqual(lineCount(shifted));
      expect(fragment.rightEnd).toBeLessThanOrEqual(lineCount(SIEVE));
    }
  });

  it('keeps only the most similar pairs', async () => {
    const pairs = await pairsOf(
      request(
        [
          { id: 'sub-1', user: 'ann', source: SIEVE },
          { id: 'sub-2', user: 'bob', source: SIEVE },
          { id: 'sub-3', user: 'cat', source: SIEVE },
          { id: 'sub-4', user: 'dan', source: KNAPSACK },
        ],
        { minSimilarity: 0, maxPairs: 3 },
      ),
    );
    expect(pairs).toHaveLength(3);
    expect(pairs.every((pair) => pair.similarity === 1)).toBe(true);
  });

  it('reports matched line ranges inside both sources', async () => {
    const [pair] = await pairsOf(
      request([
        { id: 'sub-1', user: 'ann', source: SIEVE },
        { id: 'sub-2', user: 'bob', source: SIEVE_RENAMED },
      ]),
    );
    expect(pair.fragments.length).toBeGreaterThan(0);
    for (const fragment of pair.fragments) {
      expect(fragment.leftStart).toBeGreaterThanOrEqual(1);
      expect(fragment.leftEnd).toBeLessThanOrEqual(lineCount(SIEVE));
      expect(fragment.rightEnd).toBeLessThanOrEqual(lineCount(SIEVE_RENAMED));
    }
    const widest = Math.max(
      ...pair.fragments.map(
        (fragment) => fragment.leftEnd - fragment.leftStart,
      ),
    );
    expect(widest).toBeGreaterThanOrEqual(10);
  });

  it('compares Pascal after dropping comments and case', async () => {
    const original =
      'program Sum;\nvar n, i: longint; total: int64; x: longint;\nbegin\n  readln(n); total := 0;\n  for i := 1 to n do begin read(x); total := total + x; end;\n  writeln(total);\nend.\n';
    const edited =
      '{ my solution }\nPROGRAM sum;\nVAR n, i: longint; total: int64; x: longint;\nBEGIN\n  readln(n); total := 0; // start\n  for i := 1 to n do begin read(x); total := total + x; end;\n  writeln(total);\nEND.\n';
    const pairs = await pairsOf(
      request(
        [
          { id: 'sub-1', user: 'ann', source: pascal.prepare(original) },
          { id: 'sub-2', user: 'bob', source: pascal.prepare(edited) },
        ],
        { family: pascal },
      ),
    );
    expect(pairs).toHaveLength(1);
    expect(pairs[0].similarity).toBeGreaterThan(0.8);
  });

  it('returns nothing for fewer than two submissions', async () => {
    expect(
      await engine.compare(
        request([{ id: 'sub-1', user: 'ann', source: SIEVE }]),
      ),
    ).toEqual({ pairs: [], droppedByCap: 0 });
  });

  it('kills the child at the deadline', async () => {
    const comparison = engine.compare(request(twoCopies(), { timeoutMs: 1 }));
    const pid = engine.childPid()!;
    const kill = jest.spyOn(engine.childHandle()!, 'kill');
    await expect(comparison).rejects.toMatchObject({ code: 'deadline' });
    expect(kill).toHaveBeenCalledWith('SIGKILL');
    await sleep(300);
    expect(isRunning(pid)).toBe(false);
  });

  it('kills the child when its module is destroyed, failing the comparison as a shutdown', async () => {
    const stopping = new InspectableEngine();
    const comparison = stopping.compare(request(twoCopies()));
    const pid = stopping.childPid()!;
    stopping.onModuleDestroy();
    await expect(comparison).rejects.toBeInstanceOf(EngineShutdownError);
    await sleep(300);
    expect(isRunning(pid)).toBe(false);
  });

  it('starts no child once shutdown began', async () => {
    const stopping = new InspectableEngine();
    stopping.onModuleDestroy();
    const comparison = stopping.compare(request(twoCopies()));
    expect(stopping.childPid()).toBeUndefined();
    await expect(comparison).rejects.toBeInstanceOf(EngineShutdownError);
  });

  it('child exits with code 1 and no error output when the worker goes away', async () => {
    const child = spawn(
      process.execPath,
      ['--input-type=module', '-e', ENGINE_SOURCE],
      { stdio: ['pipe', 'ignore', 'pipe', 'ipc'] },
    );
    try {
      let stderr = '';
      child.stderr?.on('data', (chunk) => (stderr += String(chunk)));
      const exited = once(child, 'exit');
      // Stdin left open and no config sent: the child can only learn of the
      // worker's death from the closed channel, however late it starts.
      child.disconnect();
      const exitCode = (await exited)[0] as number | null;
      expect(exitCode).toBe(1);
      expect(stderr).toBe('');
    } finally {
      child.kill('SIGKILL');
    }
  });

  it('does not depend on the working directory', async () => {
    const original = process.cwd();
    process.chdir(tmpdir());
    try {
      const pairs = await pairsOf(request(twoCopies()));
      expect(pairs).toHaveLength(1);
    } finally {
      process.chdir(original);
    }
  });

  it('keeps at most maxFragments ranges per pair, widest first', async () => {
    const uncapped = await pairsOf(request(swappedBlocks()));
    expect(uncapped[0].fragments.length).toBeGreaterThan(1);
    const [capped] = await pairsOf(
      request(swappedBlocks(), { maxFragments: 1 }),
    );
    expect(capped.fragments).toHaveLength(1);
    const widest = (range: LineRange) => range.leftEnd - range.leftStart;
    expect(widest(capped.fragments[0])).toBe(
      Math.max(...uncapped[0].fragments.map(widest)),
    );
  });

  it('reports engine_failed for a language the library cannot load', async () => {
    const failure = engine.compare(
      request(
        [
          { id: 'sub-1', user: 'ann', source: SIEVE },
          { id: 'sub-2', user: 'bob', source: SIEVE_RENAMED },
        ],
        { family: { ...cpp, language: 'no-such-language' } },
      ),
    );
    await expect(failure).rejects.toBeInstanceOf(SimilarityEngineError);
    await expect(failure).rejects.toMatchObject({ code: 'engine_failed' });
  });
});
