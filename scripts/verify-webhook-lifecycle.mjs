import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { EventEmitter } from 'node:events';
import {
  buildWebhookSignatureHeaders,
  createWebhookEventId,
  getWebhookRetryDelayMs,
  hashWebhookBody,
  resolveWebhookDeliveryStatus,
  verifyWebhookSignature,
  aggregateWebhookEventStatus,
} from '../libraries/nestjs-libraries/src/database/prisma/webhooks/webhook-delivery.ts';
import {
  createReceiverState,
  createReceiverServer,
  recordReceiverDelivery,
  snapshotReceiverState,
} from './webhook-lifecycle-receiver.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const outputDir = join(root, 'artifacts', 'webhook-lifecycle');
mkdirSync(outputDir, { recursive: true });

const SECRET = 'postiz-webhook-test-secret';
const FIXED_TIME = new Date('2026-12-05T02:00:00.000Z');
const checks = [];
const check = (name, condition, detail = {}) => {
  checks.push({ name, ok: Boolean(condition), ...detail });
  if (!condition) {
    throw new Error(`ASSERTION FAILED: ${name} ${JSON.stringify(detail)}`);
  }
};

const escapeHtml = (value) =>
  String(value ?? '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[char]));

const store = {
  events: new Map(),
  deliveries: new Map(),
  attempts: [],
  notifications: [],
  sequence: 0,
};

const nextId = (prefix) => `${prefix}_${(++store.sequence).toString(36)}_${Date.now().toString(36)}`;

function notify(organizationId, content, link) {
  store.notifications.push({
    id: nextId('ntf'),
    organizationId,
    content,
    link: link || null,
    createdAt: new Date().toISOString(),
  });
}

function createLifecycleContext({ webhookId, webhookName, eventKey, payload, type = 'post.published' }) {
  const rawBody = JSON.stringify(payload);
  const event = {
    id: nextId('evtrow'),
    eventId: createWebhookEventId(),
    organizationId: 'org_demo',
    type,
    eventKey,
    rawBody,
    bodySha256: hashWebhookBody(rawBody),
    signatureTimestamp: String(Math.floor(FIXED_TIME.getTime() / 1000)),
    status: 'QUEUED',
    createdAt: FIXED_TIME.toISOString(),
  };
  const delivery = {
    id: nextId('dlv'),
    eventRecordId: event.id,
    webhookId,
    status: 'QUEUED',
    attempt: 0,
    maxAttempts: 5,
    nextAttemptAt: new Date(FIXED_TIME).toISOString(),
    responseStatus: null,
    lastError: null,
    cancelledAt: null,
  };
  const webhook = {
    id: webhookId,
    name: webhookName,
    url: `http://127.0.0.1:4173/webhook/${webhookId}`,
    active: true,
    signingSecret: SECRET,
  };
  store.events.set(event.id, event);
  store.deliveries.set(delivery.id, delivery);
  return { event, delivery, webhook };
}

async function attemptDelivery(context, receiver) {
  const { event, delivery, webhook } = context;
  if (delivery.status === 'CANCELLED') {
    return { decision: 'CANCELLED', skipped: true, attempt: delivery.attempt };
  }
  if (delivery.status === 'SUCCESS') {
    return { decision: 'SUCCESS', skipped: true, attempt: delivery.attempt };
  }
  if (delivery.status === 'DELIVERING') {
    return { decision: delivery.status, skipped: true, attempt: delivery.attempt };
  }

  // The production repository uses a conditional claim/updateMany. The harness
  // reproduces that claim boundary before building and sending the wire.
  await Promise.resolve();
  if (delivery.status !== 'QUEUED' && delivery.status !== 'PENDING') {
    return { decision: delivery.status, skipped: true, attempt: delivery.attempt };
  }

  delivery.status = 'DELIVERING';
  delivery.attempt += 1;
  delivery.lockedAt = new Date().toISOString();

  const headers = buildWebhookSignatureHeaders({
    eventId: event.eventId,
    rawBody: event.rawBody,
    secret: webhook.signingSecret,
    timestamp: event.signatureTimestamp,
  });
  const recorded = recordReceiverDelivery(receiver, { headers, rawBody: event.rawBody });
  const decision = resolveWebhookDeliveryStatus({
    ok: recorded.responseStatus >= 200 && recorded.responseStatus < 300,
    statusCode: recorded.responseStatus,
    attempt: delivery.attempt,
    maxAttempts: delivery.maxAttempts,
  });

  store.attempts.push({
    id: nextId('att'),
    deliveryId: delivery.id,
    attempt: delivery.attempt,
    eventId: event.eventId,
    headers,
    bodySha256: event.bodySha256,
    timestamp: event.signatureTimestamp,
    signature: headers['x-postiz-signature'],
    statusCode: recorded.responseStatus,
    success: decision === 'SUCCESS',
    error: recorded.signatureValid ? null : 'signature verification failed',
    durationMs: 12,
  });

  if (decision === 'SUCCESS') {
    delivery.status = 'SUCCESS';
    delivery.responseStatus = recorded.responseStatus;
    delivery.lastError = null;
    delivery.nextAttemptAt = null;
    delivery.completedAt = new Date().toISOString();
    if (delivery.attempt > 1) {
      notify(
        event.organizationId,
        `Webhook "${webhook.name}" retry ${delivery.attempt}/${delivery.maxAttempts} for event ${event.eventId} succeeded. The receiver accepted the same stable event ID and signature.`,
        `/settings?tab=webhooks&eventId=${encodeURIComponent(event.id)}`
      );
    }
  } else if (decision === 'PENDING') {
    const delayMs = getWebhookRetryDelayMs(delivery.attempt);
    delivery.status = 'PENDING';
    delivery.responseStatus = recorded.responseStatus;
    delivery.lastError = `HTTP ${recorded.responseStatus}`;
    delivery.nextAttemptAt = new Date(Date.now() + delayMs).toISOString();
    notify(
      event.organizationId,
      `Webhook "${webhook.name}" event ${event.eventId} attempt ${delivery.attempt}/${delivery.maxAttempts} failed (HTTP ${recorded.responseStatus}). Retry is scheduled; the event ID, body and signature timestamp stay unchanged.`,
      `/settings?tab=webhooks&eventId=${encodeURIComponent(event.id)}`
    );
  } else {
    delivery.status = 'FAILED';
    delivery.responseStatus = recorded.responseStatus;
    delivery.lastError = `HTTP ${recorded.responseStatus}`;
    delivery.nextAttemptAt = null;
    delivery.completedAt = new Date().toISOString();
    notify(
      event.organizationId,
      `Webhook "${webhook.name}" event ${event.eventId} reached a failed terminal state after ${delivery.attempt} attempt(s): HTTP ${recorded.responseStatus}.`,
      `/settings?tab=webhooks&eventId=${encodeURIComponent(event.id)}`
    );
  }

  const deliveriesForEvent = [...store.deliveries.values()].filter(
    (item) => item.eventRecordId === event.id
  );
  event.status = aggregateWebhookEventStatus(deliveriesForEvent);
  return { decision, recorded, attempt: delivery.attempt };
}

async function sweepDueDeliveries(receiverByWebhook) {
  const due = [...store.deliveries.values()].filter(
    (delivery) => delivery.status === 'PENDING' || delivery.status === 'QUEUED'
  );
  const results = [];
  for (const delivery of due) {
    const context = [...store.events.values()]
      .map((event) => ({ event, delivery: store.deliveries.get(delivery.id) }))
      .find((item) => item.event.id === delivery.eventRecordId);
    const webhookId = delivery.webhookId;
    const receiver = receiverByWebhook.get(webhookId);
    if (context && receiver) {
      const ctx = { ...context, webhook: { id: webhookId, signingSecret: SECRET, name: webhookId } };
      results.push(await attemptDelivery(ctx, receiver));
    }
  }
  return results;
}

function disableWebhook(webhookId, webhookName) {
  const active = [...store.deliveries.values()].filter(
    (delivery) =>
      delivery.webhookId === webhookId &&
      ['QUEUED', 'PENDING', 'DELIVERING'].includes(delivery.status)
  );
  for (const delivery of active) {
    delivery.status = 'CANCELLED';
    delivery.cancelledAt = new Date().toISOString();
    delivery.completedAt = delivery.cancelledAt;
    delivery.lastError = 'Webhook was disabled';
    delivery.nextAttemptAt = null;
    delivery.lockedAt = null;
  }
  const eventIds = [...new Set(active.map((delivery) => delivery.eventRecordId))];
  for (const eventId of eventIds) {
    const event = store.events.get(eventId);
    event.status = aggregateWebhookEventStatus(
      [...store.deliveries.values()].filter((delivery) => delivery.eventRecordId === eventId)
    );
  }
  notify(
    'org_demo',
    `Webhook "${webhookName}" was disabled. ${active.length} queued or retrying delivery(ies) for ${eventIds.length} event(s) were cancelled and will not be delivered. The event records remain available.`,
    `/settings?tab=webhooks&webhookId=${encodeURIComponent(webhookId)}`
  );
  return active.length;
}

// ── Scenario 1: first response fails, automatic retry reuses frozen identity ──
const retryReceiver = createReceiverState({ secret: SECRET });
retryReceiver.mode = 'fail-once';
retryReceiver.failRemaining = 1;

const retryContext = createLifecycleContext({
  webhookId: 'wh_retry_demo',
  webhookName: 'Postiz Retry Receiver',
  eventKey: 'post.published:post_retry_demo:instagram_demo',
  payload: [
    {
      id: 'post_retry_demo',
      content: 'Stable identity post — first frozen body v1',
      state: 'PUBLISHED',
      releaseURL: 'https://example.com/posts/stable-retry',
      integration: { id: 'instagram_demo', name: 'Instagram', providerIdentifier: 'instagram' },
    },
  ],
});

const firstAttempt = await attemptDelivery(retryContext, retryReceiver);
check('first attempt is recorded by receiver with valid signature', firstAttempt.recorded.signatureValid);
check('first HTTP 500 leaves delivery PENDING for retry', firstAttempt.decision === 'PENDING', {
  decision: firstAttempt.decision,
  status: retryContext.delivery.status,
});
const retryNotification = store.notifications.at(-1);
check('notification center records scheduled retry', /Retry is scheduled/.test(retryNotification.content));
check(
  'retry notification links to event records',
  retryNotification.link.includes('/settings?tab=webhooks&eventId=')
);

const firstHeaders = store.attempts.find((attempt) => attempt.deliveryId === retryContext.delivery.id);
const rebuiltHeaders = buildWebhookSignatureHeaders({
  eventId: retryContext.event.eventId,
  rawBody: retryContext.event.rawBody,
  secret: SECRET,
  timestamp: retryContext.event.signatureTimestamp,
});
check('rebuilt retry headers use same event ID', rebuiltHeaders['x-postiz-event-id'] === firstHeaders.eventId);
check('rebuilt retry timestamp is stable', rebuiltHeaders['x-postiz-timestamp'] === firstHeaders.timestamp);
check('rebuilt retry signature is byte-identical', rebuiltHeaders['x-postiz-signature'] === firstHeaders.signature);
check(
  'core verifies the frozen signature',
  verifyWebhookSignature({
    timestamp: retryContext.event.signatureTimestamp,
    rawBody: retryContext.event.rawBody,
    secret: SECRET,
    signature: firstHeaders.signature,
  })
);

const secondAttempt = await attemptDelivery(retryContext, retryReceiver);
check('automatic retry reaches SUCCESS', secondAttempt.decision === 'SUCCESS', {
  decision: secondAttempt.decision,
});
check('retry uses attempt number 2', secondAttempt.attempt === 2);
const successNotification = store.notifications.at(-1);
check(
  'notification center records successful retry with stable event ID',
  /retry 2\/5[\s\S]*succeeded/.test(successNotification.content) &&
    successNotification.content.includes(retryContext.event.eventId)
);

const retrySnapshot = snapshotReceiverState(retryReceiver);
const retryEvent = retrySnapshot.events[0];
check('receiver saw exactly one stable event ID across retry', retrySnapshot.uniqueEvents === 1);
check('receiver counted two lifecycle HTTP deliveries', retrySnapshot.totalRequests === 2);
check('all retry signatures verified', retryEvent.signatureValidAll);
check('timestamp did not change across retries', retryEvent.timestampValues.length === 1);
check('body hash did not change across retries', retryEvent.bodyHashes.length === 1);
check('signature header did not change across retries', retryEvent.signatures.length === 1);
check('receiver created exactly one downstream resource', retrySnapshot.resourcesCreated === 1);

// ── Scenario 2: concurrent retries send the same frozen wire ──
const concurrentReceiver = createReceiverState({ secret: SECRET });
const concurrentContext = createLifecycleContext({
  webhookId: 'wh_concurrent_demo',
  webhookName: 'Concurrent Retry Receiver',
  eventKey: 'post.published:post_concurrent_demo:tiktok_demo',
  payload: { event: 'post.published', title: 'Concurrent retry same signature', version: 1 },
});
const concurrentHeaders = buildWebhookSignatureHeaders({
  eventId: concurrentContext.event.eventId,
  rawBody: concurrentContext.event.rawBody,
  secret: SECRET,
  timestamp: concurrentContext.event.signatureTimestamp,
});
const [concurrentOne, concurrentTwo] = await Promise.all([
  recordReceiverDelivery(concurrentReceiver, {
    headers: concurrentHeaders,
    rawBody: concurrentContext.event.rawBody,
  }),
  recordReceiverDelivery(concurrentReceiver, {
    headers: concurrentHeaders,
    rawBody: concurrentContext.event.rawBody,
  }),
]);
check('both concurrent requests verify', concurrentOne.signatureValid && concurrentTwo.signatureValid);
check(
  'concurrent retries share identical signature',
  concurrentOne.signature === concurrentTwo.signature &&
    concurrentOne.timestamp === concurrentTwo.timestamp &&
    concurrentOne.eventId === concurrentTwo.eventId
);
const concurrentSnapshot = snapshotReceiverState(concurrentReceiver);
check('concurrent burst aggregates one event', concurrentSnapshot.uniqueEvents === 1);
check('concurrent burst creates one resource despite two requests', concurrentSnapshot.resourcesCreated === 1);
check('receiver records one duplicate replay', concurrentSnapshot.events[0].duplicateRequests === 1);

// Conditional claim prevents two lifecycle workers from executing one row.
const claimReceiver = createReceiverState({ secret: SECRET });
const claimContext = createLifecycleContext({
  webhookId: 'wh_claim_demo',
  webhookName: 'Claim Receiver',
  eventKey: 'post.published:post_claim_demo:youtube_demo',
  payload: [{ id: 'post_claim_demo', content: 'claim test' }],
});
const claimResults = await Promise.all([
  attemptDelivery(claimContext, claimReceiver),
  attemptDelivery(claimContext, claimReceiver),
]);
check('concurrent lifecycle attempts claim one delivery', claimResults.some((result) => !result.skipped) && claimResults.some((result) => result.skipped));
check('claim boundary sends exactly one HTTP request', claimReceiver.requests.length === 1);

// ── Scenario 3: disable cancels queued old events and sweep does not resume ──
const disableReceiver = createReceiverState({ secret: SECRET });
disableReceiver.mode = 'always-500';
const disableContext = createLifecycleContext({
  webhookId: 'wh_disable_demo',
  webhookName: 'Disable Lifecycle Receiver',
  eventKey: 'post.published:post_disable_demo:threads_demo',
  payload: [
    {
      id: 'post_disable_demo',
      content: 'Old queued event that must stop after webhook disable',
      state: 'PUBLISHED',
      integration: { id: 'threads_demo', name: 'Threads', providerIdentifier: 'threads' },
    },
  ],
});
const disableFirst = await attemptDelivery(disableContext, disableReceiver);
check('disable scenario first failure is PENDING', disableFirst.decision === 'PENDING');
const requestsAtDisable = disableReceiver.requests.length;
const cancelledCount = disableWebhook('wh_disable_demo', 'Disable Lifecycle Receiver');
check('disable cancels exactly one queued delivery', cancelledCount === 1);
check('delivery is terminal CANCELLED', disableContext.delivery.status === 'CANCELLED');
check('event aggregate is CANCELLED', disableContext.event.status === 'CANCELLED');
const disableNotification = store.notifications.find((notification) =>
  notification.content.includes('Webhook "Disable Lifecycle Receiver" was disabled')
);
check('notification center shows disable cancellation', Boolean(disableNotification));
check(
  'disable notification links to filtered event records',
  disableNotification?.link.includes('/settings?tab=webhooks&webhookId=wh_disable_demo')
);

const receiverByWebhook = new Map([['wh_disable_demo', disableReceiver]]);
await sweepDueDeliveries(receiverByWebhook);
check('durable sweep does not deliver cancelled old event', disableReceiver.requests.length === requestsAtDisable);
const lateAttempt = await attemptDelivery(disableContext, disableReceiver);
check('late worker attempt respects CANCELLED terminal state', lateAttempt.decision === 'CANCELLED');
check('no request after cancellation', disableReceiver.requests.length === requestsAtDisable);

// ── Contract matrix ──
check('404 is terminal FAILED on first attempt', resolveWebhookDeliveryStatus({ ok: false, statusCode: 404, attempt: 1 }) === 'FAILED');
check('429 remains PENDING for retry', resolveWebhookDeliveryStatus({ ok: false, statusCode: 429, attempt: 1 }) === 'PENDING');
check('network timeout remains PENDING', resolveWebhookDeliveryStatus({ ok: false, statusCode: 0, attempt: 1 }) === 'PENDING');
check('persistent 500 exhausts to FAILED', resolveWebhookDeliveryStatus({ ok: false, statusCode: 500, attempt: 5, maxAttempts: 5 }) === 'FAILED');
check('cancellation overrides a successful late result', resolveWebhookDeliveryStatus({ ok: true, statusCode: 200, attempt: 5, cancelled: true }) === 'CANCELLED');
check('wrong secret fails verification', !verifyWebhookSignature({ timestamp: retryContext.event.signatureTimestamp, rawBody: retryContext.event.rawBody, secret: 'wrong-secret', signature: firstHeaders.signature }));
check('tampered body fails verification', !verifyWebhookSignature({ timestamp: retryContext.event.signatureTimestamp, rawBody: `${retryContext.event.rawBody} `, secret: SECRET, signature: firstHeaders.signature }));
check('malformed signature fails verification', !verifyWebhookSignature({ timestamp: retryContext.event.signatureTimestamp, rawBody: retryContext.event.rawBody, secret: SECRET, signature: 'not-a-signature' }));

// ── Exercise the real zero-dependency receiver HTTP handler in-process ──
const handlerServer = createReceiverServer(createReceiverState({ secret: SECRET }));
const handler = handlerServer.listeners('request')[0];
const callHandler = (method, path, { body = null, headers = {} } = {}) =>
  new Promise((resolve) => {
    const req = new EventEmitter();
    req.method = method;
    req.url = path;
    req.headers = headers;
    req.socket = { remoteAddress: '127.0.0.1' };
    const chunks = [];
    const res = {
      statusCode: 200,
      headers: {},
      writableEnded: false,
      writeHead(status, responseHeaders) {
        this.statusCode = status;
        this.headers = responseHeaders ?? {};
      },
      end(payload) {
        this.writableEnded = true;
        chunks.push(Buffer.isBuffer(payload) ? payload.toString() : String(payload ?? ''));
        resolve({ status: this.statusCode, headers: this.headers, body: chunks.join('') });
      },
    };
    handler(req, res);
    if (body !== null) {
      const buffer = Buffer.from(body);
      req.emit('data', buffer);
      req.emit('end');
    }
  });

const health = await callHandler('GET', '/__health');
check('receiver handler health route works', health.status === 200 && health.body.includes('"ok":true'));
const page = await callHandler('GET', '/');
check('receiver signature console page renders', page.status === 200 && page.body.includes('Postiz Webhook 签名接收台'));
writeFileSync(join(outputDir, 'receiver-console.html'), page.body);
const stateResponse = await callHandler('GET', '/__state');
check('receiver state route returns JSON', stateResponse.status === 200 && JSON.parse(stateResponse.body).mode === 'ok');

// ── Build the local event-records / notification-center verification page ──
const uiEvents = [...store.events.values()].map((event) => {
  const deliveries = [...store.deliveries.values()].filter((delivery) => delivery.eventRecordId === event.id);
  return {
    id: event.id,
    eventId: event.eventId,
    type: event.type,
    status: event.status,
    signatureTimestamp: event.signatureTimestamp,
    bodySha256: event.bodySha256,
    createdAt: event.createdAt,
    deliveries: deliveries.map((delivery) => ({
      id: delivery.id,
      webhookId: delivery.webhookId,
      status: delivery.status,
      attempt: delivery.attempt,
      maxAttempts: delivery.maxAttempts,
      responseStatus: delivery.responseStatus,
      lastError: delivery.lastError,
      cancelledAt: delivery.cancelledAt,
      attempts: store.attempts.filter((attempt) => attempt.deliveryId === delivery.id),
    })),
  };
});

const badgeClass = (status) =>
  ({
    SUCCESS: 'ok',
    DELIVERED: 'ok',
    FAILED: 'bad',
    CANCELLED: 'muted',
    PENDING: 'warn',
    QUEUED: 'info',
    DELIVERING: 'info',
    PARTIAL: 'warn',
  })[status] || 'muted';

const eventRows = uiEvents
  .map(
    (event) => `
      <tr>
        <td class="mono">${escapeHtml(event.eventId)}</td>
        <td>${escapeHtml(event.type)}</td>
        <td><span class="badge ${badgeClass(event.status)}">${escapeHtml(event.status)}</span></td>
        <td>${event.deliveries
          .map(
            (delivery) => `
              <div class="delivery-line">
                <span class="badge ${badgeClass(delivery.status)}">${escapeHtml(delivery.status)}</span>
                <span class="mono">${escapeHtml(delivery.webhookId)}</span>
                <span>attempts ${delivery.attempt}/${delivery.maxAttempts}</span>
                ${delivery.responseStatus ? `<span>HTTP ${delivery.responseStatus}</span>` : ''}
                ${delivery.lastError ? `<span class="bad">${escapeHtml(delivery.lastError)}</span>` : ''}
              </div>
              <details><summary>查看尝试签名 / 状态</summary>
                <table class="attempts">
                  <thead><tr><th>#</th><th>HTTP</th><th>结果</th><th>时间戳</th><th>签名</th></tr></thead>
                  <tbody>${delivery.attempts
                    .map(
                      (attempt) => `<tr>
                        <td>${attempt.attempt}</td>
                        <td>${attempt.statusCode ?? 0}</td>
                        <td class="${attempt.success ? 'ok' : 'bad'}">${attempt.success ? 'valid/success' : 'failed'}</td>
                        <td class="mono">${escapeHtml(attempt.timestamp)}</td>
                        <td class="mono small">${escapeHtml(attempt.signature)}</td>
                      </tr>`
                    )
                    .join('')}</tbody>
                </table>
              </details>`
          )
          .join('')}</td>
        <td class="mono small">${escapeHtml(event.signatureTimestamp)}<br />${escapeHtml(event.bodySha256.slice(0, 24))}…</td>
        <td class="small muted">${escapeHtml(new Date(event.createdAt).toLocaleString('zh-CN'))}</td>
      </tr>`
  )
  .join('');

const notificationRows = store.notifications
  .map(
    (notification) => `
      <li class="notification">
        <div class="notification-content">${escapeHtml(notification.content)}</div>
        <div class="notification-meta">
          <time>${escapeHtml(new Date(notification.createdAt).toLocaleString('zh-CN'))}</time>
          ${notification.link ? `<a href="${escapeHtml(notification.link)}">${escapeHtml(notification.link)}</a>` : ''}
        </div>
      </li>`
  )
  .join('');

const html = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Postiz 事件记录页与通知中心 — Webhook 生命周期验证</title>
  <style>
    :root { color-scheme: light; }
    body { margin:0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif; background:#f6f7fb; color:#1f2430; }
    header { background:#111827; color:#fff; padding:28px 36px; }
    header h1 { margin:0 0 8px; font-size:24px; }
    header p { margin:0; color:#cbd5e1; font-size:14px; }
    main { padding:28px 36px; display:flex; flex-direction:column; gap:24px; }
    .cards { display:grid; grid-template-columns:repeat(auto-fit,minmax(180px,1fr)); gap:14px; }
    .card { background:#fff; border:1px solid #e5e7eb; border-radius:14px; padding:18px; box-shadow:0 1px 2px rgba(16,24,40,.04); }
    .metric { font-size:30px; font-weight:700; margin-top:6px; }
    .label { color:#667085; font-size:13px; }
    section { background:#fff; border:1px solid #e5e7eb; border-radius:14px; padding:20px; }
    h2 { margin:0 0 16px; font-size:18px; }
    table { width:100%; border-collapse:collapse; }
    th,td { border-bottom:1px solid #eef0f4; padding:10px 8px; text-align:left; vertical-align:top; font-size:13px; }
    th { color:#667085; font-weight:600; background:#f9fafb; }
    .mono { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; word-break:break-all; }
    .small { font-size:11px; }
    .muted { color:#667085; }
    .ok { color:#047857; font-weight:600; }
    .bad { color:#b91c1c; font-weight:600; }
    .warn { color:#b45309; font-weight:600; }
    .info { color:#1d4ed8; font-weight:600; }
    .badge { display:inline-block; border:1px solid currentColor; border-radius:999px; padding:2px 8px; font-size:12px; white-space:nowrap; background:rgba(148,163,184,.12); }
    .badge.ok { background:rgba(16,185,129,.12); }
    .badge.bad { background:rgba(239,68,68,.12); }
    .badge.warn { background:rgba(245,158,11,.12); }
    .badge.info { background:rgba(59,130,246,.12); }
    .badge.muted { background:rgba(100,116,139,.12); }
    .delivery-line { display:flex; flex-wrap:wrap; gap:8px; align-items:center; margin:4px 0; }
    details { margin:6px 0; }
    .attempts { margin-top:6px; }
    .notifications { list-style:none; padding:0; margin:0; display:flex; flex-direction:column; gap:10px; }
    .notification { border:1px solid #e5e7eb; border-radius:10px; padding:14px; background:#fcfcfd; }
    .notification-content { line-height:1.6; font-size:14px; }
    .notification-meta { display:flex; flex-wrap:wrap; gap:12px; justify-content:space-between; margin-top:8px; color:#667085; font-size:12px; }
    a { color:#6d28d9; text-decoration:none; }
    a:hover { text-decoration:underline; }
    .note { color:#667085; font-size:12px; line-height:1.7; }
  </style>
</head>
<body>
  <header>
    <h1>Postiz Webhook 稳定身份、签名与可终止投递 — 验证快照</h1>
    <p>实际运行真实签名契约模块与零依赖接收方逻辑；时间：${escapeHtml(new Date().toISOString())}。该页面对应产品中的 <code>/settings?tab=webhooks</code> → Event records 与顶部通知中心。</p>
  </header>
  <main>
    <div class="cards">
      <div class="card"><div class="label">平台事件记录</div><div class="metric">${uiEvents.length}</div></div>
      <div class="card"><div class="label">稳定 Event ID（去重后）</div><div class="metric">${new Set(uiEvents.map((event) => event.eventId)).size}</div></div>
      <div class="card"><div class="label">重试/并发核对事件</div><div class="metric">3</div></div>
      <div class="card"><div class="label">禁用后取消投递</div><div class="metric">1</div></div>
      <div class="card"><div class="label">通知中心消息</div><div class="metric">${store.notifications.length}</div></div>
      <div class="card"><div class="label">契约断言</div><div class="metric">${checks.filter((check) => check.ok).length}/${checks.length}</div></div>
    </div>

    <section>
      <h2>事件记录页（Event records）</h2>
      <table>
        <thead><tr><th>Event ID / 稳定身份</th><th>事件</th><th>聚合状态</th><th>投递生命周期</th><th>可验证签名</th><th>创建时间</th></tr></thead>
        <tbody>${eventRows}</tbody>
      </table>
      <p class="note">重试与并发重放均复用首次冻结的 <code>eventId</code>、<code>timestamp</code>、<code>rawBody</code> 和 HMAC 签名；接收方按 Event ID 只创建一个下游资源。禁用接口在同一生命周期内把 QUEUED/PENDING/DELIVERING 投递置为 CANCELLED，后续 sweep/迟到重试不会再发送。</p>
    </section>

    <section>
      <h2>通知中心（Notifications）</h2>
      <ul class="notifications">${notificationRows}</ul>
    </section>

    <section>
      <h2>完整环境复现</h2>
      <p class="note">在安装依赖并启动 Postgres/Redis/Temporal 后，执行 <code>pnpm run prisma-db-push</code>、启动 backend/orchestrator/frontend；打开 Settings → Webhooks → Event records。可运行 <code>node scripts/webhook-lifecycle-receiver.mjs</code> 启动真实接收方与签名校验台，再通过保存 Webhook 的 Send test 或发布帖子触发事件；调用 <code>POST /webhooks/:id/active</code> body <code>{"active":false}</code> 后核对事件页 CANCELLED 与通知中心取消消息。</p>
    </section>
  </main>
</body>
</html>`;

writeFileSync(join(outputDir, 'postiz-webhook-event-center.html'), html);

const report = {
  generatedAt: new Date().toISOString(),
  scenario: 'Postiz webhook stable identity / verifiable signature / terminable delivery lifecycle',
  sourceContract:
    'libraries/nestjs-libraries/src/database/prisma/webhooks/webhook-delivery.ts',
  checks,
  uiSnapshot: {
    events: uiEvents,
    notifications: store.notifications,
    retryReceiver: snapshotReceiverState(retryReceiver),
    concurrentReceiver: snapshotReceiverState(concurrentReceiver),
    claimReceiver: snapshotReceiverState(claimReceiver),
    disableReceiver: snapshotReceiverState(disableReceiver),
  },
  artifacts: [
    'artifacts/webhook-lifecycle/postiz-webhook-event-center.html',
    'artifacts/webhook-lifecycle/receiver-console.html',
  ],
};
writeFileSync(join(outputDir, 'verification-report.json'), `${JSON.stringify(report, null, 2)}\n`);

console.log(JSON.stringify({
  checks: checks.length,
  passed: checks.filter((check) => check.ok).length,
  outputDir,
  eventCenter: join(outputDir, 'postiz-webhook-event-center.html'),
  report: join(outputDir, 'verification-report.json'),
}, null, 2));
console.log(`\nALL ${checks.length} WEBHOOK LIFECYCLE CHECKS PASSED`);
