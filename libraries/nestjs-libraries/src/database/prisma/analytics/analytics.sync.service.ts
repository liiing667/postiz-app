import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { stripHtmlValidation } from '@gitroom/helpers/utils/strip.html.validation';
import type { AnalyticsSyncDto } from '@gitroom/nestjs-libraries/dtos/analytics/analytics.sync.dto';
import { AnalyticsSyncRepository } from '@gitroom/nestjs-libraries/database/prisma/analytics/analytics.sync.repository';
import type {
  AnalyticsSnapshotRow,
  StablePublishedPostRow,
} from '@gitroom/nestjs-libraries/database/prisma/analytics/analytics.sync.repository';

export const ANALYTICS_SYNC_CURSOR_VERSION = 1;
export const ANALYTICS_SYNC_DEFAULT_PAGE_SIZE = 10;
export const ANALYTICS_SYNC_MAX_PAGE_SIZE = 100;

export interface AnalyticsSyncCursor {
  version: typeof ANALYTICS_SYNC_CURSOR_VERSION;
  channelVersion: number;
  windowDays: number;
  order: 'publishDate_desc';
  publishDate: string;
  postId: string;
}

export interface AnalyticsMetricLike {
  label: string;
  total?: string | number;
  data?: Array<{ date: string; total: string | number }>;
  average?: boolean;
  ratio?: boolean;
  aggregation?: 'sum' | 'average' | 'latest';
}

export interface AnalyticsPostMetricView {
  label: string;
  total: string;
  average?: boolean;
  ratio?: boolean;
  data?: Array<{ date: string; total: string }>;
  aggregation?: 'sum' | 'average' | 'latest';
}

export interface AnalyticsPostDetail {
  id: string;
  content: string;
  image: string;
  publishDate: string;
  releaseURL: string | null;
  analytics: AnalyticsPostMetricView[];
}

export interface AnalyticsChartMetric {
  label: string;
  total: string;
  data: Array<{ date: string; total: string }>;
  average?: boolean;
  ratio?: boolean;
}

export interface AnalyticsReconciliationMetric {
  label: string;
  chartTotal: number;
  postDetailTotal: number;
  snapshotTotal: number | null;
  difference: number;
  matched: boolean;
}

export interface AnalyticsSyncPageTrace {
  page: number;
  returned: number;
  anchorPostId: string | null;
  nextCursor: string | null;
  duplicatePostIds: string[];
}

export interface AnalyticsSyncResult {
  ok: true;
  organizationId: string;
  integrationId: string;
  channelVersion: number;
  windowDays: number;
  pageSize: number;
  pages: number;
  postCount: number;
  duplicatePostIds: string[];
  cursorResetReason: 'none' | 'legacy' | 'version' | 'invalid';
  hasMore: boolean;
  nextCursor: string | null;
  posts: AnalyticsPostDetail[];
  chart: AnalyticsChartMetric[];
  reconciliation: {
    matched: boolean;
    metrics: AnalyticsReconciliationMetric[];
  };
  pageTrace: AnalyticsSyncPageTrace[];
  startedAt: string;
  completedAt: string;
}

export interface AnalyticsSyncLoaders {
  loadPostMetrics: (
    post: StablePublishedPostRow,
  ) => Promise<AnalyticsMetricLike[] | { missing: true }>;
}

const base64UrlEncode = (value: string) =>
  Buffer.from(value, 'utf8').toString('base64url');

const base64UrlDecode = (value: string) =>
  Buffer.from(value, 'base64url').toString('utf8');

export const encodeAnalyticsSyncCursor = (
  cursor: Omit<AnalyticsSyncCursor, 'version' | 'order'>,
): string =>
  base64UrlEncode(
    JSON.stringify({
      version: ANALYTICS_SYNC_CURSOR_VERSION,
      order: 'publishDate_desc',
      ...cursor,
    } satisfies AnalyticsSyncCursor),
  );

export const decodeAnalyticsSyncCursor = (
  rawCursor: string | null | undefined,
): AnalyticsSyncCursor | null => {
  if (!rawCursor || typeof rawCursor !== 'string') {
    return null;
  }

  try {
    const parsed = JSON.parse(base64UrlDecode(rawCursor)) as unknown;
    if (!parsed || typeof parsed !== 'object') {
      return null;
    }

    const cursor = parsed as Partial<AnalyticsSyncCursor>;
    if (
      cursor.version !== ANALYTICS_SYNC_CURSOR_VERSION ||
      cursor.order !== 'publishDate_desc' ||
      typeof cursor.channelVersion !== 'number' ||
      !Number.isFinite(cursor.channelVersion) ||
      typeof cursor.windowDays !== 'number' ||
      !Number.isFinite(cursor.windowDays) ||
      typeof cursor.publishDate !== 'string' ||
      Number.isNaN(Date.parse(cursor.publishDate)) ||
      typeof cursor.postId !== 'string' ||
      !cursor.postId
    ) {
      return null;
    }

    return cursor as AnalyticsSyncCursor;
  } catch {
    return null;
  }
};

export const metricViewTotal = (metric: AnalyticsPostMetricView): number =>
  Number(metric.total) || 0;

// Count-like metrics can be summed across posts and days. Rates, averages and
// latest-value levels have different aggregation semantics and must not be
// summed as if they were counts in the reconciled chart projection.
const isAdditiveMetric = (
  metric: Pick<AnalyticsPostMetricView, 'average' | 'ratio' | 'aggregation'>,
): boolean =>
  !metric.average &&
  !metric.ratio &&
  metric.aggregation !== 'average' &&
  metric.aggregation !== 'latest';

const toPlainContent = (content: string | null | undefined): string =>
  Array.from(stripHtmlValidation('normal', content || '', true) || '')
    .slice(0, 200)
    .join('');

const firstImage = (image: string | null | undefined): string => {
  try {
    const parsed = JSON.parse(image || '[]') as Array<{
      thumbnail?: string;
      path?: string;
    }>;
    return parsed?.[0]?.thumbnail || parsed?.[0]?.path || '';
  } catch {
    return '';
  }
};

const normalizeMetric = (
  metric: AnalyticsMetricLike,
): AnalyticsPostMetricView => {
  const firstPoint = metric.data?.[0]?.total;
  const rawTotal =
    metric.total !== undefined && metric.total !== null && metric.total !== ''
      ? metric.total
      : (firstPoint ?? 0);
  const total = Number(rawTotal) || 0;

  return {
    label: String(metric.label || 'Metric'),
    total: String(total),
    ...(metric.average ? { average: true } : {}),
    ...(metric.ratio ? { ratio: true } : {}),
    ...(metric.aggregation ? { aggregation: metric.aggregation } : {}),
    ...(Array.isArray(metric.data)
      ? {
          data: metric.data.map((point) => ({
            date: String(point.date),
            total: String(Number(point.total) || 0),
          })),
        }
      : {}),
  };
};

const buildChart = (posts: AnalyticsPostDetail[]): AnalyticsChartMetric[] => {
  const totals = new Map<string, number>();
  const series = new Map<string, Map<string, number>>();
  const flags = new Map<
    string,
    Pick<AnalyticsChartMetric, 'average' | 'ratio'>
  >();

  for (const post of posts) {
    const fallbackDate = post.publishDate.slice(0, 10);
    for (const metric of post.analytics) {
      if (!isAdditiveMetric(metric)) {
        continue;
      }
      totals.set(
        metric.label,
        (totals.get(metric.label) || 0) + metricViewTotal(metric),
      );
      if (metric.average || metric.ratio) {
        flags.set(metric.label, {
          ...(metric.average ? { average: true } : {}),
          ...(metric.ratio ? { ratio: true } : {}),
        });
      }

      const points = metric.data?.length
        ? metric.data
        : [{ date: fallbackDate, total: metric.total }];
      const dates = series.get(metric.label) || new Map<string, number>();
      for (const point of points) {
        dates.set(
          point.date,
          (dates.get(point.date) || 0) + (Number(point.total) || 0),
        );
      }
      series.set(metric.label, dates);
    }
  }

  return [...totals.entries()].map(([label, total]) => ({
    label,
    total: String(total),
    ...(flags.get(label) || {}),
    data: [...(series.get(label)?.entries() || [])]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, value]) => ({ date, total: String(value) })),
  }));
};

const sumMetricByLabel = (
  posts: Array<{ analytics: AnalyticsPostMetricView[] }>,
): Map<string, number> => {
  const totals = new Map<string, number>();
  for (const post of posts) {
    for (const metric of post.analytics) {
      totals.set(
        metric.label,
        (totals.get(metric.label) || 0) + metricViewTotal(metric),
      );
    }
  }
  return totals;
};

@Injectable()
export class AnalyticsSyncService {
  constructor(
    private readonly _analyticsSyncRepository: AnalyticsSyncRepository,
  ) {}

  async markChannelReconnected(organizationId: string, integrationId: string) {
    return this._analyticsSyncRepository.markChannelReconnected(
      organizationId,
      integrationId,
    );
  }

  async syncChannelAnalytics(
    organizationId: string,
    integrationId: string,
    dto: AnalyticsSyncDto = {},
    loaders: AnalyticsSyncLoaders,
  ): Promise<AnalyticsSyncResult> {
    const startedAt = new Date();
    const windowDays =
      Number(dto.date) > 0 ? Math.min(365, Math.floor(Number(dto.date))) : 7;
    const pageSize =
      Number(dto.pageSize) > 0
        ? Math.min(
            ANALYTICS_SYNC_MAX_PAGE_SIZE,
            Math.floor(Number(dto.pageSize)),
          )
        : ANALYTICS_SYNC_DEFAULT_PAGE_SIZE;

    let state = await this._analyticsSyncRepository.getSyncState(
      organizationId,
      integrationId,
    );
    if (!state) {
      throw new NotFoundException('Analytics channel not found');
    }

    if (dto.reconnect) {
      state = await this._analyticsSyncRepository.markChannelReconnected(
        organizationId,
        integrationId,
      );
      if (!state) {
        throw new NotFoundException('Analytics channel not found');
      }
    }

    const channelVersion = state.analyticsChannelVersion || 1;
    const since = new Date(Date.now() - windowDays * 24 * 60 * 60 * 1000);

    let cursorResetReason: AnalyticsSyncResult['cursorResetReason'] = 'none';
    let currentCursor: AnalyticsSyncCursor | null = null;

    if (dto.cursor) {
      const explicit = decodeAnalyticsSyncCursor(dto.cursor);
      if (
        !explicit ||
        explicit.channelVersion !== channelVersion ||
        explicit.windowDays !== windowDays
      ) {
        throw new BadRequestException(
          'Analytics sync cursor does not belong to this channel version or window',
        );
      }
      currentCursor = explicit;
    } else if (dto.forceReconcile || dto.runAll) {
      // An explicit reconciliation always walks from the deterministic head.
      currentCursor = null;
    } else if (state.analyticsSyncCursor) {
      const durable = decodeAnalyticsSyncCursor(state.analyticsSyncCursor);
      if (!durable) {
        cursorResetReason = state.analyticsSyncCursor.includes('offset')
          ? 'legacy'
          : 'invalid';
      } else if (
        durable.channelVersion !== channelVersion ||
        durable.windowDays !== windowDays
      ) {
        cursorResetReason = 'version';
      } else {
        currentCursor = durable;
      }
    }

    const postsById = new Map<string, AnalyticsPostDetail>();
    const orderedPostIds: string[] = [];
    const snapshotRows: AnalyticsSnapshotRow[] = [];
    const pageTrace: AnalyticsSyncPageTrace[] = [];
    const duplicatePostIds: string[] = [];
    let pages = 0;
    let nextCursor: string | null = null;
    let hasMore = false;

    // The loop is bounded by the keyset pages. A provider/repository error
    // propagates after the durable cursor for completed pages was saved.
    for (;;) {
      const pageRows =
        await this._analyticsSyncRepository.findStablePublishedPostsPage({
          organizationId,
          integrationId,
          since,
          limit: pageSize,
          cursor: currentCursor
            ? {
                publishDate: new Date(currentCursor.publishDate),
                postId: currentCursor.postId,
              }
            : null,
        });

      const pageHasExtra = pageRows.length > pageSize;
      const rows = pageHasExtra ? pageRows.slice(0, pageSize) : pageRows;
      pages += 1;

      if (rows.length === 0) {
        hasMore = false;
        nextCursor = null;
        await this._analyticsSyncRepository.saveCursor(
          organizationId,
          integrationId,
          null,
        );
        break;
      }

      const pageDuplicates: string[] = [];
      for (const post of rows) {
        const metrics = await loaders.loadPostMetrics(post);
        const analytics = (Array.isArray(metrics) ? metrics : [])
          .map(normalizeMetric)
          .filter((metric) => metric.label);

        if (postsById.has(post.id)) {
          pageDuplicates.push(post.id);
          if (!duplicatePostIds.includes(post.id)) {
            duplicatePostIds.push(post.id);
          }
        } else {
          orderedPostIds.push(post.id);
        }

        const detail: AnalyticsPostDetail = {
          id: post.id,
          content: toPlainContent(post.content),
          image: firstImage(post.image),
          publishDate: new Date(post.publishDate).toISOString(),
          releaseURL: post.releaseURL,
          analytics,
        };
        postsById.set(post.id, detail);

        for (const metric of analytics) {
          snapshotRows.push({
            organizationId,
            integrationId,
            channelVersion,
            windowDays,
            postId: post.id,
            metricLabel: metric.label,
            metricTotal: metric.total,
            metricSeries: JSON.stringify({
              data: metric.data || [],
              average: !!metric.average,
              ratio: !!metric.ratio,
              ...(metric.aggregation
                ? { aggregation: metric.aggregation }
                : {}),
            }),
          });
        }
      }

      const anchor = rows[rows.length - 1];
      // The repository over-fetches one row (take pageSize + 1); that extra
      // row is the only reliable signal that another page exists.
      hasMore = pageHasExtra;
      if (hasMore) {
        nextCursor = encodeAnalyticsSyncCursor({
          channelVersion,
          windowDays,
          publishDate: new Date(anchor.publishDate).toISOString(),
          postId: anchor.id,
        });
      } else {
        nextCursor = null;
      }

      pageTrace.push({
        page: pages,
        returned: rows.length,
        anchorPostId: anchor.id,
        nextCursor: hasMore ? nextCursor : null,
        duplicatePostIds: pageDuplicates,
      });

      await this._analyticsSyncRepository.saveCursor(
        organizationId,
        integrationId,
        nextCursor,
      );

      if (!hasMore) {
        break;
      }

      currentCursor = decodeAnalyticsSyncCursor(nextCursor);
      if (!currentCursor) {
        throw new BadRequestException('Failed to encode analytics sync cursor');
      }

      // A single page request returns after one stable page unless runAll asks
      // the service to drain the channel in the trigger request.
      if (!dto.runAll) {
        break;
      }
    }

    const posts = orderedPostIds.map((id) => postsById.get(id)!);
    const chart = buildChart(posts);
    const additivePosts = posts.map((post) => ({
      analytics: post.analytics.filter(isAdditiveMetric),
    }));
    const postTotals = sumMetricByLabel(additivePosts);
    const chartTotals = sumMetricByLabel(
      chart.map((metric) => ({
        analytics: [{ label: metric.label, total: metric.total }],
      })),
    );

    let snapshotTotals = new Map<string, number>();
    if (dto.runAll) {
      // The snapshot table is the latest projection for a channel/window.
      // Replacing its scope removes rows from a previous reconnect generation;
      // the new rows are stamped with the current channel version.
      await this._analyticsSyncRepository.replaceSnapshots({
        organizationId,
        integrationId,
        windowDays,
        channelVersion,
        rows: snapshotRows,
      });
      const snapshots = await this._analyticsSyncRepository.listSnapshots(
        organizationId,
        integrationId,
        windowDays,
        channelVersion,
      );
      const additiveSnapshots = snapshots.filter((row) => {
        try {
          const metadata = JSON.parse(
            row.metricSeries || '{}',
          ) as Partial<AnalyticsPostMetricView>;
          // Older rows stored a bare series array; its absent flags mean the
          // default sum semantics.
          return isAdditiveMetric(metadata);
        } catch {
          return true;
        }
      });
      snapshotTotals = sumMetricByLabel(
        additiveSnapshots.map((row) => ({
          analytics: [
            { label: row.metricLabel, total: row.metricTotal || '0' },
          ],
        })),
      );
    } else {
      await this._analyticsSyncRepository.upsertSnapshots(snapshotRows);
    }

    const labels = new Set([
      ...postTotals.keys(),
      ...chartTotals.keys(),
      ...snapshotTotals.keys(),
    ]);
    const reconciliationMetrics: AnalyticsReconciliationMetric[] = [
      ...labels,
    ].map((label) => {
      const chartTotal = chartTotals.get(label) || 0;
      const postDetailTotal = postTotals.get(label) || 0;
      const snapshotTotal = dto.runAll ? snapshotTotals.get(label) || 0 : null;
      const difference = chartTotal - postDetailTotal;
      const matched =
        difference === 0 && (!dto.runAll || snapshotTotal === postDetailTotal);
      return {
        label,
        chartTotal,
        postDetailTotal,
        snapshotTotal,
        difference,
        matched,
      };
    });

    const completedAt = new Date();
    return {
      ok: true,
      organizationId,
      integrationId,
      channelVersion,
      windowDays,
      pageSize,
      pages,
      postCount: posts.length,
      duplicatePostIds,
      cursorResetReason,
      hasMore,
      nextCursor,
      posts,
      chart,
      reconciliation: {
        matched:
          duplicatePostIds.length === 0 &&
          reconciliationMetrics.every((metric) => metric.matched),
        metrics: reconciliationMetrics,
      },
      pageTrace,
      startedAt: startedAt.toISOString(),
      completedAt: completedAt.toISOString(),
    };
  }
}
