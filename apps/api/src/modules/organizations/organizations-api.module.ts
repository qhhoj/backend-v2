import { Module } from '@nestjs/common';
import { AuthModule } from '@libs/auth';
import { JobsModule, RateLimitService } from '@libs/common';
import { communityJobs, NotificationsModule } from '@libs/community';
import { ProblemsApiModule } from '../problems/problems-api.module';
import { SubmissionsApiModule } from '../submissions/submissions-api.module';
import { OrganizationCreationModule } from './creation/organization-creation.module';
import { OrganizationEditingController } from './editing/organization-editing.controller';
import { OrganizationEditingService } from './editing/organization-editing.service';
import { OrganizationDeletionService } from './editing/organization-deletion.service';
import { OrganizationUnlinkRepository } from './editing/organization-unlink.repository';
import { OrganizationRevisionsService } from './editing/organization-revisions.service';
import { OrganizationToolsService } from './editing/organization-tools.service';
import { OrganizationRequestQueueController } from './requests/organization-request-queue.controller';
import { OrganizationRequestQueueService } from './requests/organization-request-queue.service';
import { OrganizationRequestsController } from './requests/organization-requests.controller';
import { OrganizationRequestsService } from './requests/organization-requests.service';
import { MembershipController } from './membership/membership.controller';
import { MembershipService } from './membership/membership.service';
import { MemberAdmission } from './core/member-admission.service';
import { OrganizationAdminsService } from './core/organization-admins.service';
import { OrganizationMembersRepository } from './core/organization-members.repository';
import { OrganizationRequestsRepository } from './core/organization-requests.repository';
import { OrganizationPointsService } from './core/organization-points.service';
import { OrganizationsController } from './core/organizations.controller';
import { OrganizationsRepository } from './core/organizations.repository';
import { OrganizationsService } from './core/organizations.service';
import { OrganizationQuotaModule } from './quota/organization-quota.module';
import { ArchiveNoticeController } from './problems/archive-notice.controller';
import { ArchiveNoticeService } from './problems/archive-notice.service';
import { OrganizationProblemBulkController } from './problems/organization-problem-bulk.controller';
import { OrganizationProblemBulkService } from './problems/organization-problem-bulk.service';
import { OrganizationProblemsController } from './problems/organization-problems.controller';
import { OrganizationProblemsRepository } from './problems/organization-problems.repository';
import { OrganizationProblemsService } from './problems/organization-problems.service';
import { ProblemTagsController } from './problem-tags/problem-tags.controller';
import { ProblemTagsRepository } from './problem-tags/problem-tags.repository';
import { ProblemTagsService } from './problem-tags/problem-tags.service';
import { OrganizationSubmissionsController } from './submissions/organization-submissions.controller';
import { OrganizationSubmissionsService } from './submissions/organization-submissions.service';
import { OrganizationUsageController } from './usage/organization-usage.controller';
import { OrganizationUsageRepository } from './usage/organization-usage.repository';
import { OrganizationUsageService } from './usage/organization-usage.service';

@Module({
  imports: [
    AuthModule,
    NotificationsModule,
    ProblemsApiModule,
    SubmissionsApiModule,
    OrganizationQuotaModule,
    OrganizationCreationModule,
    JobsModule.register(communityJobs.organizationPoints),
  ],
  controllers: [
    OrganizationsController,
    OrganizationEditingController,
    MembershipController,
    OrganizationRequestsController,
    OrganizationRequestQueueController,
    ProblemTagsController,
    OrganizationProblemsController,
    OrganizationProblemBulkController,
    ArchiveNoticeController,
    OrganizationUsageController,
    OrganizationSubmissionsController,
  ],
  providers: [
    OrganizationsRepository,
    OrganizationRequestsRepository,
    MemberAdmission,
    OrganizationAdminsService,
    OrganizationMembersRepository,
    OrganizationPointsService,
    OrganizationsService,
    OrganizationEditingService,
    OrganizationDeletionService,
    OrganizationUnlinkRepository,
    OrganizationRevisionsService,
    OrganizationToolsService,
    MembershipService,
    OrganizationRequestsService,
    OrganizationRequestQueueService,
    RateLimitService,
    ProblemTagsRepository,
    ProblemTagsService,
    OrganizationProblemsRepository,
    OrganizationProblemsService,
    OrganizationProblemBulkService,
    ArchiveNoticeService,
    OrganizationUsageRepository,
    OrganizationUsageService,
    OrganizationSubmissionsService,
  ],
  exports: [
    OrganizationsRepository,
    OrganizationRequestsRepository,
    MemberAdmission,
    OrganizationAdminsService,
    OrganizationMembersRepository,
    OrganizationPointsService,
    OrganizationsService,
    OrganizationQuotaModule,
  ],
})
export class OrganizationsApiModule {}
