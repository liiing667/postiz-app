import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, Max, Min } from 'class-validator';

const PUBLISH_TASK_STATUSES = [
  'QUEUED',
  'CLAIMED',
  'PUBLISHED',
  'PENDING',
  'CONFIRMED',
  'COMPLETED',
  'FAILED',
  'UNKNOWN',
  'DEDUPED',
  'SUPERSEDED',
] as const;

export class GetPublishTaskRecordsDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize?: number;

  @IsOptional()
  @IsIn(PUBLISH_TASK_STATUSES)
  state?: (typeof PUBLISH_TASK_STATUSES)[number];

  @IsOptional()
  @IsString()
  postId?: string;

  @IsOptional()
  @IsString()
  search?: string;
}
