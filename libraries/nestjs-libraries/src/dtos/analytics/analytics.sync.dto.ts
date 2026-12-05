import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsInt,
  IsOptional,
  IsString,
  Max,
  Min,
} from 'class-validator';

export class AnalyticsSyncDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(365)
  date?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize?: number;

  // Opaque cursor returned by the previous page. When omitted, the service
  // uses the durable cursor for the current channel version.
  @IsOptional()
  @IsString()
  cursor?: string;

  // Run every stable page in one request. The analytics button uses this so
  // the chart and post-detail projection are reconciled in one trigger.
  @IsOptional()
  @IsBoolean()
  runAll?: boolean;

  // A reconnect just completed: advance the channel generation and discard
  // the cursor belonging to the previous authorization/sync generation.
  @IsOptional()
  @IsBoolean()
  reconnect?: boolean;

  // Rebuild the current channel-version snapshot even if the durable cursor
  // is already at the end. Used by the explicit "Sync now" action.
  @IsOptional()
  @IsBoolean()
  forceReconcile?: boolean;
}
