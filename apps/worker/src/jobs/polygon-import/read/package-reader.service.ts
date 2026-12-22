import { Injectable } from '@nestjs/common';
import type { ProblemData } from '@libs/database';
import {
  compileInitYaml,
  importOptionsOf,
  ProblemDataError,
} from '@libs/problems';
import type {
  ImportOptions,
  PolygonImportJob,
  XmlElement,
} from '@libs/problems';
import { PolygonImportError } from '../polygon-import.error';
import type {
  CommittedImport,
  ImportedProblem,
  ReadPackage,
} from '../polygon-import.types';
import type { LocalSettings } from './local-edits';
import { packageSettings } from './package-settings';
import { readSources } from './package-sources';
import { PandocService } from './pandoc.service';
import { parseAssets } from './polygon-assets';
import type { PolygonPackage } from './polygon-package';
import {
  mainSolution,
  parseStatements,
  renderStatement,
  withMainSolution,
} from './polygon-statements';
import { planTests } from './polygon-tests';
import type { PlannedTest, TestPlan } from './polygon-tests';
import type { SavedImages } from './saved-images';

/** A standard package has no generated tests; a full one carries every test and answer. */
export const isStandard = (job: PolygonImportJob): boolean =>
  job.polygon?.packageType === 'standard';

function assertTestsShipped(
  pkg: PolygonPackage,
  plan: TestPlan,
  job: PolygonImportJob,
): void {
  if (
    !isStandard(job) &&
    !plan.tests.every(
      (test) => pkg.has(test.inputPath) && pkg.has(test.answerPath),
    )
  )
    throw new PolygonImportError('not full package', 'package_incomplete');
}

/**
 * An update that does not import the tutorial leaves the editorial alone,
 * whatever else is ticked.
 */
const keepsEditorial = (
  job: PolygonImportJob,
  options: ImportOptions,
): boolean => !options.importTutorial && job.mode === 'update';

/**
 * The appended solution source is text `parseStatements` never saw, so the
 * finished editorial gets the editor's limits and the sanitising `solution`
 * style here.
 */
function editorialOf(tutorial: string): ImportedProblem['solution'] {
  const content = tutorial.trim();
  return content
    ? { content, contentHtml: renderStatement(content, 'solution', 'tutorial') }
    : null;
}

function compile(data: ProblemData, tests: PlannedTest[]) {
  try {
    return compileInitYaml(
      data,
      new Set(tests.flatMap((test) => [test.inputName, test.outputName])),
    );
  } catch (error) {
    if (error instanceof ProblemDataError)
      throw new PolygonImportError(`init.yml: ${error.message}`);
    throw error;
  }
}

/** Turns an open package into what the import writes. It saves the statement images and nothing else. */
@Injectable()
export class PackageReader {
  constructor(private readonly pandoc: PandocService) {}

  async read(
    pkg: PolygonPackage,
    job: PolygonImportJob,
    {
      images,
      local,
      committed,
    }: {
      images: SavedImages;
      local: LocalSettings | null;
      committed: CommittedImport | null;
    },
  ): Promise<ReadPackage> {
    const root = await pkg.problemXml();
    const assets = parseAssets(root);
    const options = importOptionsOf(job);
    const plan = planTests(root, options);
    assertTestsShipped(pkg, plan, job);
    const { tutorial, ...statement } = await this.readStatements(
      { root, pkg },
      { job, options },
      images,
    );
    const sources = await readSources({ root, pkg }, assets, local);
    const settings = {
      ...packageSettings(job, { assets, plan, sources }, local),
      ...(committed && {
        values: committed.values,
        localEdits: committed.localEdits,
      }),
    };
    const compiled = compile(settings.values.data, plan.tests);
    return {
      root,
      plan,
      assets,
      sources,
      yaml: compiled.yaml,
      imported: {
        ...statement,
        ...settings.values,
        ...(!keepsEditorial(job, options) && {
          solution: editorialOf(tutorial),
        }),
        data: { ...settings.values.data, cases: compiled.cases },
        settings: settings.recorded,
        localEdits: settings.localEdits,
      },
    };
  }

  private async readStatements(
    { root, pkg }: { root: XmlElement; pkg: PolygonPackage },
    { job, options }: { job: PolygonImportJob; options: ImportOptions },
    images: SavedImages,
  ) {
    const statements = await parseStatements(root, {
      pkg,
      job,
      texToMarkdown: (tex) => this.pandoc.texToMarkdown(tex),
      saveImage: (bytes, name) => images.save(bytes, name),
    });
    if (options.appendMainSolution && !keepsEditorial(job, options)) {
      const solution = await mainSolution(root, pkg);
      statements.tutorial = withMainSolution(
        statements.tutorial,
        solution.code,
        solution.sourceType,
      );
    }
    return statements;
  }
}
