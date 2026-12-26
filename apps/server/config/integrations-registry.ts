// Static catalog of first-party integrations (Supabase-style Integrations tab).
// Deliberately short: a provider earns a place by being wanted in most projects.
// The others are recipes in website/content/docs/platform/edge-function-recipes.mdx.
// Each integration is powered by existing platform primitives: API keys stored
// as edge-function secrets (`env.NAME` in the sandbox) plus prebuilt
// edge-function templates (readers, senders, webhook receivers). Connecting an
// integration = saving its secrets, plus installing the functions the operator
// picked (all of them by default).
//
// Two template shapes coexist, on purpose:
//   - expression templates (`(async (context) => …)(context)`) for plain API
//     calls: they return a value, which `functions.invoke()` reads directly.
//   - module templates (`export default async (req) => Response`) for webhook
//     receivers: only those get the Fetch surface (Request, crypto.subtle) and
//     own their HTTP status, which is what a sender reads to decide whether to
//     retry. A receiver that cannot answer 400 cannot reject a forged delivery.

interface IntegrationSecret {
  name: string;
  label: string;
  placeholder: string;
  /** Optional secrets are not required for the integration to count as connected. */
  optional?: boolean;
}

interface IntegrationFunction {
  /** Edge function name (unique). */
  name: string;
  /** Edge function route (unique). */
  route: string;
  description: string;
  /** Optional cron expression: installed as the function's schedule. */
  schedule?: string;
  /**
   * `example` marks a template that is NOT safe to expose as-is (no signature
   * verification, no auth). Nothing in the catalogue ships as `example` today;
   * the field stays because a future template might have to.
   */
  readiness?: 'production' | 'example';
  /** Webhook receivers need their URL registered with the provider. */
  kind?: 'action' | 'webhook';
  code: string;
}

export interface Integration {
  key: string;
  name: string;
  description: string;
  category: 'payments' | 'messaging' | 'email' | 'ai' | 'devtools';
  docsUrl: string;
  secrets: IntegrationSecret[];
  functions: IntegrationFunction[];
}

/**
 * Prelude shared by every webhook receiver. The runtime has `crypto.subtle`,
 * so these are the real primitives, not a stand-in: `safeEqual` compares in
 * constant time, because an early return on
 * the first mismatching character leaks the signature prefix one request at a
 * time.
 */
const WEBHOOK_PRELUDE = `const __enc = new TextEncoder();

/** HMAC over \`payload\`, returned as raw bytes. */
async function hmacBytes(secret, payload, hash) {
  const key = await crypto.subtle.importKey(
    'raw', __enc.encode(secret), { name: 'HMAC', hash: hash || 'SHA-256' }, false, ['sign'],
  );
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, __enc.encode(payload)));
}

const hmacHex = async (secret, payload, hash) =>
  Array.from(await hmacBytes(secret, payload, hash), b => b.toString(16).padStart(2, '0')).join('');

/** Constant-time string compare: an early return would leak the prefix. */
function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

const reject = (reason, status) =>
  new Response(JSON.stringify({ error: reason }), { status: status || 400, headers: { 'content-type': 'application/json' } });
`;

export const INTEGRATIONS: Integration[] = [
  {
    key: 'stripe',
    name: 'Stripe',
    description: 'Customers, checkout sessions, subscriptions, refunds and a signature-verified webhook receiver.',
    category: 'payments',
    docsUrl: 'https://docs.stripe.com/api',
    secrets: [
      { name: 'STRIPE_SECRET_KEY', label: 'Secret key', placeholder: 'sk_live_…' },
      {
        name: 'STRIPE_WEBHOOK_SECRET',
        label: 'Webhook signing secret',
        placeholder: 'whsec_…',
        optional: true,
      },
    ],
    functions: [
      {
        name: 'stripe-customers',
        route: 'stripe-customers',
        description: 'List recent Stripe customers. Invoke with { "limit": 10, "email": "a@b.c" }.',
        code: `// Lists recent Stripe customers, optionally filtered by email.
(async (context) => {
  const limit = Math.min(Number(context.limit ?? 10), 100);
  const query = 'limit=' + limit + (context.email ? '&email=' + encodeURIComponent(String(context.email)) : '');
  const res = await fetch('https://api.stripe.com/v1/customers?' + query, {
    headers: { Authorization: 'Bearer ' + env.STRIPE_SECRET_KEY },
  });
  const body = await res.json();
  if (!res.ok) throw new Error(body?.error?.message ?? 'Stripe error ' + res.status);
  return body.data.map(c => ({ id: c.id, email: c.email, name: c.name, created: c.created }));
})(context)`,
      },
      {
        name: 'stripe-create-customer',
        route: 'stripe-create-customer',
        description: 'Create a customer. Invoke with { "email": "a@b.c", "name": "Ada", "metadata": { "userId": "1" } }.',
        code: `// Creates one Stripe customer. Metadata is how you tie it back to your own user row.
(async (context) => {
  if (!context.email) throw new Error('email is required');
  let form = 'email=' + encodeURIComponent(String(context.email));
  if (context.name) form += '&name=' + encodeURIComponent(String(context.name));
  for (const [key, value] of Object.entries(context.metadata ?? {})) {
    form += '&metadata[' + encodeURIComponent(key) + ']=' + encodeURIComponent(String(value));
  }
  const res = await fetch('https://api.stripe.com/v1/customers', {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + env.STRIPE_SECRET_KEY,
      'Content-Type': 'application/x-www-form-urlencoded',
      // Same customer created twice on a retry is a duplicate bill later.
      'Idempotency-Key': String(context.idempotencyKey ?? ('customer-' + context.email)),
    },
    body: form,
  });
  const body = await res.json();
  if (!res.ok) throw new Error(body?.error?.message ?? 'Stripe error ' + res.status);
  return { id: body.id, email: body.email };
})(context)`,
      },
      {
        name: 'stripe-checkout-session',
        route: 'stripe-checkout-session',
        description:
          'Create a Checkout session. Invoke with { "priceId": "price_…", "quantity": 1, "successUrl": "…", "cancelUrl": "…" }.',
        code: `// Creates a Stripe Checkout session and returns the URL to redirect the buyer to.
(async (context) => {
  if (!context.priceId) throw new Error('priceId is required');
  if (!context.successUrl || !context.cancelUrl) throw new Error('successUrl and cancelUrl are required');
  const quantity = Math.max(Number(context.quantity ?? 1), 1);
  let form = 'mode=' + encodeURIComponent(String(context.mode ?? 'payment'))
    + '&line_items[0][price]=' + encodeURIComponent(String(context.priceId))
    + '&line_items[0][quantity]=' + quantity
    + '&success_url=' + encodeURIComponent(String(context.successUrl))
    + '&cancel_url=' + encodeURIComponent(String(context.cancelUrl));
  if (context.customerId) form += '&customer=' + encodeURIComponent(String(context.customerId));
  if (context.customerEmail) form += '&customer_email=' + encodeURIComponent(String(context.customerEmail));
  for (const [key, value] of Object.entries(context.metadata ?? {})) {
    form += '&metadata[' + encodeURIComponent(key) + ']=' + encodeURIComponent(String(value));
  }
  const res = await fetch('https://api.stripe.com/v1/checkout/sessions', {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + env.STRIPE_SECRET_KEY,
      'Content-Type': 'application/x-www-form-urlencoded',
      'Idempotency-Key': String(context.idempotencyKey ?? ('checkout-' + Date.now())),
    },
    body: form,
  });
  const body = await res.json();
  if (!res.ok) throw new Error(body?.error?.message ?? 'Stripe error ' + res.status);
  return { id: body.id, url: body.url, expiresAt: body.expires_at };
})(context)`,
      },
      {
        name: 'stripe-subscriptions',
        route: 'stripe-subscriptions',
        description: 'List subscriptions. Invoke with { "customerId": "cus_…", "status": "active" }.',
        code: `// Lists Stripe subscriptions, optionally for a single customer.
(async (context) => {
  const limit = Math.min(Number(context.limit ?? 25), 100);
  let query = 'limit=' + limit + '&status=' + encodeURIComponent(String(context.status ?? 'all'));
  if (context.customerId) query += '&customer=' + encodeURIComponent(String(context.customerId));
  const res = await fetch('https://api.stripe.com/v1/subscriptions?' + query, {
    headers: { Authorization: 'Bearer ' + env.STRIPE_SECRET_KEY },
  });
  const body = await res.json();
  if (!res.ok) throw new Error(body?.error?.message ?? 'Stripe error ' + res.status);
  return body.data.map(s => ({
    id: s.id,
    customer: s.customer,
    status: s.status,
    currentPeriodEnd: s.current_period_end,
    cancelAtPeriodEnd: s.cancel_at_period_end,
    priceId: s.items?.data?.[0]?.price?.id ?? null,
  }));
})(context)`,
      },
      {
        name: 'stripe-refund',
        route: 'stripe-refund',
        description: 'Refund a payment. Invoke with { "paymentIntentId": "pi_…", "amount": 500 }.',
        code: `// Refunds a payment intent, fully or partially (amount is in the smallest currency unit).
(async (context) => {
  if (!context.paymentIntentId) throw new Error('paymentIntentId is required');
  let form = 'payment_intent=' + encodeURIComponent(String(context.paymentIntentId));
  if (context.amount !== undefined) form += '&amount=' + Math.max(Number(context.amount), 0);
  if (context.reason) form += '&reason=' + encodeURIComponent(String(context.reason));
  const res = await fetch('https://api.stripe.com/v1/refunds', {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + env.STRIPE_SECRET_KEY,
      'Content-Type': 'application/x-www-form-urlencoded',
      // Money moves here: a retry without this key refunds twice.
      'Idempotency-Key': String(context.idempotencyKey ?? ('refund-' + context.paymentIntentId)),
    },
    body: form,
  });
  const body = await res.json();
  if (!res.ok) throw new Error(body?.error?.message ?? 'Stripe error ' + res.status);
  return { id: body.id, status: body.status, amount: body.amount, currency: body.currency };
})(context)`,
      },
      {
        name: 'stripe-webhook',
        route: 'stripe-webhook',
        kind: 'webhook',
        description:
          'Signature-verified Stripe webhook receiver. Point the Stripe dashboard endpoint at this route, paste its whsec_… into STRIPE_WEBHOOK_SECRET, then fill in handleEvent().',
        code: `${WEBHOOK_PRELUDE}
// Stripe webhook receiver.
//
// Verified here: the v1 HMAC-SHA256 over "<timestamp>.<raw body>", compared in
// constant time, plus a five-minute replay window. An unverified receiver is a
// public endpoint that anyone can post "payment succeeded" to.
//
// Not verified here, because only your application can: idempotence. Stripe
// retries a delivery it did not get a 2xx for, so handleEvent() sees the same
// event.id more than once. Key your writes on event.id.
const TOLERANCE_SECONDS = 300;

export default async (req) => {
  if (req.method !== 'POST') return reject('method not allowed', 405);

  const secret = env.STRIPE_WEBHOOK_SECRET;
  if (!secret) return reject('STRIPE_WEBHOOK_SECRET is not set', 500);

  const raw = await req.text();
  const header = req.headers.get('stripe-signature') || '';

  let timestamp = 0;
  const signatures = [];
  for (const piece of header.split(',')) {
    const eq = piece.indexOf('=');
    if (eq === -1) continue;
    const key = piece.slice(0, eq).trim();
    const value = piece.slice(eq + 1).trim();
    if (key === 't') timestamp = Number(value);
    else if (key === 'v1') signatures.push(value);
  }
  if (!timestamp || signatures.length === 0) return reject('malformed stripe-signature header');

  const age = Math.abs(Math.floor(Date.now() / 1000) - timestamp);
  if (age > TOLERANCE_SECONDS) return reject('timestamp outside the replay window');

  const expected = await hmacHex(secret, timestamp + '.' + raw);
  if (!signatures.some(candidate => safeEqual(candidate, expected))) return reject('invalid signature');

  let event;
  try {
    event = JSON.parse(raw);
  } catch (e) {
    return reject('body is not JSON');
  }

  try {
    await handleEvent(event);
  } catch (e) {
    // A 500 makes Stripe retry, which is what you want for a transient failure.
    console.error('stripe handler failed', event.type, e && e.message);
    return reject('handler failed', 500);
  }

  return Response.json({ received: true, id: event.id });
};

async function handleEvent(event) {
  switch (event.type) {
    case 'checkout.session.completed':
      // event.data.object.id, .customer, .metadata: grant access, keyed on event.id.
      console.log('checkout completed', event.data.object.id);
      break;
    case 'customer.subscription.updated':
    case 'customer.subscription.deleted':
      console.log('subscription', event.type, event.data.object.id, event.data.object.status);
      break;
    case 'invoice.payment_failed':
      console.log('payment failed', event.data.object.id);
      break;
    default:
      console.log('unhandled stripe event', event.type);
  }
}`,
      },
    ],
  },
  {
    key: 'slack',
    name: 'Slack',
    description: 'Incoming-webhook notifications, Web API messages and a signed Events receiver.',
    category: 'messaging',
    docsUrl: 'https://api.slack.com/messaging/webhooks',
    secrets: [
      { name: 'SLACK_WEBHOOK_URL', label: 'Incoming webhook URL', placeholder: 'https://hooks.slack.com/services/…' },
      { name: 'SLACK_BOT_TOKEN', label: 'Bot token (Web API)', placeholder: 'xoxb-…', optional: true },
      { name: 'SLACK_SIGNING_SECRET', label: 'Signing secret (Events API)', placeholder: '32-char secret', optional: true },
    ],
    functions: [
      {
        name: 'slack-notify',
        route: 'slack-notify',
        description: 'Post a message to the incoming webhook. Invoke with { "text": "hello", "blocks": [] }.',
        code: `// Posts a message to the configured Slack incoming webhook.
(async (context) => {
  const payload = { text: String(context.text ?? 'Ping from Motherbase') };
  if (Array.isArray(context.blocks)) payload.blocks = context.blocks;
  const res = await fetch(env.SLACK_WEBHOOK_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error('Slack error ' + res.status);
  return { sent: true };
})(context)`,
      },
      {
        name: 'slack-post-message',
        route: 'slack-post-message',
        description: 'chat.postMessage with the bot token. Invoke with { "channel": "#ops", "text": "…", "threadTs": "…" }.',
        code: `// Posts through the Slack Web API, which (unlike an incoming webhook) can
// choose the channel at call time and reply in a thread.
(async (context) => {
  if (!env.SLACK_BOT_TOKEN) throw new Error('SLACK_BOT_TOKEN is not set');
  if (!context.channel) throw new Error('channel is required');
  const payload = {
    channel: String(context.channel),
    text: String(context.text ?? ''),
  };
  if (Array.isArray(context.blocks)) payload.blocks = context.blocks;
  if (context.threadTs) payload.thread_ts = String(context.threadTs);
  const res = await fetch('https://slack.com/api/chat.postMessage', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + env.SLACK_BOT_TOKEN, 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const body = await res.json();
  // Slack answers 200 with { ok: false } on failure, so res.ok proves nothing.
  if (!body.ok) throw new Error(body.error ?? 'Slack error ' + res.status);
  return { ts: body.ts, channel: body.channel };
})(context)`,
      },
      {
        name: 'slack-events',
        route: 'slack-events',
        kind: 'webhook',
        description:
          'Signed Slack Events API receiver (handles the url_verification challenge). Set SLACK_SIGNING_SECRET and point the app Event Subscriptions URL at this route.',
        code: `${WEBHOOK_PRELUDE}
// Slack Events API receiver.
//
// Slack signs "v0:<timestamp>:<raw body>" with HMAC-SHA256 and sends the hex
// digest as "v0=<hex>" in X-Slack-Signature. Slack's own guidance is a five
// minute window, to bound replay.
const TOLERANCE_SECONDS = 300;

export default async (req) => {
  if (req.method !== 'POST') return reject('method not allowed', 405);

  const secret = env.SLACK_SIGNING_SECRET;
  if (!secret) return reject('SLACK_SIGNING_SECRET is not set', 500);

  const raw = await req.text();
  const timestamp = Number(req.headers.get('x-slack-request-timestamp') || 0);
  const given = req.headers.get('x-slack-signature') || '';
  if (!timestamp || !given) return reject('missing Slack signature headers');
  if (Math.abs(Math.floor(Date.now() / 1000) - timestamp) > TOLERANCE_SECONDS) {
    return reject('timestamp outside the replay window');
  }

  const expected = 'v0=' + (await hmacHex(secret, 'v0:' + timestamp + ':' + raw));
  if (!safeEqual(given, expected)) return reject('invalid signature');

  const payload = JSON.parse(raw);

  // One-time handshake when you save the Request URL in the Slack app config.
  if (payload.type === 'url_verification') {
    return new Response(payload.challenge, { status: 200, headers: { 'content-type': 'text/plain' } });
  }

  // Slack retries anything it does not get a 2xx for within 3 seconds, and
  // resends with X-Slack-Retry-Num. Keep the work here short.
  console.log('slack event', payload.event?.type, payload.event?.channel);
  return Response.json({ ok: true });
};`,
      },
    ],
  },
  {
    key: 'resend',
    name: 'Resend',
    description: 'Send one email, a batch, or from a saved audience through Resend.',
    category: 'email',
    docsUrl: 'https://resend.com/docs/api-reference',
    secrets: [
      { name: 'RESEND_API_KEY', label: 'API key', placeholder: 're_…' },
      { name: 'RESEND_FROM', label: 'From address', placeholder: 'Acme <onboarding@resend.dev>' },
    ],
    functions: [
      {
        name: 'resend-email',
        route: 'resend-email',
        description: 'Send an email. Invoke with { "to": "a@b.c", "subject": "...", "html": "..." }.',
        code: `// Sends an email via Resend.
(async (context) => {
  if (!context.to) throw new Error('to is required');
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + env.RESEND_API_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from: env.RESEND_FROM,
      to: context.to,
      cc: context.cc,
      bcc: context.bcc,
      reply_to: context.replyTo,
      subject: context.subject ?? '(no subject)',
      html: context.html ?? undefined,
      text: context.text ?? undefined,
    }),
  });
  const body = await res.json();
  if (!res.ok) throw new Error(body?.message ?? 'Resend error ' + res.status);
  return { id: body.id };
})(context)`,
      },
      {
        name: 'resend-batch',
        route: 'resend-batch',
        description: 'Send up to 100 emails in one call. Invoke with { "emails": [{ "to": "…", "subject": "…", "html": "…" }] }.',
        code: `// Sends a batch through Resend. One request instead of N keeps you inside the
// per-second rate limit that a loop of single sends walks straight into.
(async (context) => {
  const emails = Array.isArray(context.emails) ? context.emails : [];
  if (emails.length === 0) throw new Error('emails is required');
  if (emails.length > 100) throw new Error('Resend accepts at most 100 emails per batch');
  const res = await fetch('https://api.resend.com/emails/batch', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + env.RESEND_API_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify(emails.map(email => ({
      from: email.from ?? env.RESEND_FROM,
      to: email.to,
      subject: email.subject ?? '(no subject)',
      html: email.html ?? undefined,
      text: email.text ?? undefined,
    }))),
  });
  const body = await res.json();
  if (!res.ok) throw new Error(body?.message ?? 'Resend error ' + res.status);
  return { ids: (body.data ?? []).map(d => d.id), count: (body.data ?? []).length };
})(context)`,
      },
    ],
  },
  {
    key: 'github',
    name: 'GitHub',
    description: 'Read issues, open them, trigger workflows and receive signed repo webhooks.',
    category: 'devtools',
    docsUrl: 'https://docs.github.com/rest',
    secrets: [
      { name: 'GITHUB_TOKEN', label: 'Personal access token', placeholder: 'ghp_…' },
      { name: 'GITHUB_REPO', label: 'Repository', placeholder: 'owner/repo' },
      { name: 'GITHUB_WEBHOOK_SECRET', label: 'Webhook secret', placeholder: 'the secret you typed in the repo settings', optional: true },
    ],
    functions: [
      {
        name: 'github-issues',
        route: 'github-issues',
        description: 'List issues on the configured repo. Invoke with { "state": "open", "labels": "bug" }.',
        code: `// Lists issues for the configured repository.
(async (context) => {
  let url = 'https://api.github.com/repos/' + env.GITHUB_REPO + '/issues?state=' + encodeURIComponent(String(context.state ?? 'open'));
  if (context.labels) url += '&labels=' + encodeURIComponent(String(context.labels));
  const res = await fetch(url, {
    headers: { Authorization: 'Bearer ' + env.GITHUB_TOKEN, 'User-Agent': 'motherbase-edge', Accept: 'application/vnd.github+json' },
  });
  const body = await res.json();
  if (!res.ok) throw new Error(body?.message ?? 'GitHub error ' + res.status);
  return body.map(i => ({ number: i.number, title: i.title, state: i.state, url: i.html_url }));
})(context)`,
      },
      {
        name: 'github-create-issue',
        route: 'github-create-issue',
        description: 'Open an issue. Invoke with { "title": "…", "body": "…", "labels": ["bug"] }.',
        code: `// Opens one issue on the configured repository.
(async (context) => {
  if (!context.title) throw new Error('title is required');
  const res = await fetch('https://api.github.com/repos/' + env.GITHUB_REPO + '/issues', {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + env.GITHUB_TOKEN,
      'User-Agent': 'motherbase-edge',
      Accept: 'application/vnd.github+json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      title: String(context.title),
      body: context.body,
      labels: Array.isArray(context.labels) ? context.labels : undefined,
      assignees: Array.isArray(context.assignees) ? context.assignees : undefined,
    }),
  });
  const body = await res.json();
  if (!res.ok) throw new Error(body?.message ?? 'GitHub error ' + res.status);
  return { number: body.number, url: body.html_url };
})(context)`,
      },
      {
        name: 'github-dispatch-workflow',
        route: 'github-dispatch-workflow',
        description: 'Run a workflow. Invoke with { "workflow": "ci.yml", "ref": "master", "inputs": {} }.',
        code: `// Triggers a workflow_dispatch run. The workflow must declare
// "on: workflow_dispatch" or GitHub answers 422.
(async (context) => {
  if (!context.workflow) throw new Error('workflow is required');
  const res = await fetch('https://api.github.com/repos/' + env.GITHUB_REPO + '/actions/workflows/' + encodeURIComponent(String(context.workflow)) + '/dispatches', {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + env.GITHUB_TOKEN,
      'User-Agent': 'motherbase-edge',
      Accept: 'application/vnd.github+json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ ref: String(context.ref ?? 'main'), inputs: context.inputs ?? {} }),
  });
  // A dispatch answers 204 with no body.
  if (res.status !== 204) {
    const body = await res.text();
    throw new Error('GitHub error ' + res.status + ' ' + body);
  }
  return { dispatched: true, workflow: context.workflow };
})(context)`,
      },
      {
        name: 'github-webhook',
        route: 'github-webhook',
        kind: 'webhook',
        description:
          'Signature-verified GitHub webhook receiver. Add a repo webhook pointing at this route with the same secret in GITHUB_WEBHOOK_SECRET.',
        code: `${WEBHOOK_PRELUDE}
// GitHub webhook receiver.
//
// GitHub signs the raw body with HMAC-SHA256 and sends "sha256=<hex>" in
// X-Hub-Signature-256. The older X-Hub-Signature (SHA-1) is deliberately
// ignored: accepting it would let a sender downgrade the check.
export default async (req) => {
  if (req.method !== 'POST') return reject('method not allowed', 405);

  const secret = env.GITHUB_WEBHOOK_SECRET;
  if (!secret) return reject('GITHUB_WEBHOOK_SECRET is not set', 500);

  const raw = await req.text();
  const given = req.headers.get('x-hub-signature-256') || '';
  if (!given) return reject('missing X-Hub-Signature-256');

  const expected = 'sha256=' + (await hmacHex(secret, raw));
  if (!safeEqual(given, expected)) return reject('invalid signature');

  const event = req.headers.get('x-github-event') || 'unknown';
  const delivery = req.headers.get('x-github-delivery') || '';
  const payload = JSON.parse(raw);

  // X-GitHub-Delivery is stable across redeliveries: key your writes on it.
  switch (event) {
    case 'ping':
      return Response.json({ pong: true });
    case 'push':
      console.log('push', payload.ref, payload.commits?.length ?? 0, 'commits');
      break;
    case 'pull_request':
      console.log('pull_request', payload.action, payload.number);
      break;
    default:
      console.log('unhandled github event', event);
  }

  return Response.json({ received: true, event, delivery });
};`,
      },
    ],
  },
  {
    key: 'openai',
    name: 'OpenAI',
    description: 'Chat completions, embeddings and moderation from an edge function.',
    category: 'ai',
    docsUrl: 'https://platform.openai.com/docs/api-reference',
    secrets: [
      { name: 'OPENAI_API_KEY', label: 'API key', placeholder: 'sk-…' },
    ],
    functions: [
      {
        name: 'openai-complete',
        route: 'openai-complete',
        description: 'Chat completion. Invoke with { "prompt": "...", "system": "...", "json": true }.',
        code: `// Calls OpenAI chat completions. Pass json:true to force a JSON object back.
(async (context) => {
  const messages = [];
  if (context.system) messages.push({ role: 'system', content: String(context.system) });
  messages.push({ role: 'user', content: String(context.prompt ?? 'Say hello') });
  const res = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + env.OPENAI_API_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: context.model ?? 'gpt-4o-mini',
      messages,
      temperature: context.temperature,
      max_tokens: context.maxTokens,
      response_format: context.json ? { type: 'json_object' } : undefined,
    }),
  });
  const body = await res.json();
  if (!res.ok) throw new Error(body?.error?.message ?? 'OpenAI error ' + res.status);
  return { answer: body.choices?.[0]?.message?.content ?? null, usage: body.usage };
})(context)`,
      },
      {
        name: 'openai-embedding',
        route: 'openai-embedding',
        description: 'Embed text for vector search. Invoke with { "input": "text" } or { "input": ["a", "b"] }.',
        code: `// Returns embeddings, the vectors you store in pgvector for similarity search.
(async (context) => {
  if (context.input === undefined) throw new Error('input is required');
  const res = await fetch('https://api.openai.com/v1/embeddings', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + env.OPENAI_API_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: context.model ?? 'text-embedding-3-small', input: context.input }),
  });
  const body = await res.json();
  if (!res.ok) throw new Error(body?.error?.message ?? 'OpenAI error ' + res.status);
  return { vectors: body.data.map(d => d.embedding), model: body.model, usage: body.usage };
})(context)`,
      },
      {
        name: 'openai-moderate',
        route: 'openai-moderate',
        description: 'Moderate user content before you store or show it. Invoke with { "input": "text" }.',
        code: `// Flags user-submitted content. Cheap enough to run on every write path.
(async (context) => {
  if (context.input === undefined) throw new Error('input is required');
  const res = await fetch('https://api.openai.com/v1/moderations', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + env.OPENAI_API_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: context.model ?? 'omni-moderation-latest', input: context.input }),
  });
  const body = await res.json();
  if (!res.ok) throw new Error(body?.error?.message ?? 'OpenAI error ' + res.status);
  const first = body.results?.[0] ?? {};
  return {
    flagged: first.flagged === true,
    categories: Object.keys(first.categories ?? {}).filter(key => first.categories[key]),
  };
})(context)`,
      },
    ],
  },
  {
    key: 'anthropic',
    name: 'Anthropic',
    description: 'Call Claude, and price a prompt before you send it.',
    category: 'ai',
    docsUrl: 'https://docs.claude.com/en/api/messages',
    secrets: [
      { name: 'ANTHROPIC_API_KEY', label: 'API key', placeholder: 'sk-ant-…' },
    ],
    functions: [
      {
        name: 'anthropic-message',
        route: 'anthropic-message',
        description: 'Send a prompt to Claude. Invoke with { "prompt": "...", "system": "...", "model": "claude-sonnet-5" }.',
        code: `// Sends one prompt to the Claude Messages API.
(async (context) => {
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'x-api-key': env.ANTHROPIC_API_KEY,
      'anthropic-version': '2023-06-01',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: context.model ?? 'claude-sonnet-5',
      max_tokens: Math.min(Number(context.maxTokens ?? 1024), 8192),
      system: context.system,
      temperature: context.temperature,
      messages: Array.isArray(context.messages)
        ? context.messages
        : [{ role: 'user', content: String(context.prompt ?? '') }],
    }),
  });
  const body = await res.json();
  if (!res.ok) throw new Error(body?.error?.message ?? 'Anthropic error ' + res.status);
  return { text: body.content?.map(part => part.text ?? '').join(''), usage: body.usage, stopReason: body.stop_reason };
})(context)`,
      },
      {
        name: 'anthropic-count-tokens',
        route: 'anthropic-count-tokens',
        description: 'Count the tokens a prompt would cost before sending it. Invoke with { "prompt": "..." }.',
        code: `// Prices a prompt before you pay for it: same body as a message, no generation.
(async (context) => {
  const res = await fetch('https://api.anthropic.com/v1/messages/count_tokens', {
    method: 'POST',
    headers: {
      'x-api-key': env.ANTHROPIC_API_KEY,
      'anthropic-version': '2023-06-01',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: context.model ?? 'claude-sonnet-5',
      system: context.system,
      messages: Array.isArray(context.messages)
        ? context.messages
        : [{ role: 'user', content: String(context.prompt ?? '') }],
    }),
  });
  const body = await res.json();
  if (!res.ok) throw new Error(body?.error?.message ?? 'Anthropic error ' + res.status);
  return { inputTokens: body.input_tokens };
})(context)`,
      },
    ],
  },
];

export function getIntegration(key: string): Integration | undefined {
  return INTEGRATIONS.find(i => i.key === key);
}
