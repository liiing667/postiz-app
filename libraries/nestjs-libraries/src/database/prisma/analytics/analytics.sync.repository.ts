import { Injectable } from '@nestjs/common';
import { PrismaRepository } from '@gitroom/nestjs-libraries/database/prisma/prisma.service';

export interface AnalyticsSyncState {
  id: string;
  organizationId: string;
  analyticsChannelVersion: number;
  analyticsSyncCursor: string | null;
  analyticsSyncedAt: Date | null;
}

export interface StablePublishedPostRow {
  id: string;
  content: string;
  image: string | null;
  publishDate: Date;
  releaseURL: string | null;
}

export interface AnalyticsSnapshotRow {
  organizationId: string;
  integrationId: string;
  channelVersion: number;
  windowDays: number;
  postId: string;
  metricLabel: string;
  metricTotal: string | null;
  metricSeries: string | null;
}

@Injectable()
export class AnalyticsSyncRepository {
  constructor(
    private readonly _integration: PrismaRepository<'integration'>,
    private readonly _post: PrismaRepository<'post'>,
    private readonly _snapshot: PrismaRepository<'analyticsPostMetricSnapshot'>,
  ) {}

  async getSyncState(
    organizationId: string,
    integrationId: string,
  ): Promise<AnalyticsSyncState | null> {
    return this._integration.model.integration.findFirst({
      where: {
        id: integrationId,
        organizationId,
        deletedAt: null,
      },
      select: {
        id: true,
        organizationId: true,
        analyticsChannelVersion: true,
        analyticsSyncCursor: true,
        analyticsSyncedAt: true,
      },
    });
  }

  async markChannelReconnected(
    organizationId: string,
    integrationId: string,
  ): Promise<AnalyticsSyncState | null> {
    await this._integration.model.integration.updateMany({
      where: {
        id: integrationId,
        organizationId,
        deletedAt: null,
      },
      data: {
        analyticsChannelVersion: { increment: 1 },
        analyticsSyncCursor: null,
        analyticsSyncedAt: null,
      },
    });

    return this.getSyncState(organizationId, integrationId);
  }

  async saveCursor(
    organizationId: string,
    integrationId: string,
    cursor: string | null,
  ): Promise<void> {
    await this._integration.model.integration.updateMany({
      where: {
        id: integrationId,
        organizationId,
        deletedAt: null,
      },
      data: {
        analyticsSyncCursor: cursor,
        analyticsSyncedAt: new Date(),
      },
    });
  }

  // Stable keyset page. The deterministic tie-breaker on id makes the anchor
  // unique even when several published posts share a publishDate. Unlike
  // skip/take pagination, a row inserted at the head cannot shift page two.
  async findStablePublishedPostsPage(params: {
    organizationId: string;
    integrationId: string;
    since: Date;
    limit: number;
    cursor?: { publishDate: Date; postId: string } | null;
  }): Promise<StablePublishedPostRow[]> {
    const { organizationId, integrationId, since, limit, cursor } = params;

    return this._post.model.post.findMany({
      where: {
        organizationId,
        integrationId,
        state: 'PUBLISHED',
        publishDate: { gte: since },
        deletedAt: null,
        parentPostId: null,
        releaseId: { not: null },
        NOT: {
          releaseId: 'missing',
        },
        ...(cursor
          ? {
              OR: [
                { publishDate: { lt: cursor.publishDate } },
                {
                  publishDate: cursor.publishDate,
                  id: { lt: cursor.postId },
                },
              ],
            }
          : {}),
      },
      orderBy: [{ publishDate: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      select: {
        id: true,
        content: true,
        image: true,
        publishDate: true,
        releaseURL: true,
      },
    });
  }

  async replaceSnapshots(params: {
    organizationId: string;
    integrationId: string;
    windowDays: number;
    channelVersion: number;
    rows: AnalyticsSnapshotRow[];
  }): Promise<void> {
    const { organizationId, integrationId, windowDays, rows } = params;

    await this._snapshot.model.analyticsPostMetricSnapshot.deleteMany({
      where: {
        organizationId,
        integrationId,
        windowDays,
      },
    });

    if (!rows.length) {
      return;
    }

    await this._snapshot.model.analyticsPostMetricSnapshot.createMany({
      data: rows,
      skipDuplicates: true,
    });
  }

  async upsertSnapshots(rows: AnalyticsSnapshotRow[]): Promise<void> {
    await Promise.all(
      rows.map((row) =>
        this._snapshot.model.analyticsPostMetricSnapshot.upsert({
          where: {
            integrationId_postId_windowDays_metricLabel: {
              integrationId: row.integrationId,
              postId: row.postId,
              windowDays: row.windowDays,
              metricLabel: row.metricLabel,
            },
          },
          create: row,
          update: {
            channelVersion: row.channelVersion,
            metricTotal: row.metricTotal,
            metricSeries: row.metricSeries,
          },
        }),
      ),
    );
  }

  async listSnapshots(
    organizationId: string,
    integrationId: string,
    windowDays: number,
    channelVersion: number,
  ): Promise<AnalyticsSnapshotRow[]> {
    return this._snapshot.model.analyticsPostMetricSnapshot.findMany({
      where: {
        organizationId,
        integrationId,
        windowDays,
        channelVersion,
      },
      orderBy: [{ postId: 'asc' }, { metricLabel: 'asc' }],
    });
  }
}
