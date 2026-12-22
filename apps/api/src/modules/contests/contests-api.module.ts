import { Module } from '@nestjs/common';
import { AuthModule } from '@libs/auth';
import { communityJobs } from '@libs/community';
import { JobsModule, RateLimitService } from '@libs/common';
import { contestJobs } from '@libs/contests';
import { EventsModule } from '../events/events.module';
import { OrganizationsApiModule } from '../organizations/organizations-api.module';
import { OrganizationQuotaModule } from '../organizations/quota/organization-quota.module';
import { ProblemsApiModule } from '../problems/problems-api.module';
import { SubmissionsApiModule } from '../submissions/submissions-api.module';
import { ContestAccessModule } from './core/contest-access.module';
import { BalloonsModule } from './balloons/balloons.module';
import { ExportModule } from './export/export.module';
import { AccountBansModule } from '../users/moderation/account-bans.module';
import { FeedModule } from './feed/feed.module';
import { ContestTagsModule } from './tags/contest-tags.module';
import { GhostsModule } from './ghosts/ghosts.module';
import { ReplayModule } from './replay/replay.module';
import { AnnouncementsRepository } from './announcements/announcements.repository';
import { ContestAnnouncementsController } from './announcements/contest-announcements.controller';
import { ContestAnnouncementsService } from './announcements/contest-announcements.service';
import { ContestBestSubmissionsController } from './best/contest-best-submissions.controller';
import { ContestBestSubmissionsService } from './best/contest-best-submissions.service';
import { ContestBulkController } from './bulk/contest-bulk.controller';
import { ContestBulkService } from './bulk/contest-bulk.service';
import { ContestDataController } from './data/contest-data.controller';
import { ContestDataService } from './data/contest-data.service';
import { ContestActionsService } from './editing/contest-actions.service';
import { OrganizationCreationModule } from '../organizations/creation/organization-creation.module';
import { ContestEditingController } from './editing/contest-editing.controller';
import { OrganizationContestCreationController } from './editing/organization-contest-creation.controller';
import { ContestEditFieldsService } from './editing/contest-edit-fields.service';
import { ContestEditingService } from './editing/contest-editing.service';
import { ContestRemovalRepository } from './editing/contest-removal.repository';
import { ContestRemovalService } from './editing/contest-removal.service';
import { ContestEventsService } from './announcements/contest-events.service';
import { ContestStreamsController } from './announcements/contest-streams.controller';
import { ContestStreamsService } from './announcements/contest-streams.service';
import { ContestParticipationController } from './participation/contest-participation.controller';
import { ContestParticipationService } from './participation/contest-participation.service';
import { ContestDisqualificationService } from './participation/contest-disqualification.service';
import { ParticipationAdminController } from './participation/participation-admin.controller';
import { ParticipationAdminRepository } from './participation/participation-admin.repository';
import { ParticipationAdminService } from './participation/participation-admin.service';
import { ContestProblemOpsController } from './problem-ops/contest-problem-ops.controller';
import { ContestProblemOpsService } from './problem-ops/contest-problem-ops.service';
import { ContestPublishController } from './publish/contest-publish.controller';
import { ContestPublishService } from './publish/contest-publish.service';
import { ContestRatingController } from './rating/contest-rating.controller';
import { ContestRatingService } from './rating/contest-rating.service';
import { ContestRankingController } from './ranking/contest-ranking.controller';
import { ContestRankingService } from './ranking/contest-ranking.service';
import { ContestStatsController } from './stats/contest-stats.controller';
import { ContestStatsRepository } from './stats/contest-stats.repository';
import { ContestStatsService } from './stats/contest-stats.service';
import { ContestSubmissionsController } from './submissions/contest-submissions.controller';
import { ContestSubmissionsService } from './submissions/contest-submissions.service';
import { ContestOrganizationsService } from './core/contest-organizations.service';
import { ContestProblemFactsService } from './core/contest-problem-facts.service';
import { ContestsController } from './core/contests.controller';
import { ContestsService } from './core/contests.service';
import { ContestBoardCacheService } from './core/contest-board-cache.service';
import { SolverCountsService } from './core/solver-counts.service';
import { OfficialRankingController } from './ranking/official-ranking.controller';
import { OfficialRankingService } from './ranking/official-ranking.service';
import { OfficialRankingsRepository } from './ranking/official-rankings.repository';
import { RankingUsersRepository } from './ranking/ranking-users.repository';
import { RatingChangesRepository } from './rating/rating-changes.repository';
import { RankingLinksController } from './ranking/ranking-links.controller';
import { RankingLinksRepository } from './ranking/ranking-links.repository';
import { RankingLinksService } from './ranking/ranking-links.service';

@Module({
  imports: [
    AccountBansModule,
    AuthModule,
    OrganizationCreationModule,
    ContestAccessModule,
    BalloonsModule,
    ExportModule,
    FeedModule,
    ContestTagsModule,
    GhostsModule,
    ReplayModule,
    EventsModule,
    OrganizationsApiModule,
    OrganizationQuotaModule,
    ProblemsApiModule,
    SubmissionsApiModule,
    JobsModule.register(
      contestJobs.rescore,
      contestJobs.finalJudge,
      contestJobs.publish,
      contestJobs.rating,
      contestJobs.data,
      contestJobs.replay,
      contestJobs.export,
      communityJobs.notificationFanout,
    ),
  ],
  // Fastify matches a static segment (`current`) before `:key`, whatever the controller order.
  controllers: [
    ContestAnnouncementsController,
    ContestBestSubmissionsController,
    ContestBulkController,
    ContestDataController,
    ContestEditingController,
    OrganizationContestCreationController,
    ContestParticipationController,
    ContestProblemOpsController,
    ContestPublishController,
    ContestRankingController,
    ContestRatingController,
    ContestStatsController,
    ContestStreamsController,
    ContestSubmissionsController,
    ContestsController,
    OfficialRankingController,
    ParticipationAdminController,
    RankingLinksController,
  ],
  providers: [
    AnnouncementsRepository,
    ContestActionsService,
    ContestBestSubmissionsService,
    ContestBulkService,
    ContestAnnouncementsService,
    ContestDataService,
    ContestEventsService,
    ContestStreamsService,
    ContestsService,
    ContestOrganizationsService,
    ContestProblemFactsService,
    ContestEditFieldsService,
    ContestEditingService,
    ContestParticipationService,
    ContestDisqualificationService,
    ContestProblemOpsService,
    ContestPublishService,
    ContestRemovalRepository,
    ContestRemovalService,
    ContestRankingService,
    ContestRatingService,
    ContestStatsRepository,
    ContestStatsService,
    ContestSubmissionsService,
    OfficialRankingService,
    OfficialRankingsRepository,
    ParticipationAdminRepository,
    ParticipationAdminService,
    RankingLinksRepository,
    RankingUsersRepository,
    RatingChangesRepository,
    RankingLinksService,
    RateLimitService,
    SolverCountsService,
    ContestBoardCacheService,
  ],
  // The sync API (`SyncModule`) writes and reads contests through these.
  exports: [
    ContestEditingService,
    ContestRemovalRepository,
    ContestEditFieldsService,
    ContestRankingService,
  ],
})
export class ContestsApiModule {}
