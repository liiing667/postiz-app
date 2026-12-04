import { Injectable } from '@nestjs/common';
import { TemporalService } from 'nestjs-temporal-core';
import { TypedSearchAttributes } from '@temporalio/common';
import { IntegrationRepository } from '@gitroom/nestjs-libraries/database/prisma/integrations/integration.repository';
import { PostsRepository } from '@gitroom/nestjs-libraries/database/prisma/posts/posts.repository';
import {
  organizationId as organizationIdSearchAttribute,
  postId as postIdSearchAttribute,
} from '@gitroom/nestjs-libraries/temporal/temporal.search.attribute';

export const POST_WORKFLOW_VERSION = 'postWorkflowV113';

const DEFAULT_PAUSE_REASON =
  'Token refresh failed; the channel queue is paused until reauthorization';

export interface ChannelSchedulePauseResult {
  paused: boolean;
  scheduleVersion?: number;
  postIds: string[];
  error?: string;
}

export interface ChannelScheduleResumeResult {
  resumed: boolean;
  reason?:
    | 'channel_missing'
    | 'authorization_required'
    | 'channel_disabled'
    | 'no_paused_posts'
    | 'error';
  scheduleVersion?: number;
  postIds: string[];
  error?: string;
}

interface ScheduledRootPost {
  id: string;
  settings?: string | null;
  publishDate: Date;
}

/**
 * Owns the channel-level pause/resume boundary for scheduled posts.
 *
 * A token refresh failure parks the root QUEUE posts and stops their durable
 * workflows. Reauthorization clears only the pause flag; scheduleVersion is
 * left untouched, so the same channel schedule generation and the same post
 * rows are resumed instead of creating a replacement queue or channel.
 */
@Injectable()
export class ChannelScheduleService {
  constructor(
    private readonly _integrationRepository: IntegrationRepository,
    private readonly _postsRepository: PostsRepository,
    private readonly _temporalService: TemporalService
  ) {}

  async pauseForTokenFailure(
    organizationId: string,
    integrationId: string,
    reason = DEFAULT_PAUSE_REASON
  ): Promise<ChannelSchedulePauseResult> {
    const postIds: string[] = [];
    const pauseReason = String(reason || DEFAULT_PAUSE_REASON).slice(0, 1000);

    try {
      const pause = await this._integrationRepository.markSchedulePaused(
        organizationId,
        integrationId,
        pauseReason
      );

      if (!pause) {
        return { paused: false, postIds };
      }

      const posts = await this._postsRepository.findRootQueuePostsForChannel(
        organizationId,
        integrationId
      );
      postIds.push(...posts.map((post) => post.id));

      await this._postsRepository.markRootPostsPaused(postIds);

      // Stop the sleeping/running publish workflows. The state change above is
      // the durable source of truth; termination prevents an in-flight workflow
      // from reaching the old token retry path before the stop is observed.
      await Promise.all(
        posts.map((post) => this.terminatePostWorkflows(post.id, pauseReason))
      );

      return {
        paused: true,
        scheduleVersion: pause.version,
        postIds,
      };
    } catch (error: any) {
      console.error(
        `Could not pause channel schedule ${integrationId}:`,
        error?.message || error
      );
      return {
        paused: false,
        postIds,
        error: error?.message || String(error),
      };
    }
  }

  async resumeAfterAuthorization(
    organizationId: string,
    integrationId: string
  ): Promise<ChannelScheduleResumeResult> {
    const postIds: string[] = [];

    try {
      const integration = await this._integrationRepository.getIntegrationById(
        organizationId,
        integrationId
      );

      if (!integration || integration.deletedAt) {
        return { resumed: false, reason: 'channel_missing', postIds };
      }

      // A reconnect can save tokens while the provider still needs page
      // selection or another refresh. Keep the queue parked until the channel
      // is fully usable.
      if (integration.refreshNeeded || integration.inBetweenSteps) {
        return {
          resumed: false,
          reason: 'authorization_required',
          scheduleVersion: integration.scheduleVersion,
          postIds,
        };
      }

      if (integration.disabled) {
        return {
          resumed: false,
          reason: 'channel_disabled',
          scheduleVersion: integration.scheduleVersion,
          postIds,
        };
      }

      const posts = await this._postsRepository.findPausedRootPostsForChannel(
        organizationId,
        integrationId
      );
      postIds.push(...posts.map((post) => post.id));

      if (posts.length === 0 && !integration.schedulePaused) {
        return {
          resumed: false,
          reason: 'no_paused_posts',
          scheduleVersion: integration.scheduleVersion,
          postIds,
        };
      }

      await this._integrationRepository.clearSchedulePaused(
        organizationId,
        integrationId
      );
      await this._postsRepository.markRootPostsQueued(postIds);

      for (const post of posts) {
        const taskQueue = this.taskQueueForPost(
          post,
          integration.providerIdentifier
        );
        await this.startPostWorkflow(post.id, organizationId, taskQueue);
      }

      return {
        resumed: true,
        scheduleVersion: integration.scheduleVersion,
        postIds,
      };
    } catch (error: any) {
      console.error(
        `Could not resume channel schedule ${integrationId}:`,
        error?.message || error
      );
      return {
        resumed: false,
        reason: 'error',
        postIds,
        error: error?.message || String(error),
      };
    }
  }

  private taskQueueForPost(
    post: Pick<ScheduledRootPost, 'settings'>,
    providerIdentifier: string
  ): string {
    try {
      const settings = JSON.parse(post.settings || '{}') as {
        __type?: string;
      };
      if (typeof settings.__type === 'string' && settings.__type.trim()) {
        return settings.__type.split('-')[0].toLowerCase();
      }
    } catch {
      // The stored settings are normally JSON; fall back to the provider queue.
    }

    return providerIdentifier.split('-')[0].toLowerCase();
  }

  private async startPostWorkflow(
    postId: string,
    organizationId: string,
    taskQueue: string
  ): Promise<boolean> {
    const client = this._temporalService.client.getRawClient();
    if (!client) {
      return false;
    }

    await this.terminatePostWorkflows(
      postId,
      'Resuming the channel schedule after reauthorization'
    );

    await client.workflow.start(POST_WORKFLOW_VERSION, {
      workflowId: `post_${postId}`,
      taskQueue: 'main',
      workflowIdConflictPolicy: 'TERMINATE_EXISTING',
      args: [
        {
          taskQueue,
          postId,
          organizationId,
        },
      ],
      typedSearchAttributes: new TypedSearchAttributes([
        {
          key: postIdSearchAttribute,
          value: postId,
        },
        {
          key: organizationIdSearchAttribute,
          value: organizationId,
        },
      ]),
    });

    return true;
  }

  private async terminatePostWorkflows(postId: string, reason: string) {
    const client = this._temporalService.client.getRawClient();
    if (!client) {
      return;
    }

    const workflows = client.workflow.list({
      query: `postId="${postId}" AND ExecutionStatus="Running"`,
    });

    for await (const executionInfo of workflows) {
      try {
        const handle = client.getWorkflowHandle(executionInfo.workflowId);
        const description = await handle.describe();
        if (description.status.name !== 'TERMINATED') {
          await handle.terminate(reason);
        }
      } catch (error: any) {
        console.warn(
          `Could not terminate workflow ${executionInfo.workflowId} for post ${postId}:`,
          error?.message || error
        );
      }
    }
  }
}
