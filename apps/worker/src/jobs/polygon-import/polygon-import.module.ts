import { Module } from '@nestjs/common';
import { JobsModule } from '@libs/common';
import { judgingJobs } from '@libs/judging';
import { DiscordWebhooksModule } from '@libs/community';
import {
  problemJobs,
  ProblemFilesModule,
  QuotaLedgerModule,
} from '@libs/problems';
import { ActivePrincipalRepository } from '../active-principal.repository';
import { TestGenerationModule } from '../test-generation/test-generation.module';
import { ImportChecks } from './check/import-checks.service';
import { ImportTargetRepository } from './check/import-target.repository';
import { RunningContestsRepository } from './check/running-contests.repository';
import { AnnouncementRepository } from './follow-up/announcement.repository';
import { ImportFollowUp } from './follow-up/import-follow-up.service';
import { ImportSourceChecks } from './follow-up/import-source-checks';
import { StandardPackageTests } from './generate/standard-package-tests';
import { ImportQuota } from './import-quota.service';
import { PolygonImportProcessor } from './polygon-import.processor';
import { PolygonImportService } from './polygon-import.service';
import { PolygonSyncRunsRepository } from './polygon-sync-runs.repository';
import { LocalSettingsReader } from './read/local-settings-reader.service';
import { PackageDownload } from './read/package-download.service';
import { PackageReader } from './read/package-reader.service';
import { PandocService } from './read/pandoc.service';
import { CommittedImportRepository } from './write/committed-import.repository';
import { DataFilesWriter } from './write/data-files-writer.service';
import { ImportedProblemRepository } from './write/imported-problem.repository';
import { NewProblemCatalogRepository } from './write/new-problem-catalog.repository';
import { ProblemWriter } from './write/problem-writer.service';

@Module({
  imports: [
    TestGenerationModule,
    ProblemFilesModule,
    QuotaLedgerModule,
    DiscordWebhooksModule,
    JobsModule.register(
      problemJobs.polygonImport,
      problemJobs.pdf,
      problemJobs.sourceCheck,
      judgingJobs.problemRescore,
    ),
  ],
  providers: [
    PolygonImportProcessor,
    PolygonImportService,
    PolygonSyncRunsRepository,
    ActivePrincipalRepository,
    ImportChecks,
    ImportTargetRepository,
    RunningContestsRepository,
    ImportQuota,
    PackageDownload,
    LocalSettingsReader,
    PandocService,
    PackageReader,
    StandardPackageTests,
    CommittedImportRepository,
    ProblemWriter,
    ImportedProblemRepository,
    NewProblemCatalogRepository,
    DataFilesWriter,
    ImportFollowUp,
    ImportSourceChecks,
    AnnouncementRepository,
  ],
})
export class PolygonImportModule {}
