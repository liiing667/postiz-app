import { Injectable } from '@nestjs/common';
import { Activity, ActivityMethod } from 'nestjs-temporal-core';
import { WebhookDeliveryService } from '@gitroom/nestjs-libraries/database/prisma/webhooks/webhook-delivery.service';

@Injectable()
@Activity()
export class WebhookDeliveryActivity {
  constructor(private readonly _webhookDeliveryService: WebhookDeliveryService) {}

  @ActivityMethod()
  async processDueWebhookDeliveries({ limit = 20 }: { limit?: number } = {}) {
    return this._webhookDeliveryService.processDueDeliveries(limit);
  }

  @ActivityMethod()
  async processWebhookDelivery({ deliveryId }: { deliveryId: string }) {
    return this._webhookDeliveryService.processDelivery(deliveryId);
  }
}
