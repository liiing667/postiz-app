import {
  continueAsNew,
  proxyActivities,
  sleep,
  workflowInfo,
} from '@temporalio/workflow';
import { WebhookDeliveryActivity } from '@gitroom/orchestrator/activities/webhook-delivery.activity';

const { processDueWebhookDeliveries } =
  proxyActivities<WebhookDeliveryActivity>({
    startToCloseTimeout: '2 minute',
    retry: {
      maximumAttempts: 3,
      backoffCoefficient: 1,
      initialInterval: '5 seconds',
    },
  });

/**
 * Durable webhook retry queue. Delivery rows own their status and nextAttemptAt;
 * disabling a webhook cancels those rows in the API before this sweep can pick
 * them up. The short loop also recovers any PENDING row left by a worker crash.
 */
export async function webhookDeliveryWorkflow() {
  let loops = 0;

  while (true) {
    await sleep('15 seconds');
    try {
      await processDueWebhookDeliveries({ limit: 50 });
    } catch (error) {
      // A transient database/Temporal activity failure must not terminate the
      // infinite sweep workflow; the next loop retries due rows.
      console.error('Webhook delivery sweep failed', error);
    }

    // Keep workflow history bounded while retaining the recurring schedule.
    if (++loops >= 240 || workflowInfo().historyLength > 1000) {
      return await continueAsNew<typeof webhookDeliveryWorkflow>();
    }
  }
}
