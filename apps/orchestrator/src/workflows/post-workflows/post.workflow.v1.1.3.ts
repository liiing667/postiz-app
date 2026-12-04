import { proxyActivities, sleep } from '@temporalio/workflow';
import { PostActivity } from '@gitroom/orchestrator/activities/post.activity';
import { postWorkflowV112 } from './post.workflow.v1.1.2';

const pauseGateActivities = proxyActivities<PostActivity>({
  startToCloseTimeout: '10 minute',
  retry: {
    maximumAttempts: 3,
    backoffCoefficient: 1,
    initialInterval: '2 minutes',
  },
});

interface PostWorkflowArgs {
  taskQueue: string;
  postId: string;
  organizationId: string;
  postNow?: boolean;
}

/**
 * New root workflow version for channel token-failure pausing.
 *
 * The durable pause itself is owned by ChannelScheduleService, which marks the
 * root post PAUSED and terminates the old workflow. This gate covers a start
 * that races with the pause transition: it waits until the channel/post are
 * queued again instead of letting v1.1.2 classify PAUSED as an already
 * processed post and mark it ERROR. The established v1.1.2 publishing state
 * machine remains unchanged for older executions.
 */
export async function postWorkflowV113(args: PostWorkflowArgs) {
  if (!args.postNow) {
    let post: any = await pauseGateActivities.getPost(
      args.organizationId,
      args.postId
    );

    while (
      post &&
      (post.state === 'PAUSED' || post.integration?.schedulePaused)
    ) {
      await sleep('30 seconds');
      post = await pauseGateActivities.getPost(
        args.organizationId,
        args.postId
      );
    }
  }

  return postWorkflowV112(args);
}
