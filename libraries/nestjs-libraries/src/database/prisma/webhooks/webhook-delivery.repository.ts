import { Injectable } from '@nestjs/common';
import { PrismaRepository } from '@gitroom/nestjs-libraries/database/prisma/prisma.service';
import {
  aggregateWebhookEventStatus,
  WEBHOOK_DELIVERY_CANCELLED,
  WEBHOOK_DELIVERY_QUEUED,
  WEBHOOK_DELIVERY_PENDING,
  WEBHOOK_DELIVERING,
} from './webhook-delivery';

const ACTIVE_DELIVERY_STATUSES = [
  WEBHOOK_DELIVERY_QUEUED,
  WEBHOOK_DELIVERY_PENDING,
  WEBHOOK_DELIVERING,
] as const;

@Injectable()
export class WebhookDeliveryRepository {
  constructor(
    private _events: PrismaRepository<'webhookEvent'>,
    private _deliveries: PrismaRepository<'webhookDelivery'>,
    private _attempts: PrismaRepository<'webhookDeliveryAttempt'>
  ) {}

  async findEventByStableKey(
    organizationId: string,
    type: string,
    eventKey: string
  ) {
    return this._events.model.webhookEvent.findFirst({
      where: { organizationId, type, eventKey },
      include: this.eventInclude(),
    });
  }

  findEventForOrg(organizationId: string, idOrEventId: string) {
    return this._events.model.webhookEvent.findFirst({
      where: {
        organizationId,
        OR: [{ id: idOrEventId }, { eventId: idOrEventId }],
      },
      include: this.eventInclude(true),
    });
  }

  listEvents(
    organizationId: string,
    filters: { webhookId?: string; status?: string; eventId?: string } = {}
  ) {
    const where: Record<string, unknown> = { organizationId };
    if (filters.eventId) {
      where.OR = [{ id: filters.eventId }, { eventId: filters.eventId }];
    }
    if (filters.webhookId) {
      where.deliveries = { some: { webhookId: filters.webhookId } };
    }
    if (filters.status) {
      where.status = filters.status;
    }

    return this._events.model.webhookEvent.findMany({
      where: where as any,
      orderBy: { createdAt: 'desc' },
      take: 100,
      select: {
        id: true,
        eventId: true,
        organizationId: true,
        type: true,
        eventKey: true,
        postId: true,
        integrationId: true,
        bodySha256: true,
        signatureTimestamp: true,
        status: true,
        lastError: true,
        deliveredAt: true,
        createdAt: true,
        updatedAt: true,
        deliveries: {
          orderBy: { createdAt: 'asc' },
          select: {
            id: true,
            eventRecordId: true,
            webhookId: true,
            status: true,
            attempt: true,
            maxAttempts: true,
            nextAttemptAt: true,
            responseStatus: true,
            lastError: true,
            cancelledAt: true,
            completedAt: true,
            createdAt: true,
            updatedAt: true,
            webhook: {
              select: { id: true, name: true, url: true, active: true },
            },
            attempts: {
              orderBy: { createdAt: 'desc' },
              take: 10,
              select: {
                id: true,
                attempt: true,
                eventId: true,
                signature: true,
                requestHeaders: true,
                bodySha256: true,
                timestamp: true,
                statusCode: true,
                success: true,
                error: true,
                durationMs: true,
                createdAt: true,
              },
            },
          },
        },
      },
    });
  }

  createEvent(data: {
    eventId: string;
    organizationId: string;
    type: string;
    eventKey: string;
    postId?: string | null;
    integrationId?: string | null;
    payload?: unknown;
    rawBody: string;
    bodySha256: string;
    signatureTimestamp: string;
  }) {
    return this._events.model.webhookEvent.create({
      data: {
        ...data,
        payload: data.payload as any,
      },
      include: this.eventInclude(),
    });
  }

  createDelivery(data: {
    eventRecordId: string;
    webhookId: string;
    maxAttempts?: number;
  }) {
    return this._deliveries.model.webhookDelivery.create({
      data: {
        eventRecordId: data.eventRecordId,
        webhookId: data.webhookId,
        maxAttempts: data.maxAttempts ?? 5,
        nextAttemptAt: new Date(),
      },
      include: { event: true, webhook: true },
    });
  }

  findDeliveryByEventAndWebhook(eventRecordId: string, webhookId: string) {
    return this._deliveries.model.webhookDelivery.findUnique({
      where: {
        eventRecordId_webhookId: { eventRecordId, webhookId },
      },
      include: { event: true, webhook: true },
    });
  }

  getDelivery(id: string) {
    return this._deliveries.model.webhookDelivery.findUnique({
      where: { id },
      include: {
        event: true,
        webhook: true,
        attempts: { orderBy: { createdAt: 'asc' } },
      },
    });
  }

  listDueDeliveries(limit = 20, now: Date = new Date()) {
    const staleLockBefore = new Date(now.getTime() - 10 * 60 * 1000);
    return this._deliveries.model.webhookDelivery.findMany({
      where: {
        OR: [
          {
            status: { in: [WEBHOOK_DELIVERY_QUEUED, WEBHOOK_DELIVERY_PENDING] },
            OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }],
          },
          {
            status: WEBHOOK_DELIVERING,
            lockedAt: { lt: staleLockBefore },
          },
        ],
      },
      orderBy: [{ nextAttemptAt: 'asc' }, { createdAt: 'asc' }],
      take: limit,
      include: { event: true, webhook: true },
    });
  }

  async claimDelivery(id: string, lockedBy: string) {
    const claim = await this._deliveries.model.webhookDelivery.updateMany({
      where: {
        id,
        status: {
          in: [WEBHOOK_DELIVERY_QUEUED, WEBHOOK_DELIVERY_PENDING, WEBHOOK_DELIVERING],
        },
        OR: [
          { lockedAt: null },
          { lockedAt: { lt: new Date(Date.now() - 10 * 60 * 1000) } },
        ],
      },
      data: {
        status: WEBHOOK_DELIVERING,
        lockedAt: new Date(),
        lockedBy,
        attempt: { increment: 1 },
      },
    });

    if (claim.count === 0) {
      return null;
    }
    return this.getDelivery(id);
  }

  createAttempt(data: {
    deliveryId: string;
    attempt: number;
    eventId: string;
    requestHeaders: Record<string, string>;
    bodySha256: string;
    timestamp: string;
    signature: string;
    statusCode?: number | null;
    success: boolean;
    error?: string | null;
    durationMs: number;
  }) {
    return this._attempts.model.webhookDeliveryAttempt.create({
      data: {
        ...data,
        requestHeaders: data.requestHeaders as any,
        error: data.error ?? null,
        statusCode: data.statusCode ?? null,
      },
    });
  }

  async finishDelivery(
    id: string,
    data: {
      status: string;
      responseStatus?: number | null;
      responseBody?: string | null;
      lastError?: string | null;
      nextAttemptAt?: Date | null;
      completedAt?: Date | null;
    }
  ) {
    // A disable operation can win while an HTTP attempt is in flight. Never
    // let a late response resurrect a cancelled delivery.
    await this._deliveries.model.webhookDelivery.updateMany({
      where: { id, status: { not: WEBHOOK_DELIVERY_CANCELLED } },
      data: {
        ...data,
        lockedAt: null,
        lockedBy: null,
      },
    });
    return this.getDelivery(id);
  }

  async resetDeliveryForRetry(id: string) {
    await this._deliveries.model.webhookDelivery.update({
      where: { id },
      data: {
        status: WEBHOOK_DELIVERY_PENDING,
        attempt: 0,
        nextAttemptAt: new Date(),
        lockedAt: null,
        lockedBy: null,
        cancelledAt: null,
        lastError: null,
      },
    });
    return this.getDelivery(id);
  }

  async cancelForWebhook(webhookId: string, reason: string) {
    const deliveries = await this._deliveries.model.webhookDelivery.findMany({
      where: { webhookId, status: { in: [...ACTIVE_DELIVERY_STATUSES] } },
      select: {
        id: true,
        eventRecordId: true,
        event: { select: { id: true, eventId: true, type: true } },
      },
    });

    if (!deliveries.length) {
      return [];
    }

    await this._deliveries.model.webhookDelivery.updateMany({
      where: { id: { in: deliveries.map((delivery) => delivery.id) } },
      data: {
        status: WEBHOOK_DELIVERY_CANCELLED,
        cancelledAt: new Date(),
        completedAt: new Date(),
        lastError: reason,
        nextAttemptAt: null,
        lockedAt: null,
        lockedBy: null,
      },
    });

    const eventIds = [...new Set(deliveries.map((delivery) => delivery.eventRecordId))];
    for (const eventRecordId of eventIds) {
      await this.refreshEventStatus(eventRecordId);
    }

    return deliveries;
  }

  async refreshEventStatus(eventRecordId: string) {
    const event = await this._events.model.webhookEvent.findUnique({
      where: { id: eventRecordId },
      include: { deliveries: { select: { status: true } } },
    });
    if (!event) {
      return null;
    }

    const status = aggregateWebhookEventStatus(event.deliveries);
    await this._events.model.webhookEvent.update({
      where: { id: eventRecordId },
      data: {
        status,
        ...(status === 'DELIVERED' ? { deliveredAt: new Date() } : {}),
      },
    });
    return this.findEventForOrg(event.organizationId, event.id);
  }

  private eventInclude(withAttempts = false) {
    return {
      deliveries: {
        orderBy: { createdAt: 'asc' as const },
        include: {
          webhook: {
            select: { id: true, name: true, url: true, active: true },
          },
          ...(withAttempts
            ? { attempts: { orderBy: { createdAt: 'asc' as const } } }
            : {}),
        },
      },
    };
  }
}
