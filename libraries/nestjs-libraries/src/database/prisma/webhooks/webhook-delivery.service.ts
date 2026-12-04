import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { NotificationsRepository } from '@gitroom/nestjs-libraries/database/prisma/notifications/notifications.repository';
import { getSsrfSafeDispatcher } from '@gitroom/nestjs-libraries/dtos/webhooks/ssrf.safe.dispatcher';
import { WebhooksRepository } from './webhooks.repository';
import { WebhookDeliveryRepository } from './webhook-delivery.repository';
import {
  buildWebhookSignatureHeaders,
  createWebhookEventId,
  getWebhookRetryDelayMs,
  hashWebhookBody,
  POSTIZ_WEBHOOK_SIGNATURE_HEADER,
  resolveWebhookDeliveryStatus,
  toSignatureTimestamp,
  truncateWebhookText,
  WEBHOOK_DELIVERY_SUCCESS,
  WEBHOOK_DELIVERY_CANCELLED,
} from './webhook-delivery';

interface DispatchPostPublishedParams {
  organizationId: string;
  integrationId: string;
  postId: string;
  posts: unknown;
}

interface SignedSendResult {
  ok: boolean;
  statusCode: number | null;
  responseBody: string | null;
  error: string | null;
  durationMs: number;
}

@Injectable()
export class WebhookDeliveryService {
  constructor(
    private readonly _webhooksRepository: WebhooksRepository,
    private readonly _deliveryRepository: WebhookDeliveryRepository,
    private readonly _notificationsRepository: NotificationsRepository
  ) {}

  listEvents(
    organizationId: string,
    filters: { webhookId?: string; status?: string; eventId?: string }
  ) {
    return this._deliveryRepository.listEvents(organizationId, filters);
  }

  async getEvent(organizationId: string, idOrEventId: string) {
    const event = await this._deliveryRepository.findEventForOrg(
      organizationId,
      idOrEventId
    );
    if (!event) {
      throw new NotFoundException('Webhook event was not found');
    }
    return event;
  }

  async getWebhookSigningSecret(organizationId: string, webhookId: string) {
    const webhook = await this._webhooksRepository.getSigningSecret(
      organizationId,
      webhookId
    );
    if (!webhook) {
      throw new NotFoundException('Webhook was not found');
    }
    const signingSecret =
      webhook.signingSecret ||
      (await this._webhooksRepository.ensureSigningSecret(
        webhookId,
        organizationId
      ));
    return { id: webhookId, signingSecret };
  }

  async setWebhookActive(organizationId: string, webhookId: string, active: boolean) {
    const webhook = await this._webhooksRepository.getWebhookForOrg(
      organizationId,
      webhookId
    );
    if (!webhook) {
      throw new NotFoundException('Webhook was not found');
    }

    await this._webhooksRepository.setActive(organizationId, webhookId, active);

    if (!active) {
      const cancelled = await this._deliveryRepository.cancelForWebhook(
        webhookId,
        'Webhook was disabled'
      );
      const eventCount = new Set(cancelled.map((item) => item.eventRecordId)).size;
      const content = cancelled.length
        ? `Webhook "${webhook.name}" was disabled. ${cancelled.length} queued or retrying delivery(ies) for ${eventCount} event(s) were cancelled and will not be delivered. The event records remain available.`
        : `Webhook "${webhook.name}" was disabled. There were no queued deliveries to cancel.`;
      await this.notify(
        organizationId,
        content,
        `/settings?tab=webhooks&webhookId=${encodeURIComponent(webhookId)}`
      );
      return {
        id: webhookId,
        active: false,
        cancelledDeliveries: cancelled.length,
        cancelledEvents: eventCount,
      };
    }

    await this.notify(
      organizationId,
      `Webhook "${webhook.name}" is enabled. New platform events will be delivered using stable event IDs and signatures. Previously cancelled deliveries stay terminal until explicitly retried.`,
      `/settings?tab=webhooks&webhookId=${encodeURIComponent(webhookId)}`
    );
    return { id: webhookId, active: true, cancelledDeliveries: 0, cancelledEvents: 0 };
  }

  async deleteWebhook(organizationId: string, webhookId: string) {
    const webhook = await this._webhooksRepository.getWebhookForOrg(
      organizationId,
      webhookId
    );
    if (!webhook) {
      throw new NotFoundException('Webhook was not found');
    }

    await this._webhooksRepository.deleteWebhook(organizationId, webhookId);
    const cancelled = await this._deliveryRepository.cancelForWebhook(
      webhookId,
      'Webhook was deleted'
    );
    await this.notify(
      organizationId,
      `Webhook "${webhook.name}" was deleted. ${cancelled.length} queued or retrying delivery(ies) were cancelled.`,
      `/settings?tab=webhooks`
    );
    return { id: webhookId, deleted: true, cancelledDeliveries: cancelled.length };
  }

  async retryDelivery(organizationId: string, deliveryId: string) {
    const delivery = await this._deliveryRepository.getDelivery(deliveryId);
    if (!delivery || delivery.event.organizationId !== organizationId) {
      throw new NotFoundException('Webhook delivery was not found');
    }
    if (delivery.webhook.deletedAt || !delivery.webhook.active) {
      throw new BadRequestException('Enable the webhook before retrying its delivery.');
    }

    await this._deliveryRepository.resetDeliveryForRetry(deliveryId);
    return this.processDelivery(deliveryId);
  }

  async triggerTestWebhook(organizationId: string, webhookId: string) {
    const webhook = await this._webhooksRepository.getWebhookForOrg(
      organizationId,
      webhookId
    );
    if (!webhook) {
      throw new NotFoundException('Webhook was not found');
    }
    if (webhook.deletedAt || !webhook.active) {
      throw new BadRequestException('Enable the webhook before sending a test event.');
    }

    const sentAt = new Date();
    const payload = {
      event: 'webhook.test',
      eventName: 'Webhook connectivity test',
      webhookId,
      webhookName: webhook.name,
      sentAt: sentAt.toISOString(),
      message: 'Postiz webhook test event',
    };
    const rawBody = JSON.stringify(payload);
    const timestamp = toSignatureTimestamp(sentAt);
    const event = await this._deliveryRepository.createEvent({
      eventId: createWebhookEventId(),
      organizationId,
      type: 'webhook.test',
      eventKey: `webhook-test:${webhookId}:${sentAt.getTime()}`,
      payload,
      rawBody,
      bodySha256: hashWebhookBody(rawBody),
      signatureTimestamp: timestamp,
    });
    const delivery = await this._deliveryRepository.createDelivery({
      eventRecordId: event.id,
      webhookId,
    });
    const result = await this.processDelivery(delivery.id);
    return { eventId: event.eventId, eventRecordId: event.id, deliveryId: delivery.id, result };
  }

  async sendAdHocWebhook(url: string, body: unknown, secret?: string) {
    const rawBody = typeof body === 'string' ? body : JSON.stringify(body ?? {});
    const signingSecret =
      secret || process.env.WEBHOOK_SIGNING_SECRET || process.env.JWT_SECRET || '';
    const headers = signingSecret
      ? buildWebhookSignatureHeaders({
          eventId: createWebhookEventId(),
          rawBody,
          secret: signingSecret,
        })
      : { 'Content-Type': 'application/json' };

    const result = await this.sendSignedRequest({ url, rawBody, headers });
    return {
      send: result.ok,
      statusCode: result.statusCode,
      ...(signingSecret ? { signatureHeaders: headers } : {}),
    };
  }

  async dispatchPostPublished(params: DispatchPostPublishedParams) {
    const webhooks = await this._webhooksRepository.getActiveWebhooks(
      params.organizationId,
      params.integrationId
    );
    if (!webhooks.length) {
      return { events: 0, deliveries: 0, results: [] };
    }

    const rawBody = JSON.stringify(params.posts ?? []);
    const timestamp = toSignatureTimestamp(new Date());
    const type = 'post.published';
    const eventKey = `post.published:${params.postId}:${params.integrationId}`;

    let event = await this._deliveryRepository.findEventByStableKey(
      params.organizationId,
      type,
      eventKey
    );
    if (!event) {
      try {
        event = await this._deliveryRepository.createEvent({
          eventId: createWebhookEventId(),
          organizationId: params.organizationId,
          type,
          eventKey,
          postId: params.postId,
          integrationId: params.integrationId,
          payload: params.posts,
          rawBody,
          bodySha256: hashWebhookBody(rawBody),
          signatureTimestamp: timestamp,
        });
      } catch (error) {
        if (!this.isUniqueConstraintError(error)) {
          throw error;
        }
        event = await this._deliveryRepository.findEventByStableKey(
          params.organizationId,
          type,
          eventKey
        );
      }
    }

    if (!event) {
      throw new Error('Unable to create or load webhook event');
    }

    const deliveries = [];
    for (const webhook of webhooks) {
      let delivery = await this._deliveryRepository.findDeliveryByEventAndWebhook(
        event.id,
        webhook.id
      );
      if (!delivery) {
        try {
          delivery = await this._deliveryRepository.createDelivery({
            eventRecordId: event.id,
            webhookId: webhook.id,
          });
        } catch (error) {
          if (!this.isUniqueConstraintError(error)) {
            throw error;
          }
          delivery = await this._deliveryRepository.findDeliveryByEventAndWebhook(
            event.id,
            webhook.id
          );
        }
      }
      if (delivery) {
        deliveries.push(delivery);
      }
    }

    const results = await Promise.all(
      deliveries.map((delivery) =>
        this.processDelivery(delivery.id).catch((error) => ({
          deliveryId: delivery.id,
          status: 'ERROR',
          error: (error as Error)?.message || 'Webhook dispatch failed',
        }))
      )
    );

    return {
      eventId: event.eventId,
      eventRecordId: event.id,
      events: 1,
      deliveries: deliveries.length,
      results,
    };
  }

  async processDueDeliveries(limit = 20) {
    const due = await this._deliveryRepository.listDueDeliveries(limit);
    const results = await Promise.all(
      due.map((delivery) =>
        this.processDelivery(delivery.id).catch((error) => ({
          deliveryId: delivery.id,
          status: 'ERROR',
          error: (error as Error)?.message || 'Webhook retry failed',
        }))
      )
    );
    return { processed: due.length, results };
  }

  async processDelivery(deliveryId: string) {
    const before = await this._deliveryRepository.getDelivery(deliveryId);
    if (!before) {
      return { deliveryId, status: 'MISSING' };
    }
    if (before.status === WEBHOOK_DELIVERY_SUCCESS) {
      return { deliveryId, status: before.status, attempt: before.attempt };
    }
    if (before.status === 'CANCELLED') {
      return { deliveryId, status: 'CANCELLED', attempt: before.attempt };
    }
    if (before.webhook.deletedAt || !before.webhook.active) {
      await this._deliveryRepository.cancelForWebhook(
        before.webhookId,
        'Webhook is disabled or deleted'
      );
      return { deliveryId, status: 'CANCELLED' };
    }

    const claimed = await this._deliveryRepository.claimDelivery(
      deliveryId,
      `backend:${process.pid}`
    );
    if (!claimed) {
      const current = await this._deliveryRepository.getDelivery(deliveryId);
      return {
        deliveryId,
        status: current?.status || 'LOCKED',
        attempt: current?.attempt,
        skipped: true,
      };
    }

    const { event, webhook } = claimed;
    const secret = await this._webhooksRepository.ensureSigningSecret(
      webhook.id,
      event.organizationId
    );
    const headers = buildWebhookSignatureHeaders({
      eventId: event.eventId,
      rawBody: event.rawBody,
      secret,
      timestamp: event.signatureTimestamp,
    });

    const sendResult = await this.sendSignedRequest({
      url: webhook.url,
      rawBody: event.rawBody,
      headers,
    });
    const decision = resolveWebhookDeliveryStatus({
      ok: sendResult.ok,
      statusCode: sendResult.statusCode,
      attempt: claimed.attempt,
      maxAttempts: claimed.maxAttempts,
    });

    await this._deliveryRepository.createAttempt({
      deliveryId,
      attempt: claimed.attempt,
      eventId: event.eventId,
      requestHeaders: { ...headers, 'content-type': 'application/json' },
      bodySha256: event.bodySha256,
      timestamp: event.signatureTimestamp,
      signature: headers[POSTIZ_WEBHOOK_SIGNATURE_HEADER],
      statusCode: sendResult.statusCode,
      success: decision === WEBHOOK_DELIVERY_SUCCESS,
      error: sendResult.error,
      durationMs: sendResult.durationMs,
    });

    let finishedDelivery;
    if (decision === WEBHOOK_DELIVERY_SUCCESS) {
      finishedDelivery = await this._deliveryRepository.finishDelivery(deliveryId, {
        status: WEBHOOK_DELIVERY_SUCCESS,
        responseStatus: sendResult.statusCode,
        responseBody: sendResult.responseBody,
        lastError: null,
        nextAttemptAt: null,
        completedAt: new Date(),
      });
      if (finishedDelivery?.status !== WEBHOOK_DELIVERY_CANCELLED && claimed.attempt > 1) {
        await this.notify(
          event.organizationId,
          `Webhook "${webhook.name}" retry ${claimed.attempt}/${claimed.maxAttempts} for event ${event.eventId} succeeded. The receiver accepted the same stable event ID and signature.`,
          `/settings?tab=webhooks&eventId=${encodeURIComponent(event.id)}`
        );
      }
    } else if (decision === 'PENDING') {
      const delayMs = getWebhookRetryDelayMs(claimed.attempt);
      const nextAttemptAt = new Date(Date.now() + delayMs);
      const reason = sendResult.error || `HTTP ${sendResult.statusCode || 0}`;
      finishedDelivery = await this._deliveryRepository.finishDelivery(deliveryId, {
        status: 'PENDING',
        responseStatus: sendResult.statusCode,
        responseBody: sendResult.responseBody,
        lastError: truncateWebhookText(reason),
        nextAttemptAt,
        completedAt: null,
      });
      if (finishedDelivery?.status !== WEBHOOK_DELIVERY_CANCELLED) {
        await this.notify(
          event.organizationId,
          `Webhook "${webhook.name}" event ${event.eventId} attempt ${claimed.attempt}/${claimed.maxAttempts} failed (${reason}). Retry is scheduled; the event ID, body and signature timestamp stay unchanged.`,
          `/settings?tab=webhooks&eventId=${encodeURIComponent(event.id)}`
        );
      }
    } else {
      const reason = sendResult.error || `HTTP ${sendResult.statusCode || 0}`;
      finishedDelivery = await this._deliveryRepository.finishDelivery(deliveryId, {
        status: 'FAILED',
        responseStatus: sendResult.statusCode,
        responseBody: sendResult.responseBody,
        lastError: truncateWebhookText(reason),
        nextAttemptAt: null,
        completedAt: new Date(),
      });
      if (finishedDelivery?.status !== WEBHOOK_DELIVERY_CANCELLED) {
        await this.notify(
          event.organizationId,
          `Webhook "${webhook.name}" event ${event.eventId} reached a failed terminal state after ${claimed.attempt} attempt(s): ${reason}.`,
          `/settings?tab=webhooks&eventId=${encodeURIComponent(event.id)}`
        );
      }
    }

    await this._deliveryRepository.refreshEventStatus(event.id);
    return {
      deliveryId,
      eventId: event.eventId,
      status: finishedDelivery?.status || decision,
      attempt: claimed.attempt,
      maxAttempts: claimed.maxAttempts,
      statusCode: sendResult.statusCode,
      nextAttemptAt: decision === 'PENDING' ? new Date(Date.now() + getWebhookRetryDelayMs(claimed.attempt)).toISOString() : null,
    };
  }

  private async sendSignedRequest(params: {
    url: string;
    rawBody: string;
    headers: Record<string, string>;
  }): Promise<SignedSendResult> {
    const timeoutMs = Number(process.env.WEBHOOK_DELIVERY_TIMEOUT_MS) || 15_000;
    const controller = new AbortController();
    const timeout = setTimeout(() => {
      controller.abort(new Error('Webhook request timed out'));
    }, timeoutMs);
    const startedAt = Date.now();

    try {
      const response = await fetch(params.url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...params.headers,
        },
        body: params.rawBody,
        signal: controller.signal,
        // @ts-ignore — undici dispatcher is not in the DOM fetch types.
        dispatcher: getSsrfSafeDispatcher(),
      });
      const responseBody = await response.text().catch(() => '');
      return {
        ok: response.ok,
        statusCode: response.status,
        responseBody: truncateWebhookText(responseBody),
        error: response.ok ? null : `Webhook receiver returned HTTP ${response.status}`,
        durationMs: Date.now() - startedAt,
      };
    } catch (error) {
      const aborted = controller.signal.aborted;
      return {
        ok: false,
        statusCode: 0,
        responseBody: null,
        error: aborted
          ? 'Webhook request timed out'
          : (error as Error)?.message || 'Webhook request failed',
        durationMs: Date.now() - startedAt,
      };
    } finally {
      clearTimeout(timeout);
    }
  }

  private async notify(organizationId: string, content: string, link?: string) {
    try {
      await this._notificationsRepository.createNotification(
        organizationId,
        content,
        link
      );
    } catch (error) {
      console.error('Could not create webhook notification', error);
    }
  }

  private isUniqueConstraintError(error: unknown): boolean {
    return (
      typeof error === 'object' &&
      error !== null &&
      ('code' in error && (error as { code?: string }).code === 'P2002')
    );
  }
}
