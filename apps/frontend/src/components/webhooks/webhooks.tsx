'use client';

import React, { FC, Fragment, useCallback, useEffect, useState } from 'react';
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';
import useSWR from 'swr';
import { useUser } from '@gitroom/frontend/components/layout/user.context';
import { Button } from '@gitroom/react/form/button';
import { useModals } from '@gitroom/frontend/components/layout/new-modal';
import { Input } from '@gitroom/react/form/input';
import { FormProvider, useForm } from 'react-hook-form';
import { array, object, string } from 'yup';
import { yupResolver } from '@hookform/resolvers/yup';
import { Select } from '@gitroom/react/form/select';
import { PickPlatforms } from '@gitroom/frontend/components/launches/helpers/pick.platform.component';
import { useToaster } from '@gitroom/react/toaster/toaster';
import clsx from 'clsx';
import { deleteDialog } from '@gitroom/react/helpers/delete.dialog';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
import { useSearchParams } from 'next/navigation';
import { Slider } from '@gitroom/react/form/slider';
import { WebhookEvents } from '@gitroom/frontend/components/webhooks/webhook-events';

const WebhookSecretDialog: FC<{ webhook: { id: string; name: string } }> = ({ webhook }) => {
  const fetch = useFetch();
  const t = useT();
  const toaster = useToaster();
  const [secret, setSecret] = useState('');
  const [loading, setLoading] = useState(true);
  const [revealed, setRevealed] = useState(false);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const response = await fetch(`/webhooks/${webhook.id}/secret`);
        const result = await response.json().catch(() => ({}));
        if (!response.ok) {
          throw new Error(result?.message || 'Failed to load signing secret');
        }
        if (active) {
          setSecret(result.signingSecret || '');
        }
      } catch (error: any) {
        toaster.show(error?.message || 'Failed to load signing secret', 'warning');
      } finally {
        if (active) {
          setLoading(false);
        }
      }
    })();
    return () => {
      active = false;
    };
  }, [fetch, toaster, webhook.id]);

  const copySecret = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(secret);
    } catch {
      const textarea = document.createElement('textarea');
      textarea.value = secret;
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      textarea.select();
      document.execCommand('copy');
      textarea.remove();
    }
    toaster.show(t('webhook_secret_copied', 'Signing secret copied'), 'success');
  }, [secret, t, toaster]);

  return (
    <div className="flex flex-col gap-[14px] w-[560px] max-w-[80vw]">
      <p className="text-[13px] leading-[20px] text-textItemBlur">
        {t(
          'webhook_secret_explanation',
          'Use this secret to verify the HMAC-SHA256 signature in x-postiz-signature. Retries for the same event reuse the same event ID, timestamp and signed body.'
        )}
      </p>
      <div className="flex items-center gap-[8px] rounded-[8px] border border-fifth bg-sixth p-[12px]">
        <code className="flex-1 min-w-0 break-all font-mono text-[12px]">
          {loading ? t('loading', 'Loading…') : revealed ? secret : '•'.repeat(Math.max(12, secret.length))}
        </code>
        <Button type="button" secondary onClick={() => setRevealed((value) => !value)}>
          {revealed ? t('hide', 'Hide') : t('reveal', 'Reveal')}
        </Button>
        <Button type="button" onClick={copySecret} disabled={!secret || loading}>
          {t('copy', 'Copy')}
        </Button>
      </div>
      <div className="rounded-[8px] border border-fifth bg-sixth p-[12px] font-mono text-[11px] leading-[18px] break-all">
        <div>x-postiz-event-id: evt_…</div>
        <div>x-postiz-timestamp: 1796436000</div>
        <div>x-postiz-signature: v1=HMAC_SHA256(secret, &quot;timestamp.rawBody&quot;)</div>
      </div>
    </div>
  );
};

export const Webhooks: FC = () => {
  const fetch = useFetch();
  const user = useUser();
  const modal = useModals();
  const toaster = useToaster();
  const t = useT();
  const searchParams = useSearchParams();
  const [view, setView] = useState<'list' | 'events'>(
    searchParams.get('eventId') || searchParams.get('webhookId') ? 'events' : 'list'
  );
  const list = useCallback(async () => {
    return (await fetch('/webhooks')).json();
  }, []);
  const { data, mutate } = useSWR('webhooks', list);
  const addWebhook = useCallback(
    (data?: any) => () => {
      modal.openModal({
        title: data ? t('update_webhook', 'Update webhook') : t('add_webhook', 'Add webhook'),
        withCloseButton: true,
        children: <AddOrEditWebhook data={data} reload={mutate} />,
      });
    },
    [t]
  );
  const deleteHook = useCallback(
    (data: any) => async () => {
      if (
        await deleteDialog(
          t(
            'are_you_sure_you_want_to_delete',
            `Are you sure you want to delete ${data.name}?`,
            { name: data.name }
          )
        )
      ) {
        const response = await fetch(`/webhooks/${data.id}`, {
          method: 'DELETE',
        });
        const result = await response.json().catch(() => ({}));
        mutate();
        toaster.show(
          t(
            'webhook_deleted_with_cancelled_queue',
            'Webhook deleted successfully. {{count}} queued delivery(ies) cancelled.',
            { count: result.cancelledDeliveries || 0 }
          ),
          'success'
        );
      }
    },
    [fetch, mutate, t, toaster]
  );

  const toggleActive = useCallback(
    async (hook: any, active: boolean) => {
      try {
        const response = await fetch(`/webhooks/${hook.id}/active`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ active }),
        });
        const result = await response.json().catch(() => ({}));
        if (!response.ok) {
          throw new Error(result?.message || 'Failed to update webhook');
        }
        await mutate();
        toaster.show(
          active
            ? t('webhook_enabled_successfully', 'Webhook enabled')
            : t(
                'webhook_disabled_queue_cancelled',
                'Webhook disabled. {{count}} queued or retrying delivery(ies) cancelled.',
                { count: result.cancelledDeliveries || 0 }
              ),
          'success'
        );
      } catch (error: any) {
        toaster.show(error?.message || 'Failed to update webhook', 'warning');
        await mutate();
      }
    },
    [fetch, mutate, t, toaster]
  );

  const sendSavedTest = useCallback(
    (hook: any) => async () => {
      try {
        const response = await fetch(`/webhooks/${hook.id}/test`, { method: 'POST' });
        const result = await response.json().catch(() => ({}));
        if (!response.ok) {
          throw new Error(result?.message || 'Failed to send test webhook');
        }
        const deliveryStatus = result?.result?.status;
        if (deliveryStatus === 'FAILED') {
          toaster.show(
            t('webhook_test_failed_recorded', 'Test event was recorded but delivery failed; open Event records for details.'),
            'warning'
          );
        } else if (deliveryStatus === 'PENDING') {
          toaster.show(
            t('webhook_test_retry_scheduled', 'Test event was recorded and a retry is scheduled; open Event records.'),
            'success'
          );
        } else {
          toaster.show(
            t('webhook_test_event_recorded', 'Test event triggered. Open Event records to inspect it.'),
            'success'
          );
        }
        setView('events');
      } catch (error: any) {
        toaster.show(error?.message || 'Failed to send test webhook', 'warning');
      }
    },
    [fetch, t, toaster]
  );

  const showSecret = useCallback(
    (hook: any) => () => {
      modal.openModal({
        title: t('webhook_signing_secret', 'Webhook signing secret'),
        withCloseButton: true,
        size: 620,
        children: <WebhookSecretDialog webhook={hook} />,
      });
    },
    [modal, t]
  );

  return (
    <div className="flex flex-col">
      <h3 className="text-[20px]">
        {t('webhooks', 'Webhooks')} ({data?.length || 0}/{user?.tier?.webhooks})
      </h3>
      <div className="text-customColor18 mt-[4px]">
        {t(
          'webhooks_are_a_way_to_get_notified_when_something_happens_in_postiz_via_an_http_request',
          'Webhooks are a way to get notified when something happens in Postiz via\n        an HTTP request.'
        )}
      </div>
      <div className="my-[16px] mt-[16px] flex flex-wrap items-center justify-between gap-[12px]">
        <div className="flex gap-[8px]">
          <Button
            secondary={view !== 'list'}
            onClick={() => setView('list')}
            className={clsx(view === 'list' && '!bg-btnPrimary !text-white')}
          >
            {t('webhook_endpoints', 'Endpoints')}
          </Button>
          <Button
            secondary={view !== 'events'}
            onClick={() => setView('events')}
            className={clsx(view === 'events' && '!bg-btnPrimary !text-white')}
          >
            {t('webhook_event_records', 'Event records')}
          </Button>
        </div>
        {view === 'list' && (
          <Button onClick={addWebhook()}>
            {t('add_a_webhook', 'Add a webhook')}
          </Button>
        )}
      </div>

      {view === 'events' ? (
        <WebhookEvents
          key={searchParams.get('eventId') || searchParams.get('webhookId') || 'webhook-events'}
          initialEventId={searchParams.get('eventId')}
          initialWebhookId={searchParams.get('webhookId')}
        />
      ) : (
        <div className="bg-sixth border-fifth items-center border rounded-[4px] p-[24px] flex gap-[24px]">
          <div className="flex flex-col w-full">
            {!!data?.length && (
              <div className="grid grid-cols-[minmax(130px,1fr)_minmax(180px,1.3fr)_112px_150px_150px] w-full gap-x-[12px] gap-y-[12px] items-center">
                <div>{t('name', 'Name')}</div>
                <div>{t('url', 'URL')}</div>
                <div>{t('status', 'Status')}</div>
                <div>{t('delivery', 'Delivery')}</div>
                <div>{t('actions', 'Actions')}</div>
                {data?.map((p: any) => (
                  <Fragment key={p.id}>
                    <div className="flex flex-col justify-center font-[600] min-w-0">
                      <span className="truncate" title={p.name}>{p.name}</span>
                    </div>
                    <div className="flex flex-col justify-center text-textItemBlur min-w-0">
                      <span className="truncate font-mono text-[12px]" title={p.url}>{p.url}</span>
                    </div>
                    <div className="flex items-center gap-[8px]">
                      <Slider
                        value={p.active === false ? 'off' : 'on'}
                        label={t('toggle_webhook_active', 'Enable or disable webhook')}
                        onChange={(value) => toggleActive(p, value === 'on')}
                      />
                      <span
                        className={clsx(
                          'text-[12px] font-[600]',
                          p.active === false ? 'text-red-600' : 'text-emerald-600'
                        )}
                      >
                        {p.active === false ? t('disabled', 'Off') : t('enabled', 'On')}
                      </span>
                    </div>
                    <div className="flex flex-col gap-[8px]">
                      <Button secondary onClick={() => setView('events')}>
                        {t('records', 'Records')}
                      </Button>
                      <Button secondary onClick={sendSavedTest(p)}>
                        {t('send_test', 'Send test')}
                      </Button>
                    </div>
                    <div className="flex flex-col gap-[8px]">
                      <Button secondary onClick={showSecret(p)}>
                        {t('webhook_secret', 'Secret')}
                      </Button>
                      <Button onClick={addWebhook(p)}>
                        {t('edit', 'Edit')}
                      </Button>
                      <Button secondary onClick={deleteHook(p)}>
                        {t('delete', 'Delete')}
                      </Button>
                    </div>
                  </Fragment>
                ))}
              </div>
            )}
            {!data?.length && (
              <div className="py-[24px] text-center text-textItemBlur">
                {t('no_webhooks_yet', 'No webhooks yet. Add one to receive post events.')}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
const details = object().shape({
  name: string().required(),
  url: string().url().required(),
  integrations: array(),
});
const getWebhookOptions = (t: (key: string, fallback: string) => string) => [
  {
    label: t('all_integrations', 'All integrations'),
    value: 'all',
  },
  {
    label: t('specific_integrations', 'Specific integrations'),
    value: 'specific',
  },
];
export const AddOrEditWebhook: FC<{
  data?: any;
  reload: () => void;
}> = (props) => {
  const { data, reload } = props;
  const fetch = useFetch();
  const t = useT();
  const options = getWebhookOptions(t);
  const [allIntegrations, setAllIntegrations] = useState(
    (data?.integrations?.length || 0) > 0 ? options[1] : options[0]
  );
  const modal = useModals();
  const toast = useToaster();
  const form = useForm({
    resolver: yupResolver(details),
    values: {
      name: data?.name || '',
      url: data?.url || '',
      integrations: data?.integrations?.map((p: any) => p.integration) || [],
    },
  });
  const integrations = form.watch('integrations');
  const integration = useCallback(async () => {
    return (await fetch('/integrations/list')).json();
  }, []);
  const changeIntegration = useCallback(
    (e: React.ChangeEvent<HTMLSelectElement>) => {
      const findValue = options.find(
        (option) => option.value === e.target.value
      )!;
      setAllIntegrations(findValue);
      if (findValue.value === 'all') {
        form.setValue('integrations', []);
      }
    },
    []
  );
  const { data: dataList, isLoading } = useSWR('integrations', integration, {
    revalidateOnFocus: false,
    revalidateOnReconnect: false,
    revalidateIfStale: false,
    revalidateOnMount: true,
    refreshWhenHidden: false,
    refreshWhenOffline: false,
  });
  const callBack = useCallback(
    async (values: any) => {
      await fetch('/webhooks', {
        method: data?.id ? 'PUT' : 'POST',
        body: JSON.stringify({
          ...(data?.id
            ? {
                id: data.id,
              }
            : {}),
          ...values,
        }),
      });
      toast.show(
        data?.id
          ? t('webhook_updated_successfully', 'Webhook updated successfully')
          : t('webhook_added_successfully', 'Webhook added successfully'),
        'success'
      );
      modal.closeAll();
      reload();
    },
    [data, integrations]
  );
  const sendTest = useCallback(async () => {
    if (data?.id) {
      try {
        const response = await fetch(`/webhooks/${data.id}/test`, { method: 'POST' });
        const result = await response.json().catch(() => ({}));
        if (!response.ok) {
          throw new Error(result?.message || 'Failed to send test webhook');
        }
        const deliveryStatus = result?.result?.status;
        if (deliveryStatus === 'FAILED') {
          toast.show(
            t('webhook_test_failed_recorded', 'Test event was recorded but delivery failed; open Event records for details.'),
            'warning'
          );
        } else if (deliveryStatus === 'PENDING') {
          toast.show(
            t('webhook_test_retry_scheduled', 'Test event was recorded and a retry is scheduled; open Event records.'),
            'success'
          );
        } else {
          toast.show(
            t('webhook_test_event_recorded', 'Test event triggered. Open Event records to inspect it.'),
            'success'
          );
        }
      } catch (error: any) {
        toast.show(error?.message || 'Failed to send test webhook', 'warning');
      }
      return;
    }

    const url = form.getValues('url');
    toast.show(t('webhook_sent', 'Webhook send'), 'success');
    try {
      await fetch(`/webhooks/send?url=${encodeURIComponent(url)}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify([
          {
            id: 'cm6tcts4f0005qcwit25cis26',
            content: 'This is the first post to instagram',
            publishDate: '2025-02-06T13:09:00.000Z',
            releaseURL: 'https://facebook.com/release/release',
            state: 'PUBLISHED',
            integration: {
              id: 'cm6s4uyou0001i2r47pxix6z1',
              name: 'test',
              providerIdentifier: 'instagram',
              picture: 'https://uploads.gitroom.com/F6LSCD8wrrQ.jpeg',
              type: 'social',
            },
          },
          {
            id: 'cm6tcts4f0005qcwit25cis26',
            content: 'This is the second post to facebook',
            publishDate: '2025-02-06T13:09:00.000Z',
            releaseURL: 'https://facebook.com/release2/release2',
            state: 'PUBLISHED',
            integration: {
              id: 'cm6s4uyou0001i2r47pxix6z1',
              name: 'test2',
              providerIdentifier: 'facebook',
              picture: 'https://uploads.gitroom.com/F6LSCD8wrrQ.jpeg',
              type: 'social',
            },
          },
        ]),
      });
    } catch (e: any) {
      /** empty **/
    }
  }, [data?.id, fetch, form, t, toast]);

  return (
    <FormProvider {...form}>
      <form onSubmit={form.handleSubmit(callBack)}>
        <div className="relative flex gap-[20px] flex-col flex-1 rounded-[4px] pt-0">
          <div>
            <Input
              label="Name"
              translationKey="label_name"
              {...form.register('name')}
            />
            <Input
              label="URL"
              translationKey="label_url"
              {...form.register('url')}
            />
            <Select
              value={allIntegrations.value}
              name="integrations"
              label="Integrations"
              translationKey="label_integrations"
              disableForm={true}
              onChange={changeIntegration}
            >
              {options.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </Select>
            {allIntegrations.value === 'specific' && dataList && !isLoading && (
              <PickPlatforms
                integrations={dataList.integrations}
                selectedIntegrations={integrations as any[]}
                onChange={(e) => form.setValue('integrations', e)}
                singleSelect={false}
                toolTip={true}
                isMain={true}
              />
            )}
            <div className="flex gap-[10px]">
              <Button
                type="submit"
                className="mt-[24px]"
                disabled={
                  !form.formState.isValid ||
                  (allIntegrations.value === 'specific' &&
                    !integrations?.length)
                }
              >
                {t('save', 'Save')}
              </Button>
              <Button
                type="button"
                secondary={true}
                className="mt-[24px]"
                onClick={sendTest}
                disabled={
                  !form.formState.isValid ||
                  (allIntegrations.value === 'specific' &&
                    !integrations?.length)
                }
              >
                {t('send_test', 'Send Test')}
              </Button>
            </div>
          </div>
        </div>
      </form>
    </FormProvider>
  );
};
