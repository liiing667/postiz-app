'use client';

import { FC, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import {
  usePublishTaskRecords,
  usePublishTimeline,
  type PublishTaskRecordItem,
  type PublishTimelineResponse,
} from './use.publish.records';
import {
  fromUtc,
  getTimezone,
} from '@gitroom/frontend/components/layout/set.timezone';

const formatTime = (value?: string | null) =>
  value ? fromUtc(value).format('YYYY-MM-DD HH:mm:ss') : '—';

const statusClass = (status: string) => {
  if (
    status === 'COMPLETED' ||
    status === 'PUBLISHED' ||
    status === 'CONFIRMED'
  ) {
    return 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30';
  }
  if (status === 'DEDUPED') {
    return 'bg-sky-500/15 text-sky-300 border-sky-500/30';
  }
  if (status === 'FAILED' || status === 'UNKNOWN') {
    return 'bg-red-500/15 text-red-300 border-red-500/30';
  }
  if (status === 'SUPERSEDED') {
    return 'bg-zinc-500/15 text-zinc-300 border-zinc-500/30';
  }
  return 'bg-amber-500/15 text-amber-300 border-amber-500/30';
};

const TimelinePanel: FC<{ postId: string }> = ({ postId }) => {
  const { data, error, isLoading, mutate } = usePublishTimeline(postId);
  if (isLoading) {
    return (
      <div className="p-6 text-textItemBlur">Loading publish timeline…</div>
    );
  }
  if (error || !data) {
    return (
      <div className="p-6 rounded-[12px] border border-red-500/30 bg-red-500/10 text-red-200">
        Could not load the publish timeline.
        <button className="ml-3 underline" onClick={() => mutate()}>
          Retry
        </button>
      </div>
    );
  }

  return <TimelineView data={data} />;
};

const TimelineView: FC<{ data: PublishTimelineResponse }> = ({ data }) => {
  const zone = getTimezone();
  return (
    <section className="rounded-[16px] border border-newBorder bg-newBgColorInner p-[24px]">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 className="text-[20px] font-[700] text-textColor">
            Publish timeline
          </h2>
          <p className="mt-1 text-[13px] text-textItemBlur">
            One schedule identity per Post revision. Retry records stay visible
            while the completion is projected once.
          </p>
        </div>
        <div className="rounded-[12px] border border-newBorder bg-newBg p-3 px-4 text-right">
          <div className="text-[11px] uppercase tracking-wide text-textItemBlur">
            Authoritative send time
          </div>
          <div className="mt-1 text-[18px] font-[700] text-textColor">
            {fromUtc(data.authority.instant).format('YYYY-MM-DD HH:mm:ss')}
          </div>
          <div className="text-[12px] text-textItemBlur">
            {zone} · {data.authority.instant}
          </div>
        </div>
      </div>

      <div className="mt-5 grid grid-cols-2 gap-3 md:grid-cols-4">
        {[
          ['Task records', data.counts.taskRecords],
          ['Schedule identities', data.counts.identities],
          ['Completions', data.counts.completions],
          ['Provider calls', data.counts.providerCalls],
        ].map(([label, value]) => (
          <div
            key={String(label)}
            className="rounded-[12px] border border-newBorder bg-newBg p-4"
          >
            <div className="text-[24px] font-[700] text-textColor">{value}</div>
            <div className="text-[12px] text-textItemBlur">{label}</div>
          </div>
        ))}
      </div>

      <ol className="mt-6 space-y-0 border-s border-newBorder">
        {data.timeline.map((event) => (
          <li key={event.id} className="relative ms-5 pb-5 ps-5 last:pb-0">
            <span className="absolute -start-[5px] top-1 h-[10px] w-[10px] rounded-full bg-btnPrimary ring-4 ring-newBgColorInner" />
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[13px] font-[600] text-textColor">
                {event.message}
              </span>
              {event.status && (
                <span
                  className={`rounded-full border px-2 py-0.5 text-[10px] font-[700] ${statusClass(
                    event.status,
                  )}`}
                >
                  {event.status}
                </span>
              )}
            </div>
            <div className="mt-1 text-[12px] text-textItemBlur">
              {formatTime(event.at)} · {event.type}
              {event.externalId ? ` · platform post ${event.externalId}` : ''}
            </div>
            {event.releaseURL && (
              <a
                href={event.releaseURL}
                target="_blank"
                rel="noreferrer"
                className="mt-1 inline-block text-[12px] text-btnPrimary underline"
              >
                Open published post
              </a>
            )}
            {event.error && (
              <pre className="mt-2 max-w-full overflow-x-auto whitespace-pre-wrap rounded-[8px] bg-red-500/10 p-3 text-[12px] text-red-200">
                {event.error}
              </pre>
            )}
          </li>
        ))}
      </ol>
    </section>
  );
};

const TaskRecordRow: FC<{ record: PublishTaskRecordItem }> = ({ record }) => (
  <tr className="border-t border-newBorder align-top">
    <td className="p-3">
      <div className="font-[600] text-textColor">
        {record.providerIdentifier}
      </div>
      <div className="mt-1 text-[11px] text-textItemBlur">
        {record.activityId || record.attemptKey}
      </div>
      {record.workflowId && (
        <div className="mt-1 text-[11px] text-textItemBlur">
          {record.workflowId}
        </div>
      )}
    </td>
    <td className="p-3 whitespace-nowrap text-textColor">
      {formatTime(record.scheduledAt)}
    </td>
    <td className="p-3">
      <span
        className={`inline-block rounded-full border px-2 py-0.5 text-[10px] font-[700] ${statusClass(
          record.status,
        )}`}
      >
        {record.status}
      </span>
      {record.suppressed && (
        <div className="mt-1 text-[11px] text-sky-300">
          provider call suppressed
        </div>
      )}
    </td>
    <td className="p-3 text-textColor">
      {record.externalId || '—'}
      {record.releaseURL && (
        <a
          href={record.releaseURL}
          target="_blank"
          rel="noreferrer"
          className="block text-[12px] text-btnPrimary underline"
        >
          Open
        </a>
      )}
    </td>
    <td className="p-3 text-[12px] text-textItemBlur">
      <div>claimed: {formatTime(record.startedAt || record.createdAt)}</div>
      <div>finished: {formatTime(record.completedAt)}</div>
      {record.error && (
        <div
          className="mt-1 max-w-[280px] truncate text-red-300"
          title={record.error}
        >
          {record.error}
        </div>
      )}
    </td>
  </tr>
);

export const PublishRecordsComponent: FC = () => {
  const searchParams = useSearchParams();
  const postId = searchParams.get('postId') || undefined;
  const [page, setPage] = useState(1);
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [state, setState] = useState('');
  const pageSize = 25;
  const { data, isLoading, error, mutate } = usePublishTaskRecords({
    page,
    pageSize,
    postId,
    state: state || undefined,
    search: search || undefined,
  });

  return (
    <main className="mx-auto flex w-full max-w-[1400px] flex-col gap-5 p-[24px]">
      <header>
        <h1 className="text-[28px] font-[800] text-textColor">
          Publish task records
        </h1>
        <p className="mt-1 text-[14px] text-textItemBlur">
          Durable Temporal attempts, retry dedupe, and the authoritative
          schedule instant.
        </p>
      </header>

      {postId && <TimelinePanel postId={postId} />}

      <section className="rounded-[16px] border border-newBorder bg-newBgColorInner p-[20px]">
        <div className="flex flex-wrap items-center gap-3">
          <input
            value={searchInput}
            onChange={(event) => setSearchInput(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                setSearch(searchInput.trim());
                setPage(1);
              }
            }}
            placeholder="Search post, workflow, platform id…"
            className="h-[40px] min-w-[260px] flex-1 rounded-[10px] border border-newColColor bg-newBgInner px-3 text-[14px] text-textColor outline-none"
          />
          <select
            value={state}
            onChange={(event) => {
              setState(event.target.value);
              setPage(1);
            }}
            className="h-[40px] rounded-[10px] border border-newColColor bg-newBgInner px-3 text-[14px] text-textColor"
          >
            <option value="">All states</option>
            {[
              'QUEUED',
              'CLAIMED',
              'PUBLISHED',
              'PENDING',
              'CONFIRMED',
              'COMPLETED',
              'FAILED',
              'UNKNOWN',
              'DEDUPED',
              'SUPERSEDED',
            ].map((value) => (
              <option key={value} value={value}>
                {value}
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={() => {
              setSearch(searchInput.trim());
              setPage(1);
            }}
            className="h-[40px] rounded-[10px] bg-btnPrimary px-4 text-[14px] font-[700] text-white"
          >
            Search
          </button>
          <button
            type="button"
            onClick={() => mutate()}
            className="h-[40px] rounded-[10px] border border-newColColor px-4 text-[14px] text-textColor"
          >
            Refresh
          </button>
        </div>

        <div className="mt-4 overflow-x-auto">
          {isLoading ? (
            <div className="p-8 text-textItemBlur">Loading task records…</div>
          ) : error ? (
            <div className="rounded-[12px] border border-red-500/30 bg-red-500/10 p-4 text-red-200">
              Could not load task records.
            </div>
          ) : !data?.items?.length ? (
            <div className="p-8 text-center text-textItemBlur">
              No publish task records yet.
            </div>
          ) : (
            <table className="w-full min-w-[900px] border-collapse text-left text-[13px]">
              <thead>
                <tr className="text-[11px] uppercase tracking-wide text-textItemBlur">
                  <th className="p-3">Channel / workflow</th>
                  <th className="p-3">Authoritative time</th>
                  <th className="p-3">Status</th>
                  <th className="p-3">Platform identity</th>
                  <th className="p-3">Attempt timing / error</th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((record) => (
                  <TaskRecordRow key={record.id} record={record} />
                ))}
              </tbody>
            </table>
          )}
        </div>

        {data && data.total > pageSize && (
          <div className="mt-4 flex items-center justify-between text-[13px] text-textItemBlur">
            <span>
              Page {data.page} of {Math.ceil(data.total / data.pageSize)} ·{' '}
              {data.total} records
            </span>
            <div className="flex gap-2">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => setPage((current) => Math.max(1, current - 1))}
                className="rounded-[8px] border border-newColColor px-3 py-1 disabled:opacity-40"
              >
                Previous
              </button>
              <button
                type="button"
                disabled={page * pageSize >= data.total}
                onClick={() => setPage((current) => current + 1)}
                className="rounded-[8px] border border-newColColor px-3 py-1 disabled:opacity-40"
              >
                Next
              </button>
            </div>
          </div>
        )}
      </section>
    </main>
  );
};
