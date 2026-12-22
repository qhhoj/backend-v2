import type { Principal } from '@libs/auth';
import type { SubmissionCase } from '@libs/database';
import {
  batchSummaries,
  caseVisibility,
  detailAccess,
  listCaseUnit,
  shownError,
  sourceAccessOf,
  staffOnlyFilter,
  submissionActions,
} from './submission-access';
import type {
  ListCaseFacts,
  SubmissionActionFacts,
  SubmissionProblemView,
} from './submission-access';

const viewer = (extra: Partial<Principal> = {}): Principal => ({
  userId: 'viewer',
  username: 'viewer',
  isSuperuser: false,
  isStaff: false,
  permissions: new Set<string>(),
  organizationIds: [],
  ...extra,
});
const problem = (
  extra: Partial<SubmissionProblemView> = {},
): SubmissionProblemView => ({
  id: 'p-own',
  isPublic: true,
  isOrganizationPrivate: false,
  organizations: [],
  authors: [],
  curators: [],
  testers: [],
  suggester: null,
  submissionSourceVisibility: 'F',
  ...extra,
});
const testCase = (
  position: number,
  extra: Partial<SubmissionCase> = {},
): SubmissionCase => ({
  position,
  status: 'AC',
  time: 0,
  memory: 0,
  points: 1,
  total: 1,
  batch: null,
  feedback: '',
  extendedFeedback: '',
  output: '',
  ...extra,
});

describe('detailAccess', () => {
  it.each([
    {
      label: 'the owner',
      principal: viewer({ userId: 'owner' }),
      view: problem({ submissionSourceVisibility: 'O' }),
      canEdit: false,
      expected: 'granted',
    },
    {
      label: 'an editor',
      principal: viewer(),
      view: problem({ submissionSourceVisibility: 'O' }),
      canEdit: true,
      expected: 'granted',
    },
    {
      label: "a suggester on another's unpublished suggestion they cannot edit",
      principal: viewer({
        permissions: new Set(['judge.suggest_new_problem']),
      }),
      view: problem({
        isPublic: false,
        suggester: 'someone',
        submissionSourceVisibility: 'O',
      }),
      canEdit: false,
      expected: 'denied',
    },
    {
      label: 'anyone who solved it when S',
      principal: viewer(),
      view: problem({ submissionSourceVisibility: 'S' }),
      canEdit: false,
      expected: 'if-solved',
    },
    {
      label: 'nobody on a private problem when S',
      principal: viewer(),
      view: problem({ isPublic: false, submissionSourceVisibility: 'S' }),
      canEdit: false,
      expected: 'denied',
    },
    {
      label: 'a tester of a private problem when S',
      principal: viewer(),
      view: problem({
        isPublic: false,
        testers: ['viewer'],
        submissionSourceVisibility: 'S',
      }),
      canEdit: false,
      expected: 'if-solved',
    },
    {
      label: 'anyone else when O',
      principal: viewer(),
      view: problem({ submissionSourceVisibility: 'O' }),
      canEdit: false,
      expected: 'denied',
    },
  ])('$label → $expected', ({ principal, view, canEdit, expected }) =>
    expect(
      detailAccess(principal, {
        ownerId: 'owner',
        problem: view,
        canEdit,
        isContestEditor: false,
      }),
    ).toBe(expected),
  );

  it('grants contest editors any submission of their contest', () =>
    expect(
      detailAccess(viewer(), {
        ownerId: 'owner',
        problem: problem({ submissionSourceVisibility: 'O' }),
        canEdit: false,
        isContestEditor: true,
      }),
    ).toBe('granted'));
});

describe('caseVisibility', () => {
  const shown = {
    testcaseResultVisibility: 'A',
    testcaseVisibility: 'O',
    allowViewFeedback: false,
  };
  it('shows cases, batches or nothing by testcaseResultVisibility, everything to superusers', () => {
    expect(
      caseVisibility(viewer(), shown, {
        canEdit: false,
        isInContest: false,
        readsSource: true,
      }).cases,
    ).toBe('all');
    expect(
      caseVisibility(
        viewer(),
        { ...shown, testcaseResultVisibility: 'B' },
        { canEdit: false, isInContest: false, readsSource: true },
      ).cases,
    ).toBe('batches');
    expect(
      caseVisibility(
        viewer(),
        { ...shown, testcaseResultVisibility: 'S' },
        { canEdit: false, isInContest: false, readsSource: true },
      ).cases,
    ).toBe('none');
    expect(
      caseVisibility(
        viewer({ isSuperuser: true }),
        { ...shown, testcaseResultVisibility: 'S' },
        { canEdit: false, isInContest: false, readsSource: true },
      ).cases,
    ).toBe('all');
  });
  it.each(['A', 'B', 'S'])(
    'shows every case to an editor of the problem under testcaseResultVisibility %s',
    (testcaseResultVisibility) =>
      expect(
        caseVisibility(
          viewer(),
          { ...shown, testcaseResultVisibility },
          { canEdit: true, isInContest: false, readsSource: true },
        ).cases,
      ).toBe('all'),
  );
  it.each([
    ['A', false, false, true],
    ['C', false, false, true],
    ['O', false, false, false],
    ['O', true, false, true],
    ['A', false, true, true],
    ['C', false, true, false],
    ['C', true, true, true],
    ['O', false, true, false],
  ])(
    'testcaseVisibility %s, editor %s, in a contest %s: output shown %s',
    (testcaseVisibility, canEdit, inContest, expected) =>
      expect(
        caseVisibility(
          viewer(),
          { ...shown, testcaseVisibility },
          { canEdit, isInContest: inContest, readsSource: true },
        ).output,
      ).toBe(expected),
  );
});

describe('caseVisibility without source access', () => {
  const open = {
    testcaseResultVisibility: 'B',
    testcaseVisibility: 'A',
    allowViewFeedback: true,
  };
  it.each([
    ['a visitor', null],
    ['a signed-in viewer', viewer()],
    ['a superuser', viewer({ isSuperuser: true })],
  ])(
    'keeps the cases rule but drops feedback and output for %s',
    (_who, principal) =>
      expect(
        caseVisibility(principal, open, {
          canEdit: true,
          isInContest: false,
          readsSource: false,
        }),
      ).toEqual({
        cases: principal?.isSuperuser ? 'all' : 'batches',
        feedback: false,
        output: false,
      }),
  );
  it('gives a visitor the cases the problem shows', () =>
    expect(
      caseVisibility(
        null,
        { ...open, testcaseResultVisibility: 'S' },
        { canEdit: false, isInContest: false, readsSource: false },
      ).cases,
    ).toBe('none'));
});

describe('sourceAccessOf', () => {
  it.each([
    ['granted', false, 'granted'],
    ['if-solved', true, 'granted'],
    ['if-solved', false, 'solve_first'],
    ['denied', true, 'hidden'],
    ['denied', false, 'hidden'],
  ] as const)(
    'a signed-in viewer with %s detail access (solved %s) reads the source: %s',
    (access, hasSolved, expected) =>
      expect(sourceAccessOf(viewer(), access, hasSolved)).toBe(expected),
  );

  it.each(['granted', 'if-solved', 'denied'] as const)(
    'a visitor never reads the source (detail access %s)',
    (access) => expect(sourceAccessOf(null, access, true)).toBe('sign_in'),
  );
});

describe('batchSummaries', () => {
  it('takes per batch the smallest points, the largest total and the first non-AC status', () =>
    expect(
      batchSummaries([
        testCase(1),
        testCase(2, { batch: 1, points: 2, total: 2 }),
        testCase(3, { batch: 1, status: 'TLE', points: 0, total: 3 }),
        testCase(4, { batch: 1, status: 'WA', points: 0, total: 3 }),
        testCase(5, { batch: 2 }),
      ]),
    ).toEqual([
      { batch: 1, status: 'TLE', points: 0, total: 3 },
      { batch: 2, status: 'AC', points: 1, total: 1 },
    ]));
});

describe('shownError', () => {
  const JURY = "checker failed with exit code 3: FAIL jury's answer is 8";

  it.each([
    ['an internal error', { status: 'IE', result: 'IE' }],
    ['a row whose verdict is still IE', { status: 'D', result: 'IE' }],
  ] as const)(
    'hides %s from a viewer who cannot edit the problem, shows it to one who can',
    (_name, row) => {
      expect(shownError({ ...row, error: JURY }, false)).toBeNull();
      expect(shownError({ ...row, error: JURY }, true)).toBe(JURY);
    },
  );

  it.each([
    ['a compile log', { status: 'CE', result: 'CE' }],
    ['compiler warnings on a graded row', { status: 'D', result: 'WA' }],
  ] as const)('shows %s to every viewer', (_name, row) => {
    expect(shownError({ ...row, error: 'main.cpp:1: error' }, false)).toBe(
      'main.cpp:1: error',
    );
  });
});

describe('staffOnlyFilter', () => {
  it('names the field holding a staff-only code for everyone but staff', () => {
    expect(staffOnlyFilter(null, { result: ['AC', 'SC'] })).toBe('result');
    expect(staffOnlyFilter(viewer(), { result: ['WA'], status: ['QU'] })).toBe(
      'status',
    );
    expect(
      staffOnlyFilter(viewer(), { result: ['AC', 'RJ'], status: ['CE', 'AB'] }),
    ).toBeNull();
    expect(
      staffOnlyFilter(viewer({ isStaff: true }), { status: ['IE', 'G'] }),
    ).toBeNull();
    expect(
      staffOnlyFilter(viewer({ isSuperuser: true }), { result: ['SC'] }),
    ).toBeNull();
  });
});

const NOW = new Date('2026-10-09T12:00:00Z');
const withPermissions = (...permissions: string[]): Principal =>
  viewer({ permissions: new Set(permissions) });
const actionFacts = (
  extra: Partial<SubmissionActionFacts> = {},
): SubmissionActionFacts => ({
  isOwner: false,
  status: 'D',
  isRejected: false,
  rejudgedDate: null,
  lockedAfter: null,
  canEditProblem: false,
  isFileOnlyLanguage: false,
  ...extra,
});
const EDITOR_PERMISSIONS = [
  'judge.rejudge_submission',
  'judge.reject_submission',
];

describe('submissionActions', () => {
  it('gives a visitor no action, even on facts that open every one to staff', () =>
    expect(
      submissionActions(
        null,
        actionFacts({ isOwner: true, status: 'QU', canEditProblem: true }),
        NOW,
      ),
    ).toEqual({
      canAbort: false,
      canRejudge: false,
      canReject: false,
      canLock: false,
      canOverrideScore: false,
      canShare: false,
    }));

  it.each([
    {
      label: 'the owner of an unfinished submission may abort it',
      principal: viewer({ userId: 'owner' }),
      facts: actionFacts({ isOwner: true, status: 'QU' }),
      expected: {
        canAbort: true,
        canRejudge: false,
        canReject: false,
        canLock: false,
        canOverrideScore: false,
        canShare: false,
      },
    },
    {
      label: 'the owner loses abort once an admin rejudged it',
      principal: viewer({ userId: 'owner' }),
      facts: actionFacts({
        isOwner: true,
        status: 'QU',
        rejudgedDate: NOW,
      }),
      expected: {
        canAbort: false,
        canRejudge: false,
        canReject: false,
        canLock: false,
        canOverrideScore: false,
        canShare: false,
      },
    },
    {
      label:
        "judge.abort_any_submission aborts someone else's running submission",
      principal: withPermissions('judge.abort_any_submission'),
      facts: actionFacts({ status: 'G' }),
      expected: {
        canAbort: true,
        canRejudge: false,
        canReject: false,
        canLock: false,
        canOverrideScore: false,
        canShare: false,
      },
    },
    {
      label:
        'an editor with the permissions may rejudge and reject a finished submission',
      principal: withPermissions(...EDITOR_PERMISSIONS),
      facts: actionFacts({ canEditProblem: true }),
      expected: {
        canAbort: false,
        canRejudge: true,
        canReject: true,
        canLock: false,
        canOverrideScore: false,
        canShare: false,
      },
    },
    {
      label:
        'a locked submission cannot be rejudged, but can still be rejected',
      principal: withPermissions(...EDITOR_PERMISSIONS),
      facts: actionFacts({
        canEditProblem: true,
        lockedAfter: new Date('2026-10-08T12:00:00Z'),
      }),
      expected: {
        canAbort: false,
        canRejudge: false,
        canReject: true,
        canLock: false,
        canOverrideScore: false,
        canShare: false,
      },
    },
    {
      label: 'a pending final-submission row can be rejected, not rejudged',
      principal: withPermissions(...EDITOR_PERMISSIONS),
      facts: actionFacts({ canEditProblem: true, status: 'PD' }),
      expected: {
        canAbort: false,
        canRejudge: false,
        canReject: true,
        canLock: false,
        canOverrideScore: false,
        canShare: false,
      },
    },
    {
      label: 'a rejected pending final-submission row can be taken back',
      principal: withPermissions(...EDITOR_PERMISSIONS),
      facts: actionFacts({
        canEditProblem: true,
        status: 'PD',
        isRejected: true,
      }),
      expected: {
        canAbort: false,
        canRejudge: true,
        canReject: true,
        canLock: false,
        canOverrideScore: false,
        canShare: false,
      },
    },
    {
      label: 'a submission a judge holds can neither be rejudged nor rejected',
      principal: withPermissions(...EDITOR_PERMISSIONS),
      facts: actionFacts({ canEditProblem: true, status: 'P' }),
      expected: {
        canAbort: false,
        canRejudge: false,
        canReject: false,
        canLock: false,
        canOverrideScore: false,
        canShare: false,
      },
    },
    {
      label: 'a queued submission can neither be rejudged nor rejected',
      principal: withPermissions(...EDITOR_PERMISSIONS),
      facts: actionFacts({ canEditProblem: true, status: 'QU' }),
      expected: {
        canAbort: false,
        canRejudge: false,
        canReject: false,
        canLock: false,
        canOverrideScore: false,
        canShare: false,
      },
    },
    {
      label:
        'the owner aborts without any permission; rejudge and reject still need theirs despite edit rights',
      principal: viewer({ userId: 'owner' }),
      facts: actionFacts({ canEditProblem: true, status: 'QU', isOwner: true }),
      expected: {
        canAbort: true,
        canRejudge: false,
        canReject: false,
        canLock: false,
        canOverrideScore: false,
        canShare: false,
      },
    },
    {
      label: 'holding the permissions without edit rights allows nothing',
      principal: withPermissions(...EDITOR_PERMISSIONS),
      facts: actionFacts({ canEditProblem: false, status: 'D' }),
      expected: {
        canAbort: false,
        canRejudge: false,
        canReject: false,
        canLock: false,
        canOverrideScore: false,
        canShare: false,
      },
    },
    {
      label: 'an editor with judge.lock_submission may lock and unlock',
      principal: withPermissions('judge.lock_submission'),
      facts: actionFacts({ canEditProblem: true }),
      expected: {
        canAbort: false,
        canRejudge: false,
        canReject: false,
        canLock: true,
        canOverrideScore: false,
        canShare: false,
      },
    },
    {
      label: 'judge.lock_submission without edit rights does not lock',
      principal: withPermissions('judge.lock_submission'),
      facts: actionFacts({ canEditProblem: false }),
      expected: {
        canAbort: false,
        canRejudge: false,
        canReject: false,
        canLock: false,
        canOverrideScore: false,
        canShare: false,
      },
    },
    ...(
      [
        ['D', false, true],
        ['CE', false, true],
        ['D', true, false],
        ['QU', false, false],
      ] as const
    ).map(([status, isFileOnlyLanguage, canShare]) => ({
      label: `the owner may share a ${status} submission ${isFileOnlyLanguage ? 'in a file-only language' : 'in a text language'}: ${canShare}`,
      principal: viewer({ userId: 'owner' }),
      facts: actionFacts({ isOwner: true, status, isFileOnlyLanguage }),
      expected: {
        canAbort: status === 'QU',
        canRejudge: false,
        canReject: false,
        canLock: false,
        canOverrideScore: false,
        canShare,
      },
    })),
    ...(
      [
        ['D', true, true],
        ['CE', true, true],
        ['PD', true, false],
        ['G', true, false],
        ['D', false, false],
      ] as const
    ).map(([status, canEditProblem, canOverrideScore]) => ({
      label: `judge.change_submission overrides the score of a ${status} submission ${canEditProblem ? 'with' : 'without'} edit rights: ${canOverrideScore}`,
      principal: withPermissions('judge.change_submission'),
      facts: actionFacts({ canEditProblem, status }),
      expected: {
        canAbort: false,
        canRejudge: false,
        canReject: false,
        canLock: false,
        canOverrideScore,
        canShare: false,
      },
    })),
  ])('$label', ({ principal, facts, expected }) => {
    expect(submissionActions(principal, facts, NOW)).toEqual(expected);
  });
});

describe('listCaseUnit', () => {
  const facts = (
    extra: Partial<ListCaseFacts> = {},
    view = {},
  ): ListCaseFacts => ({
    ownerId: 'viewer',
    inContest: false,
    canEdit: false,
    ...extra,
    problem: {
      ...problem({ submissionSourceVisibility: 'O' }),
      testcaseResultVisibility: 'A',
      testcaseVisibility: 'O',
      allowViewFeedback: false,
      isDeleted: false,
      ...view,
    },
  });

  it('gives the owner every case, the batches or nothing, as the problem shows them', () => {
    expect(listCaseUnit(viewer(), facts())).toBe('case');
    expect(
      listCaseUnit(viewer(), facts({}, { testcaseResultVisibility: 'B' })),
    ).toBe('batch');
    expect(
      listCaseUnit(viewer(), facts({}, { testcaseResultVisibility: 'S' })),
    ).toBeNull();
  });

  it('shows nothing to a signed-out viewer or on a deleted problem', () => {
    expect(listCaseUnit(null, facts())).toBeNull();
    expect(listCaseUnit(viewer(), facts({}, { isDeleted: true }))).toBeNull();
  });

  it("follows the submission page for another user's practice row, with if-solved as denied", () => {
    const other = { ownerId: 'someone' };
    expect(listCaseUnit(viewer(), facts(other))).toBeNull();
    expect(
      listCaseUnit(viewer(), facts(other, { submissionSourceVisibility: 'A' })),
    ).toBe('case');
    expect(
      listCaseUnit(viewer(), facts(other, { submissionSourceVisibility: 'S' })),
    ).toBeNull();
  });

  it("hides another contestant's contest row from all but editors and view-all staff", () => {
    const rival = { ownerId: 'someone', inContest: true };
    const open = { submissionSourceVisibility: 'A' };
    expect(listCaseUnit(viewer(), facts(rival, open))).toBeNull();
    expect(
      listCaseUnit(viewer(), facts({ ...rival, canEdit: true }, open)),
    ).toBe('case');
    const staff = viewer({
      permissions: new Set(['judge.view_all_submission']),
    });
    expect(listCaseUnit(staff, facts(rival))).toBe('case');
    expect(listCaseUnit(viewer(), facts({ inContest: true }))).toBe('case');
  });

  it('lets a superuser see the cases a problem hides', () => {
    expect(
      listCaseUnit(
        viewer({ isSuperuser: true }),
        facts({ ownerId: 'someone' }, { testcaseResultVisibility: 'S' }),
      ),
    ).toBe('case');
  });
});
