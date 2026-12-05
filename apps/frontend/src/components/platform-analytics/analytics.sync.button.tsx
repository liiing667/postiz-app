'use client';

import { useState } from 'react';
import { useSWRConfig } from 'swr';
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';
import { Button } from '@gitroom/react/form/button';
import { useToaster } from '@gitroom/react/toaster/toaster';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
import {
  hasUsableAnalyticsChartSeries,
  notifyAnalyticsSyncCompleted,
} from './analytics-sync.events';

interface AnalyticsSyncResponse {
  ok?: boolean;
  channelVersion: number;
  postCount: number;
  reconciliation?: { matched: boolean };
  message?: string;
  chart?: Array<{
    label: string;
    total: string;
    data: Array<{ date: string; total: string }>;
    average?: boolean;
    ratio?: boolean;
  }>;
  posts?: unknown[];
}

export const AnalyticsSyncButton = ({
  integrationId,
  date,
}: {
  integrationId: string;
  date: number;
}) => {
  const fetch = useFetch();
  const t = useT();
  const toaster = useToaster();
  const { mutate } = useSWRConfig();
  const [loading, setLoading] = useState(false);

  const sync = async () => {
    if (loading) {
      return;
    }

    setLoading(true);
    try {
      const response = await fetch(`/analytics/${integrationId}/sync`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ date, pageSize: 10, runAll: true }),
      });
      const result = (await response.json()) as AnalyticsSyncResponse;

      if (!response.ok || result.ok === false) {
        throw new Error(result.message || 'Analytics sync failed');
      }

      const chartKey = `/analytics-${integrationId}-${date}`;
      const postsKey = `analytics-posts-${integrationId}-${date}`;
      const chartMetrics = (result.chart || []).map((metric) => ({
        ...metric,
        percentageChange: 0,
      }));
      const usableChartSeries = hasUsableAnalyticsChartSeries(result.chart);

      await Promise.all([
        usableChartSeries
          ? mutate(chartKey, chartMetrics, { revalidate: false })
          : mutate(chartKey),
        mutate(postsKey, result.posts || [], { revalidate: false }),
      ]);

      notifyAnalyticsSyncCompleted({
        integrationId,
        channelVersion: result.channelVersion,
        postCount: result.postCount,
        matched: !!result.reconciliation?.matched,
        windowDays: date,
        chart: usableChartSeries ? chartMetrics : undefined,
        posts: result.posts || [],
      });

      toaster.show(
        t(
          'analytics_sync_completed',
          'Analytics synced: {{posts}} posts match the chart (channel v{{version}})',
          {
            posts: result.postCount,
            version: result.channelVersion,
          },
        ),
        result.reconciliation?.matched ? 'success' : 'warning',
      );
    } catch (error: any) {
      toaster.show(
        error?.message || t('analytics_sync_failed', 'Analytics sync failed'),
        'warning',
      );
    } finally {
      setLoading(false);
    }
  };

  return (
    <Button
      type="button"
      loading={loading}
      onClick={sync}
      className="!h-[36px] !px-[14px] !text-[13px] rounded-[8px] whitespace-nowrap"
    >
      {t('sync_analytics', 'Sync analytics')}
    </Button>
  );
};
