'use client';

import { FC, useCallback, useEffect } from 'react';
import { useSWRConfig } from 'swr';
import {
  CHANNEL_SCHEDULE_SYNC_CHANNEL,
  CHANNEL_SCHEDULE_STORAGE_EVENT_KEY,
  isChannelOrPostsSWRKey,
} from '@gitroom/frontend/components/layout/channel-sync.events';

export { notifyChannelScheduleChanged } from '@gitroom/frontend/components/layout/channel-sync.events';

export const ChannelScheduleSync: FC = () => {
  const { mutate } = useSWRConfig();

  const refreshChannelScreens = useCallback(() => {
    void mutate((key: unknown) => isChannelOrPostsSWRKey(key), undefined, {
      revalidate: true,
    });
  }, [mutate]);

  useEffect(() => {
    let channel: BroadcastChannel | undefined;

    const onChannelMessage = () => {
      refreshChannelScreens();
    };

    const onStorage = (event: StorageEvent) => {
      if (event.key === CHANNEL_SCHEDULE_STORAGE_EVENT_KEY) {
        refreshChannelScreens();
      }
    };

    const onFocus = () => {
      refreshChannelScreens();
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        refreshChannelScreens();
      }
    };

    if (typeof BroadcastChannel !== 'undefined') {
      channel = new BroadcastChannel(CHANNEL_SCHEDULE_SYNC_CHANNEL);
      channel.addEventListener('message', onChannelMessage);
    }

    window.addEventListener('storage', onStorage);
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibilityChange);

    return () => {
      channel?.removeEventListener('message', onChannelMessage);
      channel?.close();
      window.removeEventListener('storage', onStorage);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [refreshChannelScreens]);

  return null;
};
