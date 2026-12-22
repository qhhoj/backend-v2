import { ApiProperty } from '@nestjs/swagger';

export class SocialLinksResponse {
  /**
   * Slugs of the providers linked to the account. A link to an unsupported
   * provider keeps its stored name.
   */
  @ApiProperty({ type: [String] })
  providers!: string[];
}
