'use client';

import React, { FC, useCallback, useMemo, useState } from 'react';
import useSWR from 'swr';
import clsx from 'clsx';
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';
import { Button } from '@gitroom/react/form/button';
import ReactLoading from '@gitroom/frontend/components/layout/loading';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
import { useToaster } from '@gitroom/react/toaster/toaster';

interface WebhookAttempt {
  id: string;
  attempt: number;
  eventId: string;
  bodySha256: string;
  timestamp: string;
  statusCode?: number | null;
  success: boolean;
  error?: string | null;
  durationMs?: number | null;
  createdAt: string;
  requestHeaders?: Record<string, string>;
}

interface WebhookDelivery {
  id: string;
  eventRecordId: string;
  webhookId: string;
  status: string;
  attempt: number;
  maxAttempts: number;
  nextAttemptAt?: string | null;
  responseStatus?: number | null;
  lastError?: string | null;
  cancelledAt?: string | null;
  completedAt?: string | null;
  createdAt: string;
  webhook?: {
    id: string;
    name: string;
    url: string;
    active: boolean;
  };
  attempts?: WebhookAttempt[];
}

interface WebhookEventRecord {
  id: string;
  eventId: string;
  type: string;
  postId?: string | null;
  integrationId?: string | null;
  bodySha256: string;
  signatureTimestamp: string;
  status: string;
  lastError?: string | null;
  deliveredAt?: string | null;
  createdAt: string;
  deliveries: WebhookDelivery[];
}

const statusClasses: Record<string, string> = {
  SUCCESS: 'bg-emerald-500/15 text-emerald-600 border-emerald-500/30',
  DELIVERED: 'bg-emerald-500/15 text-emerald-600 border-emerald-500/30',
  FAILED: 'bg-red-500/15 text-red-600 border-red-500/30',
  CANCELLED: 'bg-slate-500/15 text-slate-600 border-slate-500/30',
  PENDING: 'bg-amber-500/15 text-amber-700 border-amber-500/30',
  QUEUED: 'bg-sky-500/15 text-sky-700 border-sky-500/30',
  DELIVERING: 'bg-indigo-500/15 text-indigo-700 border-indigo-500/30',
  PARTIAL: 'bg-amber-500/15 text-amber-700 border-amber-500/30',
};

const statusLabel = (status: string, t: (key: string, fallback: string) => string) => {
  const labels: Record<string, string> = {
    QUEUED: t('webhook_status_queued', 'Queued'),
    PENDING: t('webhook_status_retry_scheduled', 'Retry scheduled'),
    DELIVERING: t('webhook_status_delivering', 'Delivering'),
    SUCCESS: t('webhook_status_success', 'Success'),
    DELIVERED: t('webhook_status_delivered', 'Delivered'),
    FAILED: t('webhook_status_failed', 'Failed'),
    CANCELLED: t('webhook_status_cancelled', 'Cancelled'),
    PARTIAL: t('webhook_status_partial', 'Partially delivered'),
  };
  return labels[status] || status;
};

const StatusBadge: FC<{ status: string }> = ({ status }) => {
  const t = useT();
  return (
    <span
      className={clsx(
        'inline-flex items-center rounded-full border px-[8px] py-[2px] text-[12px] font-[600] whitespace-nowrap',
        statusClasses[status] || 'bg-sixth text-textItemBlur border-fifth'
      )}
    >
      {statusLabel(status, t)}
    </span>
  );
};

const formatTime = (value?: string | null) => {
  if (!value) {
    return '—';
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
};

const useWebhookFilters = () => {
  const fetch = useFetch();
  return useSWR('webhook-event-filter-webhooks', async () => {
    return (await fetch('/webhooks')).json();
  });
};

const WebhookEventDetail: FC<{
  event: WebhookEventRecord;
  onRetryDelivery?: (deliveryId: string) => Promise<void>;
}> = ({ event, onRetryDelivery }) => {
  const t = useT();
  const [openDeliveryId, setOpenDeliveryId] = useState<string | null>(
    event.deliveries[0]?.id || null
  );
  const [retryingDeliveryId, setRetryingDeliveryId] = useState<string | null>(null);

  const retryDelivery = async (deliveryId: string) => {
    if (!onRetryDelivery || retryingDeliveryId) {
      return;
    }
    setRetryingDeliveryId(deliveryId);
    try {
      await onRetryDelivery(deliveryId);
    } finally {
      setRetryingDeliveryId(null);
    }
  };

  return (
    <div className="flex flex-col gap-[12px] min-w-[680px] max-w-[900px]">
      <div className="grid grid-cols-[140px,1fr] gap-x-[12px] gap-y-[8px] rounded-[8px] border border-fifth bg-sixth p-[16px] text-[13px]">
        <div className="text-textItemBlur">Event ID</div>
        <div className="font-mono break-all">{event.eventId}</div>
        <div className="text-textItemBlur">Type</div>
        <div className="font-mono">{event.type}</div>
        <div className="text-textItemBlur">Signature timestamp</div>
        <div className="font-mono">{event.signatureTimestamp}</div>
        <div className="text-textItemBlur">Body SHA-256</div>
        <div className="font-mono break-all">{event.bodySha256}</div>
        <div className="text-textItemBlur">Created</div>
        <div>{formatTime(event.createdAt)}</div>
      </div>

      {event.deliveries.map((delivery) => {
        const open = openDeliveryId === delivery.id;
        return (
          <div key={delivery.id} className="rounded-[8px] border border-fifth overflow-hidden">
            <button
              type="button"
              className="w-full flex items-center gap-[12px] p-[14px] bg-sixth text-start hover:bg-boxHover"
              onClick={() => setOpenDeliveryId(open ? null : delivery.id)}
            >
              <StatusBadge status={delivery.status} />
              <div className="flex-1 min-w-0">
                <div className="font-[600] truncate">{delivery.webhook?.name || 'Webhook'}</div>
                <div className="text-[12px] text-textItemBlur truncate font-mono">
                  {delivery.webhook?.url}
                </div>
              </div>
              <div className="text-[12px] text-textItemBlur whitespace-nowrap">
                {delivery.attempt}/{delivery.maxAttempts} attempts
              </div>
              <span className="text-textItemBlur">{open ? '−' : '+'}</span>
            </button>

            {open && (
              <div className="border-t border-fifth p-[14px] flex flex-col gap-[10px]">
                <div className="grid grid-cols-[120px,1fr] gap-x-[12px] gap-y-[6px] text-[12px]">
                  <span className="text-textItemBlur">Response</span>
                  <span>{delivery.responseStatus ?? '—'}</span>
                  <span className="text-textItemBlur">Next retry</span>
                  <span>{formatTime(delivery.nextAttemptAt)}</span>
                  <span className="text-textItemBlur">Cancelled at</span>
                  <span>{formatTime(delivery.cancelledAt)}</span>
                  {delivery.lastError && (
                    <>
                      <span className="text-textItemBlur">Last error</span>
                      <span className="text-red-600 break-words">{delivery.lastError}</span>
                    </>
                  )}
                </div>

              {['QUEUED', 'PENDING', 'FAILED', 'CANCELLED'].includes(delivery.status) && (
                <div className="flex justify-end">
                  <Button
                    type="button"
                    secondary
                    loading={retryingDeliveryId === delivery.id}
                    onClick={() => retryDelivery(delivery.id)}
                  >
                    {t('retry_delivery', 'Retry now')}
                  </Button>
                </div>
              )}

                <div className="overflow-x-auto">
                  <table className="w-full text-[12px] border-collapse">
                    <thead>
                      <tr className="text-start text-textItemBlur">
                        <th className="border-b border-fifth p-[6px] text-start">#</th>
                        <th className="border-b border-fifth p-[6px] text-start">Time</th>
                        <th className="border-b border-fifth p-[6px] text-start">Result</th>
                        <th className="border-b border-fifth p-[6px] text-start">Status</th>
                        <th className="border-b border-fifth p-[6px] text-start">Signature</th>
                        <th className="border-b border-fifth p-[6px] text-start">Duration</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(delivery.attempts || []).map((attempt) => (
                        <tr key={attempt.id}>
                          <td className="border-b border-newTableBorder p-[6px]">{attempt.attempt}</td>
                          <td className="border-b border-newTableBorder p-[6px] whitespace-nowrap">
                            {formatTime(attempt.createdAt)}
                          </td>
                          <td className="border-b border-newTableBorder p-[6px]">
                            <StatusBadge status={attempt.success ? 'SUCCESS' : 'FAILED'} />
                          </td>
                          <td className="border-b border-newTableBorder p-[6px]">
                            {attempt.statusCode ?? 0}
                            {attempt.error ? ` · ${attempt.error}` : ''}
                          </td>
                          <td className="border-b border-newTableBorder p-[6px] font-mono max-w-[260px] truncate" title={attempt.requestHeaders?.['x-postiz-signature']}>
                            {attempt.requestHeaders?.['x-postiz-signature'] || '—'}
                          </td>
                          <td className="border-b border-newTableBorder p-[6px]">
                            {attempt.durationMs ?? '—'}ms
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
};

export const WebhookEvents: FC<{
  initialEventId?: string | null;
  initialWebhookId?: string | null;
}> = ({ initialEventId, initialWebhookId }) => {
  const fetch = useFetch();
  const t = useT();
  const toaster = useToaster();
  const { data: webhooksData } = useWebhookFilters();
  const [webhookId, setWebhookId] = useState(initialWebhookId || '');
  const [status, setStatus] = useState('');
  const [expandedEventId, setExpandedEventId] = useState<string | null>(initialEventId || null);

  const queryKey = useMemo(
    () => ['webhook-events', webhookId, status] as const,
    [webhookId, status]
  );
  const loadEvents = useCallback(async () => {
    const params = new URLSearchParams();
    if (webhookId) {
      params.set('webhookId', webhookId);
    }
    if (status) {
      params.set('status', status);
    }
    const response = await fetch(`/webhooks/events?${params.toString()}`);
    return (await response.json()) as WebhookEventRecord[];
  }, [fetch, webhookId, status]);

  const { data: events, isLoading, isValidating, mutate } = useSWR(queryKey, loadEvents, {
    refreshInterval: 5000,
    revalidateOnFocus: false,
  });

  const retryDelivery = useCallback(
    async (deliveryId: string) => {
      try {
        const response = await fetch(`/webhooks/deliveries/${deliveryId}/retry`, {
          method: 'POST',
        });
        const result = await response.json().catch(() => ({}));
        if (!response.ok) {
          throw new Error(result?.message || 'Failed to retry webhook delivery');
        }
        toaster.show(t('webhook_retry_started', 'Retry started; the same stable event identity is reused.'), 'success');
        await mutate();
      } catch (error: any) {
        toaster.show(error?.message || 'Failed to retry webhook delivery', 'warning');
      }
    },
    [fetch, mutate, t, toaster]
  );

  const webhooks = (webhooksData || []) as Array<{ id: string; name: string }>;
  const activeCount = useMemo(
    () =>
      (events || []).filter((event) =>
        event.deliveries.some((delivery) =>
          ['QUEUED', 'PENDING', 'DELIVERING'].includes(delivery.status)
        )
      ).length,
    [events]
  );

  return (
    <div className="flex flex-col gap-[16px]">
      <div className="flex flex-wrap items-end gap-[12px]">
        <div className="flex flex-col gap-[6px]">
          <label className="text-[12px] text-textItemBlur">
            {t('filter_by_webhook', 'Filter by webhook')}
          </label>
          <select
            className="h-[40px] rounded-[6px] border border-fifth bg-sixth px-[12px] text-[14px] outline-none"
            value={webhookId}
            onChange={(event) => setWebhookId(event.target.value)}
          >
            <option value="">{t('all_webhooks', 'All webhooks')}</option>
            {webhooks.map((webhook) => (
              <option key={webhook.id} value={webhook.id}>
                {webhook.name}
              </option>
            ))}
          </select>
        </div>
        <div className="flex flex-col gap-[6px]">
          <label className="text-[12px] text-textItemBlur">
            {t('event_status', 'Event status')}
          </label>
          <select
            className="h-[40px] rounded-[6px] border border-fifth bg-sixth px-[12px] text-[14px] outline-none"
            value={status}
            onChange={(event) => setStatus(event.target.value)}
          >
            <option value="">{t('all_statuses', 'All statuses')}</option>
            {['QUEUED', 'DELIVERING', 'DELIVERED', 'PARTIAL', 'FAILED', 'CANCELLED'].map(
              (value) => (
                <option key={value} value={value}>
                  {statusLabel(value, t)}
                </option>
              )
            )}
          </select>
        </div>
        <Button type="button" secondary onClick={() => mutate()}>
          {t('refresh', 'Refresh')}
        </Button>
        {activeCount > 0 && (
          <span className="text-[12px] text-amber-700">
            {activeCount} {t('events_waiting_or_retrying', 'event(s) waiting or retrying')}
          </span>
        )}
        {isValidating && !isLoading && <ReactLoading type="spin" width={20} height={20} />}
      </div>

      <div className="rounded-[8px] border border-fifth overflow-hidden">
        {isLoading ? (
          <div className="h-[240px] flex items-center justify-center">
            <ReactLoading type="spin" width={36} height={36} />
          </div>
        ) : !events?.length ? (
          <div className="p-[40px] text-center text-textItemBlur">
            {t(
              'no_webhook_events_yet',
              'No webhook events yet. Publish a post or send a test webhook to create a stable event record.'
            )}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[900px] text-[13px]">
              <thead>
                <tr className="bg-sixth text-start text-textItemBlur">
                  <th className="p-[12px] text-start font-[500]">{t('event_id', 'Event ID')}</th>
                  <th className="p-[12px] text-start font-[500]">{t('event', 'Event')}</th>
                  <th className="p-[12px] text-start font-[500]">{t('status', 'Status')}</th>
                  <th className="p-[12px] text-start font-[500]">{t('deliveries', 'Deliveries')}</th>
                  <th className="p-[12px] text-start font-[500]">{t('signature', 'Signature')}</th>
                  <th className="p-[12px] text-start font-[500]">{t('created', 'Created')}</th>
                </tr>
              </thead>
              <tbody>
                {events.map((event) => {
                  const expanded = expandedEventId === event.id;
                  const attemptCount = event.deliveries.reduce(
                    (sum, delivery) => sum + (delivery.attempts?.length || delivery.attempt),
                    0
                  );
                  return (
                    <React.Fragment key={event.id}>
                      <tr
                        className="border-t border-newTableBorder cursor-pointer hover:bg-boxHover"
                        onClick={() => setExpandedEventId(expanded ? null : event.id)}
                      >
                        <td className="p-[12px] font-mono break-all max-w-[260px]">
                          {event.eventId}
                        </td>
                        <td className="p-[12px] font-mono">{event.type}</td>
                        <td className="p-[12px]">
                          <StatusBadge status={event.status} />
                        </td>
                        <td className="p-[12px]">
                          <div className="flex flex-col gap-[4px]">
                            {event.deliveries.map((delivery) => (
                              <div key={delivery.id} className="flex items-center gap-[8px]">
                                <StatusBadge status={delivery.status} />
                                <span className="text-[12px] text-textItemBlur">
                                  {delivery.attempt}/{delivery.maxAttempts}
                                </span>
                              </div>
                            ))}
                          </div>
                        </td>
                        <td className="p-[12px]">
                          <div className="flex flex-col gap-[2px]">
                            <span className="text-[12px] text-emerald-600 font-[600]">
                              {t('stable_hmac', 'Stable HMAC')}
                            </span>
                            <span className="font-mono text-[11px] text-textItemBlur">
                              ts {event.signatureTimestamp}
                            </span>
                          </div>
                        </td>
                        <td className="p-[12px] whitespace-nowrap text-textItemBlur">
                          {formatTime(event.createdAt)}
                          <div className="text-[11px]">{attemptCount} HTTP attempt(s)</div>
                        </td>
                      </tr>
                      {expanded && (
                        <tr className="border-t border-newTableBorder bg-newBgColorInner">
                          <td colSpan={6} className="p-[16px]">
                            <WebhookEventDetail event={event} onRetryDelivery={retryDelivery} />
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
