import useSWR from 'swr';
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';

const swrOptions = {
  revalidateOnFocus: false,
  revalidateOnReconnect: false,
  revalidateIfStale: false,
  revalidateOnMount: true,
  refreshWhenHidden: false,
  refreshWhenOffline: false,
};

export interface PublishTaskRecordItem {
  id: string;
  postId: string;
  scheduleKey: string;
  attemptKey: string;
  sequence: number;
  status: string;
  providerIdentifier: string;
  scheduledAt: string;
  scheduleTimezoneName?: string | null;
  workflowId?: string | null;
  externalId?: string | null;
  releaseId?: string | null;
  releaseURL?: string | null;
  error?: string | null;
  suppressed?: boolean;
  providerInvoked?: boolean;
  startedAt?: string | null;
  completedAt?: string | null;
  createdAt: string;
  post?: {
    id: string;
    content: string;
    state: string;
    publishDate: string;
    scheduleTimezoneName?: string | null;
    scheduleRevision?: number;
    releaseId?: string | null;
    releaseURL?: string | null;
    integration?: {
      id: string;
      name: string;
      providerIdentifier: string;
      picture?: string | null;
    };
  };
}

export interface PublishTimelineResponse {
  post: any;
  authority: {
    instant: string;
    utc: { formatted: string; timeZone: string };
    savedTimezone: string | null;
    savedWall: { formatted: string; timeZone: string };
    currentWall: { formatted: string; timeZone: string };
  };
  scheduleKey: string;
  identities: Array<{
    scheduleKey: string;
    scheduledAt: string;
    scheduleTimezoneName: string | null;
    status: string;
    attemptCount: number;
    providerInvocationCount: number;
    completion: {
      taskRecordId: string;
      externalId: string;
      releaseId: string;
      releaseURL: string;
      completedAt: string;
      workflowId?: string | null;
    } | null;
    attempts: PublishTaskRecordItem[];
  }>;
  timeline: Array<{
    id: string;
    type: string;
    at: string;
    message: string;
    status?: string;
    externalId?: string;
    releaseURL?: string;
    error?: string;
    scheduleKey?: string;
    attemptKey?: string;
    workflowId?: string;
    timeZone?: string;
  }>;
  counts: {
    taskRecords: number;
    identities: number;
    completions: number;
    providerCalls: number;
    suppressedRetries: number;
  };
}

export const usePublishTaskRecords = (
  query: {
    page?: number;
    pageSize?: number;
    state?: string;
    postId?: string;
    search?: string;
  } = {},
) => {
  const fetch = useFetch();
  const params = new URLSearchParams();
  if (query.page) params.set('page', String(query.page));
  if (query.pageSize) params.set('pageSize', String(query.pageSize));
  if (query.state) params.set('state', query.state);
  if (query.postId) params.set('postId', query.postId);
  if (query.search) params.set('search', query.search);
  const queryString = params.toString();

  return useSWR<{
    total: number;
    page: number;
    pageSize: number;
    items: PublishTaskRecordItem[];
  }>(
    `publish-task-records-${queryString}`,
    async () => {
      return await (
        await fetch(
          `/posts/publish-records${queryString ? `?${queryString}` : ''}`,
        )
      ).json();
    },
    swrOptions,
  );
};

export const usePublishTimeline = (postId?: string | null) => {
  const fetch = useFetch();
  return useSWR<PublishTimelineResponse>(
    postId ? `publish-timeline-${postId}` : null,
    async () => {
      return await (await fetch(`/posts/${postId}/publish-timeline`)).json();
    },
    swrOptions,
  );
};
