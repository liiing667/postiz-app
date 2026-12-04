import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { GetOrgFromRequest } from '@gitroom/nestjs-libraries/user/org.from.request';
import { Organization } from '@prisma/client';
import { ApiTags } from '@nestjs/swagger';
import { WebhooksService } from '@gitroom/nestjs-libraries/database/prisma/webhooks/webhooks.service';
import { WebhookDeliveryService } from '@gitroom/nestjs-libraries/database/prisma/webhooks/webhook-delivery.service';
import { CheckPolicies } from '@gitroom/backend/services/auth/permissions/permissions.ability';
import {
  OnlyURL,
  UpdateDto,
  WebhookActiveDto,
  WebhookEventsQueryDto,
  WebhooksDto,
} from '@gitroom/nestjs-libraries/dtos/webhooks/webhooks.dto';
import { AuthorizationActions, Sections } from '@gitroom/backend/services/auth/permissions/permission.exception.class';

@ApiTags('Webhooks')
@Controller('/webhooks')
export class WebhookController {
  constructor(
    private _webhooksService: WebhooksService,
    private _webhookDeliveryService: WebhookDeliveryService
  ) {}

  @Get('/')
  async getStatistics(@GetOrgFromRequest() org: Organization) {
    return this._webhooksService.getWebhooks(org.id);
  }

  @Get('/events')
  async getEvents(
    @GetOrgFromRequest() org: Organization,
    @Query() query: WebhookEventsQueryDto
  ) {
    return this._webhookDeliveryService.listEvents(org.id, query);
  }

  @Get('/events/:id')
  async getEvent(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string
  ) {
    return this._webhookDeliveryService.getEvent(org.id, id);
  }

  @Get('/:id/secret')
  async getWebhookSecret(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string
  ) {
    return this._webhookDeliveryService.getWebhookSigningSecret(org.id, id);
  }

  @Post('/')
  @CheckPolicies([AuthorizationActions.Create, Sections.WEBHOOKS])
  async createAWebhook(
    @GetOrgFromRequest() org: Organization,
    @Body() body: WebhooksDto
  ) {
    return this._webhooksService.createWebhook(org.id, body);
  }

  @Put('/')
  async updateWebhook(
    @GetOrgFromRequest() org: Organization,
    @Body() body: UpdateDto
  ) {
    return this._webhooksService.createWebhook(org.id, body);
  }

  @Delete('/:id')
  async deleteWebhook(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string
  ) {
    return this._webhookDeliveryService.deleteWebhook(org.id, id);
  }

  @Post('/:id/active')
  async setActive(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string,
    @Body() body: WebhookActiveDto
  ) {
    return this._webhookDeliveryService.setWebhookActive(org.id, id, body.active);
  }

  @Post('/:id/test')
  async sendTestWebhook(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string
  ) {
    return this._webhookDeliveryService.triggerTestWebhook(org.id, id);
  }

  @Post('/deliveries/:id/retry')
  async retryDelivery(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string
  ) {
    return this._webhookDeliveryService.retryDelivery(org.id, id);
  }

  @Post('/send')
  async sendWebhook(@Body() body: any, @Query() query: OnlyURL) {
    return this._webhookDeliveryService.sendAdHocWebhook(query.url, body);
  }
}
