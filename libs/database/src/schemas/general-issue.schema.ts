import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { baseSchemaOptions, IdProp } from '../schema';

/**
 * The page that a general ticket is about. The api allows only `http(s)` URLs.
 */
@Schema({ ...baseSchemaOptions, collection: 'generalIssues' })
export class GeneralIssue {
  @IdProp() _id!: string;
  @Prop({ required: true, maxlength: 200 }) issueUrl!: string;
  createdAt!: Date;
  updatedAt!: Date;
}
export const GeneralIssueSchema = SchemaFactory.createForClass(GeneralIssue);
