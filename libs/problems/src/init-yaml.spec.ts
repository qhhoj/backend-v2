import { parse } from 'yaml';
import { EMPTY_TEST_CASE, emptyProblemData } from '@libs/database';
import type { ProblemData, ProblemTestCase } from '@libs/database';
import {
  INTERACTOR_PERCENT_FEATURE,
  requiredJudgeFeatures,
} from '@libs/judging';
import { compileInitYaml } from './init-yaml';
import { ProblemDataError } from './problem-data.error';

const testCase = (overrides: Partial<ProblemTestCase>): ProblemTestCase => ({
  ...EMPTY_TEST_CASE,
  ...overrides,
});
const plain = (index: number, extra: Partial<ProblemTestCase> = {}) =>
  testCase({
    input: `${index}.in`,
    output: `${index}.out`,
    points: 1,
    ...extra,
  });
const data = (overrides: Partial<ProblemData>): ProblemData => ({
  ...emptyProblemData(),
  archive: 'tests.zip',
  ...overrides,
});
const files = new Set(['1.in', '1.out', '2.in', '2.out', '3.in', '3.out']);
const compile = (overrides: Partial<ProblemData>, entries = files) =>
  compileInitYaml(data(overrides), entries);
const init = (overrides: Partial<ProblemData>, entries = files) =>
  parse(compile(overrides, entries).yaml ?? '') as Record<string, unknown>;
const failsWith = (
  overrides: Partial<ProblemData>,
  message: string,
  entries = files,
) =>
  expect(() => compile(overrides, entries)).toThrow(
    new ProblemDataError(message),
  );

describe('compileInitYaml', () => {
  it('emits sorted keys, archive, test cases and the standard checker', () => {
    expect(
      compile({ cases: [plain(1), plain(2, { isPretest: true })] }).yaml,
    ).toBe(
      [
        'archive: "tests.zip"',
        'checker: "standard"',
        'pretest_test_cases:',
        '  - in: "2.in"',
        '    out: "2.out"',
        '    points: 1',
        'test_cases:',
        '  - in: "1.in"',
        '    out: "1.out"',
        '    points: 1',
        '',
      ].join('\n'),
    );
  });
  it('builds batches: members lose their points and inherit the batch pretest flag, S/E rows lose files', () => {
    const { yaml, cases } = compile({
      cases: [
        testCase({
          type: 'S',
          points: 30,
          isPretest: true,
          input: 'junk',
          generatorArgs: 'a\nb',
          outputLimit: 5,
        }),
        plain(1, { points: 7, isPretest: false }),
        plain(2, { points: null }),
        testCase({
          type: 'E',
          input: 'junk',
          output: 'junk',
          generatorArgs: 'x',
          checker: 'floats',
          checkerArgs: { precision: 2 },
        }),
        plain(3, { points: 70 }),
      ],
    });
    expect(parse(yaml!)).toEqual({
      archive: 'tests.zip',
      checker: 'standard',
      pretest_test_cases: [
        {
          points: 30,
          generator_args: ['a', 'b'],
          output_limit_length: 5,
          batched: [
            { in: '1.in', out: '1.out' },
            { in: '2.in', out: '2.out' },
          ],
        },
      ],
      test_cases: [{ in: '3.in', out: '3.out', points: 70 }],
    });
    expect(cases[0]).toMatchObject({
      type: 'S',
      input: '',
      output: '',
      points: 30,
    });
    expect(cases[1]).toMatchObject({ points: null, isPretest: true });
    expect(cases[3]).toMatchObject({
      type: 'E',
      input: '',
      output: '',
      generatorArgs: '',
      checker: '',
      checkerArgs: null,
      isPretest: true,
    });
  });
  it.each([
    [
      'Points must be defined for non-batch case #1.',
      [plain(1, { points: null })],
    ],
    [
      'Batch start case #1 requires points.',
      [testCase({ type: 'S' }), plain(1), testCase({ type: 'E' })],
    ],
    [
      'Attempt to end batch outside of one in case #1.',
      [testCase({ type: 'E' })],
    ],
    [
      'Empty batches not allowed.',
      [testCase({ type: 'S', points: 1 }), testCase({ type: 'E' })],
    ],
    [
      'Empty batches not allowed.',
      [
        testCase({ type: 'S', points: 1 }),
        testCase({ type: 'S', points: 1 }),
        plain(1),
        testCase({ type: 'E' }),
      ],
    ],
    ['Total points must be greater than 0.', [plain(1, { points: 0 })]],
    [
      'Total points must be greater than 0.',
      [testCase({ type: 'S', points: 0 })],
    ],
    ['Input file for case 1 does not exist: 9.in', [plain(9)]],
    [
      'Output file for case 2 does not exist: 9.out',
      [plain(1), plain(2, { output: '9.out' })],
    ],
    [
      'Case #1: a custom checker can only be set for the whole problem.',
      [plain(1, { checker: 'bridged' as never })],
    ],
  ])('rejects: %s', (message, cases) => failsWith({ cases }, message));
  it('refuses case files the judge cannot open: a dot file or a file in a dot folder', () => {
    const dotted = new Set([
      '.tests/1.in',
      '.tests/1.out',
      'a/.b/2.in',
      '2.out',
    ]);
    failsWith(
      { cases: [plain(1, { input: '.tests/1.in', output: '.tests/1.out' })] },
      'Input file for case 1 must not start with a dot or be in a dot folder: .tests/1.in',
      dotted,
    );
    failsWith(
      { cases: [plain(1, { input: '2.out', output: 'a/.b/2.in' })] },
      'Output file for case 1 must not start with a dot or be in a dot folder: a/.b/2.in',
      dotted,
    );
  });
  it('closes an open batch at the end and counts its points', () =>
    expect(
      init({ cases: [testCase({ type: 'S', points: 5 }), plain(1)] }),
    ).toMatchObject({
      test_cases: [{ points: 5, batched: [{ in: '1.in', out: '1.out' }] }],
    }));
  it('skips the file check with a generator and names it', () =>
    expect(
      init(
        {
          generator: 'gen.cpp',
          cases: [plain(9, { generatorArgs: '1 2\n3' })],
        },
        new Set(),
      ),
    ).toMatchObject({
      generator: 'gen.cpp',
      test_cases: [
        { in: '9.in', out: '9.out', points: 1, generator_args: ['1 2', '3'] },
      ],
    }));
  it('emits per-case checkers with and without args, and clears args of cases without a checker', () => {
    const { yaml, cases } = compile({
      cases: [
        plain(1, { checker: 'floats', checkerArgs: { precision: 3 } }),
        plain(2, { checker: 'identical' }),
        plain(3, { checkerArgs: { stale: true } }),
      ],
    });
    expect((parse(yaml!) as { test_cases: unknown[] }).test_cases).toEqual([
      {
        in: '1.in',
        out: '1.out',
        points: 1,
        checker: { name: 'floats', args: { precision: 3 } },
      },
      { in: '2.in', out: '2.out', points: 1, checker: 'identical' },
      { in: '3.in', out: '3.out', points: 1 },
    ]);
    expect(cases[2].checkerArgs).toBeNull();
  });
  it('composes the custom checker from the uploaded source: files, lang by extension, type default testlib', () => {
    expect(
      init({
        checker: 'bridged',
        customChecker: 'chk.cpp',
        checkerArgs: { type: 'themis' },
        cases: [plain(1)],
      }).checker,
    ).toEqual({
      name: 'bridged',
      args: { files: 'chk.cpp', lang: 'CPP17', type: 'themis' },
    });
    expect(
      init({ checker: 'bridged', customChecker: 'chk.pas', cases: [plain(1)] })
        .checker,
    ).toEqual({
      name: 'bridged',
      args: { files: 'chk.pas', lang: 'PAS', type: 'testlib' },
    });
    failsWith(
      { checker: 'bridged', cases: [plain(1)] },
      'A custom checker file is required for the custom checker.',
    );
    failsWith(
      { checker: 'bridged', customChecker: 'chk.py', cases: [plain(1)] },
      'Only C++, Pascal, or Java checkers are supported.',
    );
  });
  it('lists Polygon headers after the bridged checker source; without headers the source stays one name', () => {
    const polygonChecker = {
      checker: 'bridged' as const,
      customChecker: 'check.cpp',
      checkerArgs: { type: 'testlib', lang: 'CPP17' },
      cases: [plain(1)],
    };
    expect(
      init({ ...polygonChecker, helperHeaders: ['testlib.h', 'limits.h'] })
        .checker,
    ).toEqual({
      name: 'bridged',
      args: {
        files: ['check.cpp', 'testlib.h', 'limits.h'],
        lang: 'CPP17',
        type: 'testlib',
      },
    });
    expect(init(polygonChecker).checker).toEqual({
      name: 'bridged',
      args: { files: 'check.cpp', lang: 'CPP17', type: 'testlib' },
    });
    expect(
      init({ helperHeaders: ['testlib.h'], cases: [plain(1)] }).checker,
    ).toBe('standard');
  });
  it('compiles the uploaded header beside the bridged checker, whatever the grader', () => {
    const checker = {
      checker: 'bridged' as const,
      customChecker: 'grader_1.cpp',
      customHeader: 'playlists.h',
      cases: [plain(1)],
    };
    const signature = init({
      ...checker,
      grader: 'signature',
      customGrader: 'grader.cpp',
    });
    expect(signature.checker).toEqual({
      name: 'bridged',
      args: {
        files: ['grader_1.cpp', 'playlists.h'],
        lang: 'CPP17',
        type: 'testlib',
      },
    });
    expect(signature.signature_grader).toEqual({
      entry: 'grader.cpp',
      header: 'playlists.h',
    });
    expect(
      init({ ...checker, helperHeaders: ['testlib.h', 'playlists.h'] }).checker,
    ).toMatchObject({
      args: { files: ['grader_1.cpp', 'testlib.h', 'playlists.h'] },
    });
    expect(
      init({ customHeader: 'playlists.h', cases: [plain(1)] }).checker,
    ).toBe('standard');
  });
  describe('an interactive problem', () => {
    const polygonInteractive: Partial<ProblemData> = {
      grader: 'interactive',
      customGrader: 'interactor.cpp',
      checker: 'bridged',
      customChecker: 'check.cpp',
      checkerArgs: { type: 'testlib', lang: 'CPP17' },
      helperHeaders: ['testlib.h', 'constraints.h'],
      interactiveChecker: true,
      cases: [plain(1)],
    };
    it('from Polygon names its checker, with the headers, in interactive.checker', () => {
      expect(init(polygonInteractive).interactive).toEqual({
        files: ['interactor.cpp', 'testlib.h', 'constraints.h'],
        type: 'testlib',
        lang: 'CPP17',
        checker: {
          name: 'bridged',
          args: {
            files: ['check.cpp', 'testlib.h', 'constraints.h'],
            lang: 'CPP17',
            type: 'testlib',
          },
        },
      });
    });
    it('from Polygon with an hcmp checker names the built-in one', () => {
      const hcmp = {
        ...polygonInteractive,
        checker: 'standard' as const,
        customChecker: null,
        checkerArgs: null,
      };
      expect(init(hcmp).interactive).toMatchObject({ checker: 'standard' });
    });
    it('without the flag leaves the verdict to the interactor (legacy)', () => {
      const legacy = { ...polygonInteractive, interactiveChecker: false };
      expect(init(legacy).interactive).not.toHaveProperty('checker');
    });
    it("reads the interactor's points as a percentage only when its grader args say so", () => {
      const percent = {
        ...polygonInteractive,
        graderArgs: { treat_checker_points_as_percentage: true },
      };
      expect(init(percent).interactive).toMatchObject({
        treat_checker_points_as_percentage: true,
      });
      expect(init(polygonInteractive).interactive).not.toHaveProperty(
        'treat_checker_points_as_percentage',
      );
    });
  });
  it.each<[string, Partial<ProblemData>]>([
    ['interactive', { grader: 'interactive', customGrader: 'i.cpp' }],
    [
      'interactive, percent',
      {
        grader: 'interactive',
        customGrader: 'i.cpp',
        graderArgs: { treat_checker_points_as_percentage: true },
      },
    ],
    [
      'interactive, percent off',
      {
        grader: 'interactive',
        customGrader: 'i.cpp',
        graderArgs: { treat_checker_points_as_percentage: false },
      },
    ],
    [
      'interactive with checker, percent',
      {
        grader: 'interactive',
        customGrader: 'i.cpp',
        interactiveChecker: true,
        graderArgs: { treat_checker_points_as_percentage: true },
      },
    ],
  ])(
    'asks for a judge that reads interactor percentages exactly when init.yml sets one: %s',
    (_label, overrides) => {
      const interactive = init({ ...overrides, cases: [plain(1)] })
        .interactive as Record<string, unknown>;
      expect(
        requiredJudgeFeatures(data(overrides)).includes(
          INTERACTOR_PERCENT_FEATURE,
        ),
      ).toBe('treat_checker_points_as_percentage' in interactive);
    },
  );
  it.each<[string, Partial<ProblemData>]>([
    ['standard', {}],
    ['bridged, no headers', { checker: 'bridged', customChecker: 'c.cpp' }],
    [
      'bridged with headers',
      { checker: 'bridged', customChecker: 'c.cpp', helperHeaders: ['a.h'] },
    ],
    [
      'bridged with an uploaded header',
      { checker: 'bridged', customChecker: 'c.cpp', customHeader: 'a.h' },
    ],
    ['uploaded header, standard checker', { customHeader: 'a.h' }],
    [
      'interactive, legacy',
      { grader: 'interactive', customGrader: 'i.cpp', helperHeaders: ['a.h'] },
    ],
    [
      'interactive with checker',
      {
        grader: 'interactive',
        customGrader: 'i.cpp',
        interactiveChecker: true,
      },
    ],
    [
      'flag on a standard grader',
      { interactiveChecker: true, helperHeaders: ['a.h'] },
    ],
  ])(
    'asks for a newer judge exactly when init.yml uses interactive.checker or a checker file list: %s',
    (_label, overrides) => {
      const yaml = init({ ...overrides, cases: [plain(1)] });
      const interactive = yaml.interactive as
        Record<string, unknown> | undefined;
      const checkerFiles = (yaml.checker as { args?: { files?: unknown } })
        ?.args?.files;
      const needsNewJudge =
        interactive?.checker !== undefined || Array.isArray(checkerFiles);
      expect(requiredJudgeFeatures(data(overrides)).length > 0).toBe(
        needsNewJudge,
      );
    },
  );
  it('maps graders: file io, interactive, signature (with allow_main), output_only', () => {
    expect(
      init({
        graderArgs: {
          io_method: 'file',
          io_input_file: 'a.inp',
          io_output_file: 'a.out',
        },
        cases: [plain(1)],
      }).file_io,
    ).toEqual({ input: 'a.inp', output: 'a.out' });
    failsWith(
      {
        graderArgs: { io_method: 'file', io_input_file: 'a.inp' },
        cases: [plain(1)],
      },
      'You must specify both input and output files.',
    );
    failsWith(
      {
        graderArgs: {
          io_method: 'file',
          io_input_file: 1,
          io_output_file: 'a',
        },
        cases: [plain(1)],
      },
      'Input/Output file must be a string.',
    );
    expect(
      init({
        grader: 'interactive',
        customGrader: 'inter.cpp',
        cases: [plain(1)],
      }).interactive,
    ).toEqual({ files: 'inter.cpp', type: 'testlib', lang: 'CPP17' });
    expect(
      init({
        grader: 'interactive',
        customGrader: 'inter.cpp',
        helperHeaders: ['testlib.h', 'constraints.h'],
        cases: [plain(1)],
      }).interactive,
    ).toEqual({
      files: ['inter.cpp', 'testlib.h', 'constraints.h'],
      type: 'testlib',
      lang: 'CPP17',
    });
    failsWith(
      { grader: 'interactive', customGrader: 'inter.py', cases: [plain(1)] },
      'Only accept `.cpp` interactor',
    );
    failsWith(
      { grader: 'interactive', cases: [plain(1)] },
      'Only accept `.cpp` interactor',
    );
    expect(
      init({
        grader: 'signature',
        customGrader: 'entry.cpp',
        customHeader: 'sig.h',
        graderArgs: { allow_main: true },
        cases: [plain(1)],
      }).signature_grader,
    ).toEqual({ entry: 'entry.cpp', header: 'sig.h', allow_main: true });
    failsWith(
      {
        grader: 'signature',
        customGrader: 'entry.cpp',
        customHeader: 'sig.hpp',
        cases: [plain(1)],
      },
      'Only accept `.h` header',
    );
    failsWith(
      {
        grader: 'signature',
        customGrader: 'entry.c',
        customHeader: 'sig.h',
        cases: [plain(1)],
      },
      'Only accept `.cpp` entry',
    );
  });
  it.each([
    ['../x', 'a.out'],
    ['a.inp', '/etc/passwd'],
    ['sub/a.inp', 'a.out'],
    ['input', 'a.out'],
    ['main', 'a.out'],
    ['a.inp', '.stderr'],
  ])(
    'refuses file io names that leave the box or shadow its files: %s, %s',
    (input, output) =>
      failsWith(
        {
          graderArgs: {
            io_method: 'file',
            io_input_file: input,
            io_output_file: output,
          },
          cases: [plain(1)],
        },
        'Input/Output file must be a plain file name.',
      ),
  );

  it('quotes every string, so neither YAML 1.1 nor 1.2 retypes one', () => {
    const hostile = [
      'yes',
      'a\tb',
      '=',
      '<<',
      '1_000',
      '1:30',
      '2024-01-01',
      'a\u0085b',
      '0b101',
      '1 2',
    ];
    expect(
      compile({ cases: [plain(1, { generatorArgs: hostile.join('\n') })] })
        .yaml,
    ).toBe(
      [
        'archive: "tests.zip"',
        'checker: "standard"',
        'test_cases:',
        '  - generator_args:',
        '      - "yes"',
        '      - "a\\tb"',
        '      - "="',
        '      - "<<"',
        '      - "1_000"',
        '      - "1:30"',
        '      - "2024-01-01"',
        '      - "a\\u0085b"',
        '      - "0b101"',
        '      - "1 2"',
        '    in: "1.in"',
        '    out: "1.out"',
        '    points: 1',
        '',
      ].join('\n'),
    );
  });
  it('bounds checker and grader args', () => {
    const deep = (levels: number) => {
      const root: Record<string, unknown> = {};
      let cursor = root;
      for (let level = 0; level < levels; level++)
        cursor = cursor.k = {} as Record<string, unknown>;
      return root;
    };
    const wide = Object.fromEntries(
      Array.from({ length: 50000 }, (_item, index) => [`k${index}`, index]),
    );
    const message = 'Checker arguments are too large.';
    for (const args of [deep(200000), wide, deep(9)]) {
      const started = performance.now();
      failsWith(
        { checker: 'floats', checkerArgs: args, cases: [plain(1)] },
        message,
      );
      failsWith({ graderArgs: args, cases: [plain(1)] }, message);
      failsWith(
        { cases: [plain(1, { checker: 'floats', checkerArgs: args })] },
        message,
      );
      expect(performance.now() - started).toBeLessThan(1000);
    }
    expect(() =>
      compile({ checker: 'floats', checkerArgs: deep(7), cases: [plain(1)] }),
    ).not.toThrow();
    const weights = (count: number) => ({
      checker: 'linematches' as const,
      checkerArgs: { point_distribution: Array<number>(count).fill(1) },
      cases: [plain(1)],
    });
    expect(() => compile(weights(200))).not.toThrow();
    failsWith(weights(201), message);
    failsWith(
      {
        checker: 'floats',
        checkerArgs: { text: 'x'.repeat(9000) },
        cases: [plain(1)],
      },
      message,
    );
  });
  it('validates the custom checker type and keeps files/lang server-derived', () => {
    failsWith(
      {
        checker: 'bridged',
        customChecker: 'chk.cpp',
        checkerArgs: { type: 'nope' },
        cases: [plain(1)],
      },
      'Unknown custom checker type.',
    );
    expect(
      init({
        checker: 'bridged',
        customChecker: 'chk.cpp',
        checkerArgs: {
          files: 'evil',
          lang: 'PY3',
          treat_checker_points_as_percentage: true,
        },
        cases: [plain(1)],
      }).checker,
    ).toEqual({
      name: 'bridged',
      args: {
        files: 'chk.cpp',
        lang: 'CPP17',
        type: 'testlib',
        treat_checker_points_as_percentage: true,
      },
    });
  });
  it('requires safe integers for points and limits', () => {
    failsWith(
      { cases: [plain(1, { points: 1.5 })] },
      'Case #1: points must be an integer.',
    );
    failsWith(
      { cases: [plain(1, { outputLimit: 2 ** 60 })] },
      'Case #1: output limit must be an integer.',
    );
    failsWith(
      { outputPrefix: 0.5, cases: [plain(1)] },
      'Output prefix must be an integer.',
    );
  });
  it('splits generator args like Python splitlines', () => {
    const lines = (generatorArgs: string) =>
      (
        init({ cases: [plain(1, { generatorArgs })] }).test_cases as {
          generator_args: string[];
        }[]
      )[0].generator_args;
    expect(lines('a\r\nb\nc\rd\n')).toEqual(['a', 'b', 'c', 'd']);
    expect(lines('\n')).toEqual(['']);
  });
});
