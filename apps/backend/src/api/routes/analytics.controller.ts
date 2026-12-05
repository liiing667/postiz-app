import {
  Body,
  Controller,
  Get,
  NotFoundException,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import { Organization } from '@prisma/client';
import { GetOrgFromRequest } from '@gitroom/nestjs-libraries/user/org.from.request';
import { ApiTags } from '@nestjs/swagger';
import { IntegrationService } from '@gitroom/nestjs-libraries/database/prisma/integrations/integration.service';
import { PostsService } from '@gitroom/nestjs-libraries/database/prisma/posts/posts.service';
import { AnalyticsSyncService } from '@gitroom/nestjs-libraries/database/prisma/analytics/analytics.sync.service';
import { AnalyticsSyncDto } from '@gitroom/nestjs-libraries/dtos/analytics/analytics.sync.dto';
import { IntegrationManager } from '@gitroom/nestjs-libraries/integrations/integration.manager';

@ApiTags('Analytics')
@Controller('/analytics')
export class AnalyticsController {
  constructor(
    private _integrationService: IntegrationService,
    private _postsService: PostsService,
    private _analyticsSyncService: AnalyticsSyncService,
    private _integrationManager: IntegrationManager
  ) {}

  @Post('/:integration/sync')
  async syncIntegration(
    @GetOrgFromRequest() org: Organization,
    @Param('integration') integration: string,
    @Body() dto: AnalyticsSyncDto
  ) {
    const channel = await this._integrationService.getIntegrationById(
      org.id,
      integration
    );
    const provider = channel
      ? this._integrationManager.getSocialIntegration(
          channel.providerIdentifier
        )
      : undefined;

    if (
      !channel ||
      channel.deletedAt ||
      channel.disabled ||
      channel.refreshNeeded ||
      !provider?.postAnalytics
    ) {
      throw new NotFoundException(
        'Analytics channel is not available for post synchronization'
      );
    }

    return this._analyticsSyncService.syncChannelAnalytics(
      org.id,
      integration,
      dto || {},
      {
        loadPostMetrics: (post) =>
          this._postsService.checkPostAnalytics(
            org.id,
            post.id,
            dto?.date || 7
          ),
      }
    );
  }

  @Get('/:integration')
  async getIntegration(
    @GetOrgFromRequest() org: Organization,
    @Param('integration') integration: string,
    @Query('date') date: string
  ) {
    return this._integrationService.checkAnalytics(org, integration, date);
  }

  @Get('/:integration/posts')
  async getIntegrationPosts(
    @GetOrgFromRequest() org: Organization,
    @Param('integration') integration: string,
    @Query('date') date: string
  ) {
    return this._postsService.getChannelPostsAnalytics(
      org.id,
      integration,
      +date
    );
  }

  @Get('/post/:postId')
  async getPostAnalytics(
    @GetOrgFromRequest() org: Organization,
    @Param('postId') postId: string,
    @Query('date') date: string
  ) {
    return this._postsService.checkPostAnalytics(org.id, postId, +date);
  }
}
