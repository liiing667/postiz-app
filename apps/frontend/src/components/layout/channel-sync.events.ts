export const CHANNEL_SCHEDULE_SYNC_CHANNEL = 'postiz-channel-schedule';
const CHANNEL_SCHEDULE_STORAGE_KEY = 'postiz:channel-schedule-event';

export interface ChannelScheduleSyncEvent {
  type: 'channel-schedule-changed';
  at: number;
  integrationId?: string;
  organizationId?: string;
  resumed?: boolean;
}

// The reconnect flow runs in one window/tab while a team member can have the
// Channels/Calendar screen open in another. BroadcastChannel updates same-origin
// windows immediately; the localStorage event is the fallback for older
// browsers and for events emitted from another tab context.
export const notifyChannelScheduleChanged = (
  detail: Omit<ChannelScheduleSyncEvent, 'type' | 'at'> = {}
) => {
  if (typeof window === 'undefined') {
    return;
  }

  const event: ChannelScheduleSyncEvent = {
    type: 'channel-schedule-changed',
    at: Date.now(),
    ...detail,
  };

  try {
    if (typeof BroadcastChannel !== 'undefined') {
      const channel = new BroadcastChannel(CHANNEL_SCHEDULE_SYNC_CHANNEL);
      channel.postMessage(event);
      channel.close();
    }
  } catch {
    /** storage event fallback still works */
  }

  try {
    window.localStorage.setItem(
      CHANNEL_SCHEDULE_STORAGE_KEY,
      JSON.stringify(event)
    );
  } catch {
    /** private mode or quota: focus refresh still reconciles the screen */
  }
};

export const CHANNEL_SCHEDULE_STORAGE_EVENT_KEY = CHANNEL_SCHEDULE_STORAGE_KEY;

export const isChannelOrPostsSWRKey = (key: unknown): key is string =>
  typeof key === 'string' &&
  (key === '/integrations/list' || key.startsWith('/posts-'));
