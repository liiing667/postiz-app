import { PrismaRepository } from '@gitroom/nestjs-libraries/database/prisma/prisma.service';
import { Injectable } from '@nestjs/common';
import { WebhooksDto } from '@gitroom/nestjs-libraries/dtos/webhooks/webhooks.dto';
import { v4 as uuidv4 } from 'uuid';
import { createWebhookSigningSecret } from './webhook-delivery';

@Injectable()
export class WebhooksRepository {
  constructor(private _webhooks: PrismaRepository<'webhooks'>) {}

  getTotal(orgId: string) {
    return this._webhooks.model.webhooks.count({
      where: {
        organizationId: orgId,
        deletedAt: null,
      },
    });
  }

  getWebhooks(orgId: string) {
    return this._webhooks.model.webhooks.findMany({
      where: {
        organizationId: orgId,
        deletedAt: null,
      },
      select: {
        id: true,
        name: true,
        organizationId: true,
        url: true,
        active: true,
        deletedAt: true,
        createdAt: true,
        updatedAt: true,
        integrations: {
          select: {
            integration: {
              select: {
                id: true,
                picture: true,
                name: true,
              },
            },
          },
        },
      },
    });
  }

  getActiveWebhooks(orgId: string, integrationId: string) {
    return this._webhooks.model.webhooks.findMany({
      where: {
        organizationId: orgId,
        deletedAt: null,
        active: true,
        OR: [
          { integrations: { none: {} } },
          { integrations: { some: { integrationId } } },
        ],
      },
      include: {
        integrations: {
          select: {
            integrationId: true,
          },
        },
      },
    });
  }

  getWebhookForOrg(orgId: string, id: string) {
    return this._webhooks.model.webhooks.findFirst({
      where: {
        id,
        organizationId: orgId,
        deletedAt: null,
      },
    });
  }

  async ensureSigningSecret(webhookId: string, organizationId: string) {
    const webhook = await this.getWebhookForOrg(organizationId, webhookId);
    if (webhook?.signingSecret) {
      return webhook.signingSecret;
    }

    const signingSecret = createWebhookSigningSecret();
    const claimed = await this._webhooks.model.webhooks.updateMany({
      where: {
        id: webhookId,
        organizationId,
        signingSecret: null,
      },
      data: { signingSecret },
    });
    if (claimed.count > 0) {
      return signingSecret;
    }

    const existing = await this.getWebhookForOrg(organizationId, webhookId);
    return existing?.signingSecret || signingSecret;
  }

  getSigningSecret(orgId: string, id: string) {
    return this._webhooks.model.webhooks.findFirst({
      where: {
        id,
        organizationId: orgId,
        deletedAt: null,
      },
      select: {
        id: true,
        active: true,
        signingSecret: true,
      },
    });
  }

  deleteWebhook(orgId: string, id: string) {
    return this._webhooks.model.webhooks.update({
      where: {
        id,
        organizationId: orgId,
      },
      data: {
        deletedAt: new Date(),
      },
    });
  }

  setActive(orgId: string, id: string, active: boolean) {
    return this._webhooks.model.webhooks.update({
      where: {
        id,
        organizationId: orgId,
      },
      data: {
        active,
      },
    });
  }

  async createWebhook(orgId: string, body: WebhooksDto) {
    const signingSecret = body.signingSecret || createWebhookSigningSecret();
    const active = body.active ?? true;
    const { id } = await this._webhooks.model.webhooks.upsert({
      where: {
        id: body.id || uuidv4(),
        organizationId: orgId,
      },
      create: {
        organizationId: orgId,
        url: body.url,
        name: body.name,
        active,
        signingSecret,
      },
      update: {
        url: body.url,
        name: body.name,
        ...(body.active !== undefined ? { active: body.active } : {}),
        ...(body.signingSecret ? { signingSecret: body.signingSecret } : {}),
      },
    });

    await this._webhooks.model.webhooks.update({
      where: {
        id,
        organizationId: orgId,
      },
      data: {
        integrations: {
          deleteMany: {},
          create: body.integrations.map((integration) => ({
            integrationId: integration.id,
          })),
        },
      },
    });

    return { id };
  }
}
