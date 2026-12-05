export const ANALYTICS_SYNC_CHANNEL = 'postiz-analytics-sync';
const ANALYTICS_SYNC_STORAGE_KEY = 'postiz:analytics-sync-event';

export interface AnalyticsSyncCompletedEvent {
  type: 'analytics-sync-completed';
  at: number;
  integrationId: string;
  organizationId?: string;
  windowDays?: number;
  channelVersion: number;
  postCount: number;
  matched: boolean;
  // The triggering window already has the reconciled projection. Other open
  // analytics windows can seed their SWR caches without another pagination run.
  chart?: unknown;
  posts?: unknown;
}

export interface AnalyticsSyncChartPoint {
  date: string;
  total: string | number;
}

export interface AnalyticsSyncChartMetric {
  label: string;
  total: string | number;
  data?: AnalyticsSyncChartPoint[];
}

// The existing chart only renders a line when a metric has more than one
// daily point. A post-aggregate projection with one point must not replace the
// provider's multi-day chart cache.
export const hasUsableAnalyticsChartSeries = (
  chart?: AnalyticsSyncChartMetric[] | null,
): boolean =>
  Array.isArray(chart) &&
  chart.some((metric) => Array.isArray(metric.data) && metric.data.length > 1);

export const notifyAnalyticsSyncCompleted = (
  detail: Omit<AnalyticsSyncCompletedEvent, 'type' | 'at'>,
) => {
  if (typeof window === 'undefined') {
    return;
  }

  const event: AnalyticsSyncCompletedEvent = {
    type: 'analytics-sync-completed',
    at: Date.now(),
    ...detail,
  };

  try {
    if (typeof BroadcastChannel !== 'undefined') {
      const channel = new BroadcastChannel(ANALYTICS_SYNC_CHANNEL);
      channel.postMessage(event);
      channel.close();
    }
  } catch {
    // The localStorage event below still reaches other tabs/windows.
  }

  try {
    window.localStorage.setItem(
      ANALYTICS_SYNC_STORAGE_KEY,
      JSON.stringify(event),
    );
  } catch {
    // Private mode or quota: the next SWR revalidation still reconciles.
  }
};

export const subscribeAnalyticsSyncCompleted = (
  listener: (event: AnalyticsSyncCompletedEvent) => void,
) => {
  if (typeof window === 'undefined') {
    return () => {};
  }

  let channel: BroadcastChannel | undefined;
  try {
    channel = new BroadcastChannel(ANALYTICS_SYNC_CHANNEL);
    channel.addEventListener('message', (message) => {
      const event = message.data as AnalyticsSyncCompletedEvent;
      if (event?.type === 'analytics-sync-completed') {
        listener(event);
      }
    });
  } catch {
    channel = undefined;
  }

  const onStorage = (storageEvent: StorageEvent) => {
    if (
      storageEvent.key !== ANALYTICS_SYNC_STORAGE_KEY ||
      !storageEvent.newValue
    ) {
      return;
    }
    try {
      const event = JSON.parse(
        storageEvent.newValue,
      ) as AnalyticsSyncCompletedEvent;
      if (event?.type === 'analytics-sync-completed') {
        listener(event);
      }
    } catch {
      // Ignore malformed cross-tab events.
    }
  };

  window.addEventListener('storage', onStorage);
  return () => {
    channel?.close();
    window.removeEventListener('storage', onStorage);
  };
};
