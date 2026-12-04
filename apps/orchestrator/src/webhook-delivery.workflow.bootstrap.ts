import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { TemporalService } from 'nestjs-temporal-core';

@Injectable()
export class WebhookDeliveryWorkflowBootstrap implements OnModuleInit {
  private readonly logger = new Logger('WebhookDeliveryWorkflow');

  constructor(private readonly _temporalService: TemporalService) {}

  async onModuleInit(): Promise<void> {
    if (process.env.WEBHOOK_DELIVERY_SWEEP === 'false') {
      return;
    }

    try {
      // The fixed workflow ID makes this idempotent across orchestrator
      // replicas and restarts. A second starter simply finds the workflow
      // already running; the durable rows + claim locks do the rest.
      await this._temporalService.client
        ?.getRawClient()
        ?.workflow?.start('webhookDeliveryWorkflow', {
          workflowId: 'webhook-delivery-workflow',
          taskQueue: 'main',
        });
    } catch (error) {
      this.logger.warn(
        `Webhook delivery sweep is already running or Temporal is unavailable: ${
          (error as Error)?.message || error
        }`
      );
    }
  }
}
