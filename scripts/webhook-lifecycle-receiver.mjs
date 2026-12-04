import http from 'node:http';
import { randomUUID } from 'node:crypto';
import {
  hashWebhookBody,
  verifyWebhookSignature,
} from '../libraries/nestjs-libraries/src/database/prisma/webhooks/webhook-delivery.ts';

export function createReceiverState({ secret = 'postiz-webhook-test-secret' } = {}) {
  return {
    secret,
    mode: 'ok',
    failRemaining: 0,
    slowRemaining: 0,
    requests: [],
    resources: new Map(),
    events: new Map(),
  };
}

function header(headers, name) {
  const target = name.toLowerCase();
  const entry = Object.entries(headers || {}).find(
    ([key]) => key.toLowerCase() === target
  );
  return entry ? String(entry[1]) : '';
}

export function recordReceiverDelivery(state, { headers = {}, rawBody = '', receivedAt = new Date() } = {}) {
  const eventId = header(headers, 'x-postiz-event-id');
  const timestamp = header(headers, 'x-postiz-timestamp');
  const signature = header(headers, 'x-postiz-signature');
  const signatureValid = verifyWebhookSignature({
    eventId,
    timestamp,
    rawBody,
    secret: state.secret,
    signature,
  });
  const bodySha256 = hashWebhookBody(rawBody);

  let parsedBody = null;
  try {
    parsedBody = JSON.parse(rawBody);
  } catch {
    parsedBody = null;
  }

  let responseStatus = 200;
  let plannedDelayMs = 0;
  if (!signatureValid) {
    responseStatus = 401;
  } else if (state.mode === 'always-500') {
    responseStatus = 500;
  } else if (state.mode === 'always-404') {
    responseStatus = 404;
  } else if (state.mode === 'fail-once' && state.failRemaining > 0) {
    state.failRemaining -= 1;
    responseStatus = 500;
  } else if (state.mode === 'slow-once' && state.slowRemaining > 0) {
    state.slowRemaining -= 1;
    plannedDelayMs = 12_000;
    responseStatus = 200;
  }

  const seq = state.requests.length + 1;
  const request = {
    seq,
    receivedAt: receivedAt.toISOString(),
    eventId,
    timestamp,
    signature,
    signatureValid,
    bodySha256,
    rawBody,
    headers: { ...headers },
    responseStatus,
    plannedDelayMs,
  };
  state.requests.push(request);

  let aggregate = state.events.get(eventId);
  if (!aggregate) {
    aggregate = {
      eventId,
      attempts: 0,
      signatureValidAll: true,
      timestampValues: new Set(),
      bodyHashes: new Set(),
      rawBodies: new Set(),
      signatures: new Set(),
      duplicateRequests: 0,
      resourceId: null,
      resourceCreated: false,
    };
    state.events.set(eventId, aggregate);
  }

  aggregate.attempts += 1;
  aggregate.signatureValidAll = aggregate.signatureValidAll && signatureValid;
  aggregate.timestampValues.add(timestamp);
  aggregate.bodyHashes.add(bodySha256);
  aggregate.rawBodies.add(rawBody);
  aggregate.signatures.add(signature);

  if (signatureValid && parsedBody && !state.resources.has(eventId)) {
    const resourceId = `res_${randomUUID()}`;
    state.resources.set(eventId, {
      resourceId,
      eventId,
      createdAt: receivedAt.toISOString(),
      title: parsedBody?.[0]?.content || parsedBody?.message || parsedBody?.type || 'webhook-resource',
    });
    aggregate.resourceId = resourceId;
    aggregate.resourceCreated = true;
  } else if (state.resources.has(eventId)) {
    aggregate.duplicateRequests += 1;
  }

  return {
    ...request,
    resource: state.resources.get(eventId) || null,
    duplicate: aggregate.duplicateRequests > 0,
    aggregate,
  };
}

export function snapshotReceiverState(state) {
  return {
    mode: state.mode,
    totalRequests: state.requests.length,
    uniqueEvents: state.events.size,
    resourcesCreated: state.resources.size,
    requests: state.requests.map(({ rawBody, headers, ...request }) => request),
    events: [...state.events.values()].map((event) => ({
      ...event,
      timestampValues: [...event.timestampValues],
      bodyHashes: [...event.bodyHashes],
      rawBodies: [...event.rawBodies],
      signatures: [...event.signatures],
    })),
    resources: [...state.resources.values()],
  };
}

const receiverPage = () => `<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8" /><title>Postiz Webhook 签名接收台</title>
<style>body{font-family:system-ui,sans-serif;margin:32px;color:#171717;background:#f8fafc}code,pre{font-family:ui-monospace,monospace}.card{background:#fff;border:1px solid #e2e8f0;border-radius:12px;padding:20px;margin:16px 0}table{border-collapse:collapse;width:100%}td,th{border-bottom:1px solid #e2e8f0;padding:8px;text-align:left;font-size:13px}.ok{color:#047857}.bad{color:#b91c1c}.warn{color:#b45309}</style>
</head><body>
<h1>Postiz Webhook 签名接收台</h1>
<p>接收方按 <code>x-postiz-event-id</code> 去重，并使用 <code>x-postiz-signature</code> 验证 HMAC-SHA256。</p>
<div class="card"><h2>接收聚合</h2><div id="summary">loading…</div></div>
<div class="card"><h2>事件</h2><div id="events"></div></div>
<div class="card"><h2>原始请求</h2><div id="requests"></div></div>
<script>
async function refresh(){const s=await(await fetch('/__state')).json();document.getElementById('summary').textContent=JSON.stringify({requests:s.totalRequests,events:s.uniqueEvents,resources:s.resourcesCreated},null,2);document.getElementById('events').innerHTML='<table><tr><th>Event ID</th><th>次数</th><th>验签</th><th>时间戳</th><th>正文哈希</th><th>资源</th></tr>'+s.events.map(e=>'<tr><td><code>'+e.eventId+'</code></td><td>'+e.attempts+'</td><td class="'+(e.signatureValidAll?'ok':'bad')+'">'+(e.signatureValidAll?'全部通过':'失败')+'</td><td>'+e.timestampValues.join(', ')+'</td><td><code>'+e.bodyHashes.map(h=>h.slice(0,16)).join(', ')+'</code></td><td>'+(e.resourceId?'<code>'+e.resourceId+'</code>':'—')+'</td></tr>').join('')+'</table>';document.getElementById('requests').innerHTML='<table><tr><th>#</th><th>Event</th><th>状态</th><th>验签</th><th>签名</th></tr>'+s.requests.map(r=>'<tr><td>'+r.seq+'</td><td><code>'+r.eventId+'</code></td><td>'+r.responseStatus+'</td><td class="'+(r.signatureValid?'ok':'bad')+'">'+(r.signatureValid?'valid':'invalid')+'</td><td><code>'+r.signature.slice(0,32)+'…</code></td></tr>').join('')+'</table>';}
refresh();setInterval(refresh,1000);
</script></body></html>`;

export function createReceiverServer(state = createReceiverState()) {
  return http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    const sendJson = (status, value) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(value));
    };

    if (req.method === 'GET' && url.pathname === '/__health') {
      return sendJson(200, { ok: true });
    }
    if (req.method === 'GET' && url.pathname === '/__state') {
      return sendJson(200, snapshotReceiverState(state));
    }
    if (req.method === 'GET' && url.pathname === '/') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      return res.end(receiverPage());
    }
    if (req.method === 'POST' && url.pathname === '/__control') {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const control = JSON.parse(Buffer.concat(chunks).toString() || '{}');
      Object.assign(state, control);
      return sendJson(200, { ok: true, mode: state.mode });
    }
    if (req.method === 'POST' && url.pathname === '/webhook') {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const rawBody = Buffer.concat(chunks).toString('utf8');
      const recorded = recordReceiverDelivery(state, { headers: req.headers, rawBody });
      if (recorded.plannedDelayMs) {
        await new Promise((resolve) => setTimeout(resolve, Math.min(recorded.plannedDelayMs, 250)));
      }
      return sendJson(recorded.responseStatus, {
        received: true,
        eventId: recorded.eventId,
        signatureValid: recorded.signatureValid,
        resourceId: recorded.resource?.resourceId || null,
        duplicate: recorded.duplicate,
      });
    }

    res.writeHead(404, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'not found' }));
  });
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const port = Number(process.env.WEBHOOK_RECEIVER_PORT || 4173);
  const server = createReceiverServer();
  server.listen(port, '127.0.0.1', () => {
    console.log(`Postiz webhook receiver console: http://127.0.0.1:${port}/`);
    console.log(`Webhook endpoint: http://127.0.0.1:${port}/webhook`);
  });
}
