import { Module } from '@nestjs/common';
import { AuthModule } from '@libs/auth';
import { SharedApiModule } from '../shared/shared-api.module';
import { TagGroupsQuerier } from './tag-groups.querier';
import { TagProblemsRepository } from './tag-problems.repository';
import { TagsController } from './tags.controller';
import { TagsQuerier } from './tags.querier';
import { TagsService } from './tags.service';

@Module({
  imports: [AuthModule, SharedApiModule],
  controllers: [TagsController],
  providers: [
    TagGroupsQuerier,
    TagsQuerier,
    TagProblemsRepository,
    TagsService,
  ],
  exports: [TagProblemsRepository],
})
export class TagsApiModule {}
