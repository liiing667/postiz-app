import { Injectable, NotFoundException } from '@nestjs/common';
import { PostPublishTaskStatus } from '@prisma/client';
import type { PostResponse } from '@gitroom/nestjs-libraries/integrations/social/social.integrations.interface';
import { makeId } from '@gitroom/nestjs-libraries/services/make.is';
import { PrismaRepository } from '@gitroom/nestjs-libraries/database/prisma/prisma.service';
import {
  PostPublishTaskRecordRepository,
  type ListPublishTaskRecordsQuery,
} from './post-publish-task-record.repository';
import {
  buildScheduleIdentityKey,
  formatScheduleWallTime,
  parseScheduleInstant,
} from '@gitroom/nestjs-libraries/services/schedule.time';

export interface PublishActivityExecution {
  workflowId?: string;
  workflowRunId?: string;
  activityId?: string;
  attempt?: number;
}

export interface BeginPublishAttemptInput {
  organizationId: string;
  post: {
    id: string;
    publishDate: Date | string;
    scheduleTimezoneName?: string | null;
    scheduleRevision?: number | null;
  };
  providerIdentifier: string;
  execution?: PublishActivityExecution;
}

export interface BeginPublishAttemptResult {
  record: any;
  cachedResponse?: PostResponse;
}

const ACCEPTED_STATUSES = [
  PostPublishTaskStatus.PUBLISHED,
  PostPublishTaskStatus.PENDING,
  PostPublishTaskStatus.CONFIRMED,
  PostPublishTaskStatus.COMPLETED,
  // A deduped replay carries the original accepted platform response and is
  // itself a valid cache hit for the next retry.
  PostPublishTaskStatus.DEDUPED,
];

const TERMINAL_FAILURE_STATUSES = [
  PostPublishTaskStatus.FAILED,
  PostPublishTaskStatus.UNKNOWN,
  PostPublishTaskStatus.SUPERSEDED,
];

@Injectable()
export class PostPublishLedgerService {
  constructor(
    private readonly _records: PostPublishTaskRecordRepository,
    private readonly _post: PrismaRepository<'post'>,
  ) {}

  buildScheduleKey(post: BeginPublishAttemptInput['post']): string {
    return buildScheduleIdentityKey(post);
  }

  async beginPublishAttempt(
    input: BeginPublishAttemptInput,
  ): Promise<BeginPublishAttemptResult> {
    const baseScheduleKey = this.buildScheduleKey(input.post);
    // Root schedules use the stable workflow id `post_<postId>` for every
    // retry/new execution of the same occurrence. Recurring posts start a
    // distinct child workflow (`post_<postId>_<id>`) for each occurrence;
    // scoping by that workflow keeps intended recurrence publishes separate
    // while still deduplicating retries inside one run.
    const rootWorkflowId = `post_${input.post.id}`;
    const scheduleKey =
      input.execution?.workflowId &&
      input.execution.workflowId !== rootWorkflowId
        ? `${baseScheduleKey}:wf:${input.execution.workflowId}`
        : baseScheduleKey;
    const scheduledAt = parseScheduleInstant(input.post.publishDate);
    const accepted = await this._records.findLatestAccepted(scheduleKey);

    // A retry/new Temporal execution can arrive after the platform accepted
    // the post but before the workflow marked Post.PUBLISHED. Reuse the
    // recorded platform identity instead of calling the provider again.
    if (accepted?.externalId && ACCEPTED_STATUSES.includes(accepted.status)) {
      const cachedResponse: PostResponse =
        accepted.result &&
        typeof accepted.result === 'object' &&
        'postId' in (accepted.result as Record<string, unknown>)
          ? (accepted.result as PostResponse)
          : {
              id: input.post.id,
              postId: accepted.externalId,
              releaseURL: accepted.releaseURL || '',
              status:
                accepted.status === PostPublishTaskStatus.PENDING
                  ? 'pending'
                  : 'completed',
              ...(accepted.pendingData
                ? { pendingData: accepted.pendingData }
                : {}),
            };

      const sequence =
        (await this._records.countByScheduleKey(scheduleKey)) + 1;
      const replayRecord = await this._records.create({
        organizationId: input.organizationId,
        postId: input.post.id,
        scheduleKey,
        attemptKey: `${input.execution?.activityId || makeId(12)}:replay:${makeId(8)}`,
        sequence,
        status: PostPublishTaskStatus.DEDUPED,
        providerIdentifier: input.providerIdentifier,
        scheduledAt,
        scheduleTimezoneName: input.post.scheduleTimezoneName || null,
        workflowId: input.execution?.workflowId,
        workflowRunId: input.execution?.workflowRunId,
        activityId: input.execution?.activityId,
        activityAttempt: input.execution?.attempt,
        externalId: accepted.externalId,
        releaseId: accepted.releaseId || accepted.externalId,
        releaseURL: accepted.releaseURL,
        pendingData: accepted.pendingData,
        result: cachedResponse,
        suppressed: true,
        providerInvoked: false,
        startedAt: new Date(),
        completedAt: new Date(),
      });

      return { record: replayRecord, cachedResponse };
    }

    const sequence = (await this._records.countByScheduleKey(scheduleKey)) + 1;
    const record = await this._records.create({
      organizationId: input.organizationId,
      postId: input.post.id,
      scheduleKey,
      attemptKey: input.execution?.activityId || makeId(16),
      sequence,
      status: PostPublishTaskStatus.CLAIMED,
      providerIdentifier: input.providerIdentifier,
      scheduledAt,
      scheduleTimezoneName: input.post.scheduleTimezoneName || null,
      workflowId: input.execution?.workflowId,
      workflowRunId: input.execution?.workflowRunId,
      activityId: input.execution?.activityId,
      activityAttempt: input.execution?.attempt,
      providerInvoked: false,
      startedAt: new Date(),
    });

    return { record };
  }

  async markProviderInvoked(record: {
    id: string;
    organizationId: string;
  }): Promise<void> {
    await this._records.update(record.id, record.organizationId, {
      providerInvoked: true,
    });
  }

  async recordPublishOutcome(
    record: { id: string; organizationId: string },
    outcome: PostResponse,
  ): Promise<void> {
    const pending = outcome.status === 'pending';
    await this._records.update(record.id, record.organizationId, {
      status: pending
        ? PostPublishTaskStatus.PENDING
        : PostPublishTaskStatus.PUBLISHED,
      externalId: outcome.postId || null,
      releaseId: outcome.postId || null,
      releaseURL: outcome.releaseURL || null,
      pendingData: outcome.pendingData ?? null,
      result: outcome,
      completedAt: pending ? null : new Date(),
    });
  }

  async recordPublishFailure(
    record: { id: string; organizationId: string },
    error: unknown,
    outcomeUnknown = false,
  ): Promise<void> {
    const message =
      error instanceof Error
        ? error.message
        : JSON.stringify(error || 'Publish failed');
    await this._records.update(record.id, record.organizationId, {
      status: outcomeUnknown
        ? PostPublishTaskStatus.UNKNOWN
        : PostPublishTaskStatus.FAILED,
      error: String(message).slice(0, 4000),
      completedAt: new Date(),
    });
  }

  recordCompletion(params: {
    organizationId: string;
    postId: string;
    releaseId: string;
    releaseURL: string;
  }) {
    return this._records.markPostCompleted(
      params.organizationId,
      params.postId,
      params.releaseId,
      params.releaseURL,
    );
  }

  markPostFailed(organizationId: string, postId: string, error: unknown) {
    const message =
      error instanceof Error
        ? error.message
        : JSON.stringify(error || 'Publish failed');
    return this._records.markPostFailed(
      organizationId,
      postId,
      String(message).slice(0, 4000),
    );
  }

  listTaskRecords(organizationId: string, query: ListPublishTaskRecordsQuery) {
    return this._records.list(organizationId, query);
  }

  async getPublishTimeline(organizationId: string, postId: string) {
    const post = await this._post.model.post.findFirst({
      where: { id: postId, organizationId, deletedAt: null },
      select: {
        id: true,
        state: true,
        content: true,
        publishDate: true,
        createdAt: true,
        updatedAt: true,
        publishedAt: true,
        releaseId: true,
        releaseURL: true,
        error: true,
        scheduleTimezoneName: true,
        scheduleRevision: true,
        integration: {
          select: {
            id: true,
            name: true,
            providerIdentifier: true,
            picture: true,
          },
        },
      },
    });

    if (!post) {
      throw new NotFoundException('Post not found');
    }

    const attempts = await this._records.findByPost(organizationId, postId);
    const scheduleKey = buildScheduleIdentityKey(post);
    const groups = new Map<string, any[]>();

    for (const attempt of attempts) {
      const list = groups.get(attempt.scheduleKey) || [];
      list.push(attempt);
      groups.set(attempt.scheduleKey, list);
    }

    const identities = [...groups.entries()].map(([key, rows]) => {
      const accepted = rows
        .filter(
          (row) =>
            row.externalId &&
            ACCEPTED_STATUSES.includes(row.status) &&
            !row.suppressed,
        )
        .sort(
          (a, b) =>
            new Date(b.completedAt || b.createdAt).getTime() -
            new Date(a.completedAt || a.createdAt).getTime(),
        );
      const completion =
        accepted.find(
          (row) => row.status === PostPublishTaskStatus.COMPLETED,
        ) ||
        accepted[0] ||
        null;
      const completions = rows.filter(
        (row) =>
          row.status === PostPublishTaskStatus.COMPLETED && !row.suppressed,
      );

      return {
        scheduleKey: key,
        scheduledAt:
          rows[0]?.scheduledAt?.toISOString?.() ||
          post.publishDate.toISOString(),
        scheduleTimezoneName:
          rows[0]?.scheduleTimezoneName || post.scheduleTimezoneName || null,
        status: completion?.status || rows.at(-1)?.status || 'QUEUED',
        attemptCount: rows.length,
        providerInvocationCount: rows.filter((row) => row.providerInvoked)
          .length,
        completion: completion
          ? {
              taskRecordId: completion.id,
              externalId: completion.externalId,
              releaseId: completion.releaseId,
              releaseURL: completion.releaseURL,
              completedAt:
                completion.completedAt?.toISOString?.() ||
                completion.createdAt.toISOString(),
              workflowId: completion.workflowId,
            }
          : null,
        duplicateCompletions: completions.length > 1 ? completions : [],
        attempts: rows.map((row) => this.serializeRecord(row)),
      };
    });

    const timeline = this.buildTimelineEvents(post, identities);
    const savedWall = formatScheduleWallTime(
      post.publishDate,
      post.scheduleTimezoneName,
    );
    const utcWall = formatScheduleWallTime(post.publishDate, 'UTC');

    return {
      post: {
        ...post,
        publishDate: post.publishDate.toISOString(),
        createdAt: post.createdAt.toISOString(),
        updatedAt: post.updatedAt.toISOString(),
        publishedAt: post.publishedAt?.toISOString() || null,
      },
      authority: {
        instant: post.publishDate.toISOString(),
        utc: utcWall,
        savedTimezone: post.scheduleTimezoneName || null,
        savedWall,
        // The current viewer timezone is applied by the frontend; this is the
        // server-side canonical conversion for task pages and harness checks.
        currentWall: formatScheduleWallTime(
          post.publishDate,
          Intl.DateTimeFormat().resolvedOptions().timeZone,
        ),
      },
      scheduleKey,
      identities,
      timeline,
      counts: {
        taskRecords: attempts.length,
        identities: identities.length,
        completions: identities.reduce(
          (count, identity) => count + (identity.completion ? 1 : 0),
          0,
        ),
        providerCalls: attempts.filter((row) => row.providerInvoked).length,
        suppressedRetries: attempts.filter((row) => row.suppressed).length,
      },
    };
  }

  private serializeRecord(record: any) {
    return {
      ...record,
      scheduledAt: record.scheduledAt?.toISOString?.() || record.scheduledAt,
      startedAt: record.startedAt?.toISOString?.() || record.startedAt || null,
      completedAt:
        record.completedAt?.toISOString?.() || record.completedAt || null,
      createdAt: record.createdAt?.toISOString?.() || record.createdAt,
      updatedAt: record.updatedAt?.toISOString?.() || record.updatedAt,
    };
  }

  private buildTimelineEvents(post: any, identities: any[]) {
    const events: any[] = [
      {
        id: 'post-created',
        type: 'schedule-created',
        at: post.createdAt.toISOString(),
        time: post.publishDate.toISOString(),
        message: 'Schedule created',
      },
    ];

    for (const identity of identities) {
      events.push({
        id: `identity-${identity.scheduleKey}`,
        type: 'schedule-identity',
        at: identity.scheduledAt,
        scheduleKey: identity.scheduleKey,
        time: identity.scheduledAt,
        timeZone: identity.scheduleTimezoneName,
        message: `Schedule identity ${identity.scheduleKey.split(':')[1] || 'r1'}`,
      });

      for (const attempt of identity.attempts) {
        const at =
          attempt.completedAt || attempt.startedAt || attempt.createdAt;
        events.push({
          id: attempt.id,
          type: 'task-attempt',
          at,
          scheduleKey: attempt.scheduleKey,
          attemptKey: attempt.attemptKey,
          status: attempt.status,
          workflowId: attempt.workflowId,
          providerIdentifier: attempt.providerIdentifier,
          message: `Temporal task attempt ${attempt.sequence} — ${attempt.status}`,
        });

        if (attempt.suppressed) {
          events.push({
            id: `${attempt.id}-deduped`,
            type: 'retry-deduplicated',
            at: attempt.completedAt || attempt.createdAt,
            scheduleKey: attempt.scheduleKey,
            externalId: attempt.externalId,
            message: `Retry reused publish identity ${attempt.externalId}; provider was not called`,
          });
        }

        if (attempt.externalId && !attempt.suppressed) {
          events.push({
            id: `${attempt.id}-accepted`,
            type: 'platform-accepted',
            at: attempt.completedAt || attempt.createdAt,
            scheduleKey: attempt.scheduleKey,
            externalId: attempt.externalId,
            releaseURL: attempt.releaseURL,
            message: `Platform accepted post ${attempt.externalId}`,
          });
        }

        if (
          TERMINAL_FAILURE_STATUSES.includes(attempt.status) &&
          attempt.error
        ) {
          events.push({
            id: `${attempt.id}-error`,
            type: 'publish-unknown-or-failed',
            at: attempt.completedAt || attempt.createdAt,
            scheduleKey: attempt.scheduleKey,
            error: attempt.error,
            message: attempt.error,
          });
        }

        if (
          attempt.status === PostPublishTaskStatus.COMPLETED &&
          !attempt.suppressed
        ) {
          events.push({
            id: `${attempt.id}-completed`,
            type: 'publish-completed',
            at: attempt.completedAt || attempt.createdAt,
            scheduleKey: attempt.scheduleKey,
            externalId: attempt.externalId,
            releaseURL: attempt.releaseURL,
            // This is the single completion event for the schedule identity.
            authoritativeTime: post.publishDate.toISOString(),
            message: 'Publish completion recorded',
          });
        }
      }
    }

    if (post.publishedAt) {
      events.push({
        id: 'post-published',
        type: 'post-state-published',
        at: post.publishedAt.toISOString(),
        externalId: post.releaseId,
        releaseURL: post.releaseURL,
        message: 'Post state marked PUBLISHED',
      });
    }

    return events.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  }
}
