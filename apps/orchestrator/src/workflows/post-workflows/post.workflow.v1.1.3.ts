import { postWorkflowV112 } from './post.workflow.v1.1.2';

export interface PostWorkflowV113Args {
  taskQueue: string;
  postId: string;
  organizationId: string;
  postNow?: boolean;
}

/**
 * Current scheduling workflow.
 *
 * The v1.1.2 state machine remains frozen and owns the publish/poll/retry
 * sequence. v1.1.3 is the new caller-facing version because the publishing
 * activities now record a durable PostPublishTaskRecord keyed by the stable
 * Post revision + authoritative publish instant. A retried activity or new
 * Temporal execution reuses the recorded platform identity instead of calling
 * the provider twice. Callers must start/signal this version; old v1.1.2
 * executions already running continue to use the frozen implementation.
 */
export async function postWorkflowV113(args: PostWorkflowV113Args) {
  return postWorkflowV112(args);
}
