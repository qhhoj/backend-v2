import { Module } from '@nestjs/common';
import { JudgingModule } from '@libs/judging';
import { TestGenerationRepository } from './test-generation.repository';
import { TestGenerationService } from './test-generation.service';

@Module({
  imports: [JudgingModule],
  providers: [TestGenerationService, TestGenerationRepository],
  exports: [TestGenerationService],
})
export class TestGenerationModule {}
