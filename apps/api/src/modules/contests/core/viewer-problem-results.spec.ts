import { viewerProblemResults } from './viewer-problem-results';

describe('viewerProblemResults', () => {
  const problems = [
    { problemId: 'p1', points: 100 },
    { problemId: 'p2', points: 50 },
  ];

  it('counts attempts as the submission cap does and flags submissions still waiting for a verdict', () => {
    const results = viewerProblemResults({
      problems,
      cells: { p1: { time: 60, points: 100 } },
      submissions: [
        { problem: 'p1', status: 'D', result: null },
        { problem: 'p1', status: 'CE', result: null },
        { problem: 'p1', status: 'IE', result: null },
        { problem: 'p1', status: 'PD', result: null },
        { problem: 'p2', status: 'D', result: null },
      ],
    });
    expect(results.get('p1')).toEqual({
      cell: { time: 60, points: 100 },
      isSolved: true,
      attempts: 2,
      hasPendingSubmission: true,
    });
    expect(results.get('p2')).toEqual({
      cell: null,
      isSolved: false,
      attempts: 1,
      hasPendingSubmission: false,
    });
  });

  it.each(['QU', 'P', 'G', 'PD'] as const)(
    'treats %s as waiting for a verdict',
    (status) =>
      expect(
        viewerProblemResults({
          problems,
          cells: {},
          submissions: [{ problem: 'p2', status, result: null }],
        }).get('p2')!.hasPendingSubmission,
      ).toBe(true),
  );

  it('no longer waits for a pending row an editor rejected', () =>
    expect(
      viewerProblemResults({
        problems,
        cells: {},
        submissions: [{ problem: 'p2', status: 'PD', result: 'RJ' }],
      }).get('p2')!.hasPendingSubmission,
    ).toBe(false));

  it('solves a problem only with a cell worth its full points', () =>
    expect(
      viewerProblemResults({
        problems,
        cells: { p2: { points: 49.5 } },
        submissions: [],
      }).get('p2')!.isSolved,
    ).toBe(false));
});
