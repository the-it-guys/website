/**
 * Cloudflare Pages Function: POST /api/contact
 *
 * Validates consultation requests, sends email via Resend's HTTPS API, and
 * keeps a clean `saveInquiry()` seam for integrating PostgreSQL later.
 *
 * Required environment variable (Cloudflare Pages -> Settings -> Variables):
 *   RESEND_API_KEY       Secret API key from https://resend.com
 *
 * Optional environment variables:
 *   CONTACT_TO_EMAIL     Recipient inbox (default: admin@theitguys.xyz)
 *   CONTACT_FROM_EMAIL   Verified sender (default: The I.T. Guys Website <website@theitguys.xyz>)
 *   ALLOWED_ORIGINS      Comma-separated extra origins allowed to POST (for cross-origin use)
 *
 * Optional binding:
 *   CONTACT_RATE_LIMITER Cloudflare Rate Limiting binding ({ limit({ key }) }).
 *                        Falls back to a best-effort per-isolate sliding window (5 req / 10 min / IP).
 */

const RESEND_ENDPOINT = 'https://api.resend.com/emails';
const DEFAULT_TO_EMAIL = 'admin@theitguys.xyz';
const DEFAULT_FROM_EMAIL = 'The I.T. Guys Website <website@theitguys.xyz>';
const PHONE_DISPLAY = '+1 (302) 337-4959';
const MAX_BODY_BYTES = 16 * 1024;
const RESEND_TIMEOUT_MS = 10_000;
const RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000; // 10 minutes (per-isolate best-effort fallback)
const RATE_LIMIT_MAX_REQUESTS = 5;
const RATE_LIMIT_MAX_KEYS = 5_000;
const EMAIL_RE = /^[^\s@<>()[\]\\,;:\"]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;

// Best-effort per-isolate sliding-window tracker. Complements a Cloudflare WAF
// Rate Limiting rule (isolates do not share memory across PoPs or cold starts).
const isolateHits = new Map();

const BASE_SECURITY_HEADERS = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin'
};

function wantsJson(request) {
  const accept = request.headers.get('accept') || '';
  const contentType = request.headers.get('content-type') || '';
  return accept.includes('application/json') || contentType.includes('application/json');
}

function jsonResponse(body, status, extraHeaders) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...BASE_SECURITY_HEADERS,
      'Content-Type': 'application/json; charset=utf-8',
      ...extraHeaders
    }
  });
}

function escapeHtml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function htmlResponse(title, message, status, extraHeaders) {
  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(title)} | The I.T. Guys LLC</title>
  <link rel="stylesheet" href="/styles.css">
</head>
<body class="result-page">
  <main class="result-card">
    <h1>${escapeHtml(title)}</h1>
    <p>${escapeHtml(message)}</p>
    <div><a class="btn btn-primary" href="/#contact">Return to The I.T. Guys</a></div>
  </main>
</body>
</html>`;

  return new Response(html, {
    status,
    headers: {
      ...BASE_SECURITY_HEADERS,
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': "default-src 'self'; style-src 'self'; script-src 'none'; frame-ancestors 'none'; base-uri 'self'; object-src 'none'",
      ...extraHeaders
    }
  });
}

function respond(request, status, { ok, title, message }, extraHeaders) {
  if (wantsJson(request)) {
    return jsonResponse(ok ? { ok: true, message } : { ok: false, error: message }, status, extraHeaders);
  }
  return htmlResponse(title, message, status, extraHeaders);
}

function getClientIp(request) {
  const cfIp = request.headers.get('cf-connecting-ip');
  if (cfIp) return cfIp.trim();
  const forwarded = request.headers.get('x-forwarded-for');
  if (forwarded) return forwarded.split(',')[0].trim();
  return '';
}

function checkIsolateRateLimit(ip, now = Date.now()) {
  if (!ip) return { allowed: true };

  const cutoff = now - RATE_LIMIT_WINDOW_MS;
  const existing = isolateHits.get(ip);
  const recent = existing ? existing.filter((ts) => ts > cutoff) : [];

  if (recent.length >= RATE_LIMIT_MAX_REQUESTS) {
    isolateHits.set(ip, recent);
    const retryAfter = Math.max(1, Math.ceil((recent[0] + RATE_LIMIT_WINDOW_MS - now) / 1000));
    return { allowed: false, retryAfter };
  }

  recent.push(now);
  isolateHits.set(ip, recent);

  if (isolateHits.size > RATE_LIMIT_MAX_KEYS) {
    for (const [key, timestamps] of isolateHits) {
      if (!timestamps.length || timestamps[timestamps.length - 1] <= cutoff) {
        isolateHits.delete(key);
      }
      if (isolateHits.size <= RATE_LIMIT_MAX_KEYS) break;
    }
    while (isolateHits.size > RATE_LIMIT_MAX_KEYS) {
      const oldestKey = isolateHits.keys().next().value;
      isolateHits.delete(oldestKey);
    }
  }

  return { allowed: true };
}

async function checkRateLimit(request, env) {
  const ip = getClientIp(request);
  if (!ip) return { allowed: true };

  if (env.CONTACT_RATE_LIMITER && typeof env.CONTACT_RATE_LIMITER.limit === 'function') {
    const result = await env.CONTACT_RATE_LIMITER.limit({ key: ip });
    if (!result.success) {
      return { allowed: false, retryAfter: 60 };
    }
  }

  return checkIsolateRateLimit(ip);
}

function stripSingleLine(value) {
  return String(value ?? '').replace(/[\r\n\t\x00-\x1f\x7f]+/g, ' ').trim();
}

function stripMessage(value) {
  return String(value ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '')
    .trim();
}

function isAllowedOrigin(request, env) {
  const originHeader = request.headers.get('origin');
  if (!originHeader) return true;

  let origin;
  let requestOrigin;
  try {
    origin = new URL(originHeader).origin;
    requestOrigin = new URL(request.url).origin;
  } catch {
    return false;
  }

  if (origin === requestOrigin) return true;

  const extra = String(env.ALLOWED_ORIGINS || '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);

  return extra.includes(origin);
}

async function parsePayload(request) {
  const contentLength = Number(request.headers.get('content-length') || '0');
  if (Number.isFinite(contentLength) && contentLength > MAX_BODY_BYTES) {
    return { status: 413, error: 'Your submission is too large. Please shorten your message.' };
  }

  const contentType = (request.headers.get('content-type') || '').toLowerCase();

  if (contentType.includes('application/json')) {
    const raw = await request.text();
    if (new TextEncoder().encode(raw).byteLength > MAX_BODY_BYTES) {
      return { status: 413, error: 'Your submission is too large. Please shorten your message.' };
    }
    try {
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { status: 400, error: 'Invalid request body.' };
      }
      return { data: parsed };
    } catch {
      return { status: 400, error: 'Invalid JSON request body.' };
    }
  }

  if (
    contentType.includes('application/x-www-form-urlencoded') ||
    contentType.includes('multipart/form-data')
  ) {
    try {
      const formData = await request.formData();
      const data = {
        name: formData.get('name'),
        email: formData.get('email'),
        company: formData.get('company'),
        message: formData.get('message'),
        botcheck: formData.get('botcheck')
      };
      const approxBytes = new TextEncoder().encode(
        [data.name, data.email, data.company, data.message, data.botcheck]
          .map((v) => String(v ?? ''))
          .join('')
      ).byteLength;
      if (approxBytes > MAX_BODY_BYTES) {
        return { status: 413, error: 'Your submission is too large. Please shorten your message.' };
      }
      return { data };
    } catch {
      return { status: 400, error: 'Invalid form submission.' };
    }
  }

  return { status: 415, error: 'Unsupported content type.' };
}

function validateInquiry(data) {
  const botcheck = stripSingleLine(data.botcheck);
  if (botcheck && botcheck !== 'false' && botcheck !== '0') {
    return { isSpam: true };
  }

  const name = stripSingleLine(data.name);
  const email = stripSingleLine(data.email).toLowerCase();
  const company = stripSingleLine(data.company);
  const message = stripMessage(data.message);

  if (!name || name.length > 120) {
    return { error: 'Please enter your full name (up to 120 characters).' };
  }
  if (!email || email.length > 254 || !EMAIL_RE.test(email)) {
    return { error: 'Please enter a valid work email address.' };
  }
  if (company.length > 120) {
    return { error: 'Company name must be 120 characters or fewer.' };
  }
  if (message.length < 5 || message.length > 4000) {
    return { error: 'Please enter a message between 5 and 4,000 characters.' };
  }

  return {
    inquiry: {
      id: crypto.randomUUID(),
      name,
      email,
      company,
      message,
      submittedAt: new Date().toISOString()
    }
  };
}

function buildEmail(inquiry, { to, from }) {
  const subjectSuffix = inquiry.company ? ` (${inquiry.company})` : '';
  const subject = `Consultation request from ${inquiry.name}${subjectSuffix}`;

  const text = [
    'New consultation request from theitguys.xyz',
    '',
    `Name: ${inquiry.name}`,
    `Email: ${inquiry.email}`,
    `Company: ${inquiry.company || 'Not provided'}`,
    `Submitted: ${inquiry.submittedAt}`,
    `Reference: ${inquiry.id}`,
    '',
    'Message:',
    inquiry.message
  ].join('\n');

  const html = `<!doctype html>
<html lang="en">
<body style="font-family:system-ui,-apple-system,sans-serif;color:#17212B;line-height:1.5;margin:0;padding:24px;background:#EEF1F4">
  <div style="max-width:600px;margin:0 auto;background:#FFFFFF;border:1px solid #C8D1DA;border-radius:12px;padding:24px">
    <h2 style="margin:0 0 16px;font-size:20px;color:#17212B">New consultation request</h2>
    <table style="width:100%;border-collapse:collapse;font-size:15px">
      <tr><td style="padding:6px 0;color:#3F4B59;width:110px"><strong>Name</strong></td><td style="padding:6px 0">${escapeHtml(inquiry.name)}</td></tr>
      <tr><td style="padding:6px 0;color:#3F4B59"><strong>Email</strong></td><td style="padding:6px 0"><a href="mailto:${escapeHtml(inquiry.email)}">${escapeHtml(inquiry.email)}</a></td></tr>
      <tr><td style="padding:6px 0;color:#3F4B59"><strong>Company</strong></td><td style="padding:6px 0">${escapeHtml(inquiry.company || 'Not provided')}</td></tr>
      <tr><td style="padding:6px 0;color:#3F4B59"><strong>Submitted</strong></td><td style="padding:6px 0">${escapeHtml(inquiry.submittedAt)}</td></tr>
      <tr><td style="padding:6px 0;color:#3F4B59"><strong>Reference</strong></td><td style="padding:6px 0">${escapeHtml(inquiry.id)}</td></tr>
    </table>
    <hr style="border:0;border-top:1px solid #DCE2E8;margin:16px 0">
    <p style="margin:0 0 8px;font-size:14px;color:#3F4B59"><strong>Message</strong></p>
    <p style="margin:0;font-size:15px;white-space:pre-wrap">${escapeHtml(inquiry.message)}</p>
  </div>
</body>
</html>`;

  return {
    from,
    to: [to],
    reply_to: inquiry.email,
    subject,
    text,
    html
  };
}

/**
 * Persistence seam for future PostgreSQL integration (e.g. Neon via
 * `@neondatabase/serverless` or RDS/Supabase via Cloudflare Hyperdrive).
 *
 * Suggested table once `DATABASE_URL` or `env.HYPERDRIVE` is configured:
 *   CREATE TABLE contact_inquiries (
 *     id uuid PRIMARY KEY,
 *     name text NOT NULL,
 *     email text NOT NULL,
 *     company text NOT NULL DEFAULT '',
 *     message text NOT NULL,
 *     submitted_at timestamptz NOT NULL DEFAULT now()
 *   );
 */
async function saveInquiry(_inquiry, _env) {
  // No database configured yet.
}

async function sendViaResend(emailPayload, apiKey) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), RESEND_TIMEOUT_MS);

  try {
    const response = await fetch(RESEND_ENDPOINT, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(emailPayload),
      signal: controller.signal
    });

    if (!response.ok) {
      const errorText = await response.text().catch(() => '');
      throw new Error(`Resend API returned ${response.status}: ${errorText.slice(0, 300)}`);
    }

    return await response.json().catch(() => ({}));
  } finally {
    clearTimeout(timeoutId);
  }
}

export async function onRequest(context) {
  const { request, env = {} } = context;

  if (request.method !== 'POST') {
    return jsonResponse(
      { ok: false, error: 'Method not allowed.' },
      405,
      { Allow: 'POST' }
    );
  }

  if (!isAllowedOrigin(request, env)) {
    return respond(request, 403, {
      ok: false,
      title: 'Request blocked',
      message: 'This form must be submitted from theitguys.xyz.'
    });
  }

  const rateLimit = await checkRateLimit(request, env);
  if (!rateLimit.allowed) {
    const toEmail = stripSingleLine(env.CONTACT_TO_EMAIL) || DEFAULT_TO_EMAIL;
    return respond(
      request,
      429,
      {
        ok: false,
        title: 'Too many requests',
        message: `You have sent several requests recently. Please wait a few minutes and try again, or email us at ${toEmail}.`
      },
      { 'Retry-After': String(rateLimit.retryAfter) }
    );
  }

  const parsed = await parsePayload(request);
  if (parsed.error) {
    return respond(request, parsed.status, {
      ok: false,
      title: 'Could not read request',
      message: parsed.error
    });
  }

  const checked = validateInquiry(parsed.data);
  if (checked.isSpam) {
    return respond(request, 200, {
      ok: true,
      title: 'Request received',
      message: 'Thank you. Your request has been sent, and we will be in touch shortly.'
    });
  }

  if (checked.error) {
    return respond(request, 400, {
      ok: false,
      title: 'Please check your details',
      message: checked.error
    });
  }

  const toEmail = stripSingleLine(env.CONTACT_TO_EMAIL) || DEFAULT_TO_EMAIL;
  const fromEmail = stripSingleLine(env.CONTACT_FROM_EMAIL) || DEFAULT_FROM_EMAIL;
  const apiKey = String(env.RESEND_API_KEY || '').trim();

  if (!apiKey) {
    console.error('Contact form misconfigured: missing RESEND_API_KEY.');
    return respond(request, 503, {
      ok: false,
      title: 'Temporarily unavailable',
      message: `The contact form is not yet configured. Please email us directly at ${toEmail} or call ${PHONE_DISPLAY}.`
    });
  }

  const { inquiry } = checked;

  try {
    await saveInquiry(inquiry, env);
    await sendViaResend(buildEmail(inquiry, { to: toEmail, from: fromEmail }), apiKey);
  } catch (err) {
    console.error('Failed to process contact inquiry:', inquiry.id, err instanceof Error ? err.message : err);
    return respond(request, 502, {
      ok: false,
      title: 'Could not send request',
      message: `Your request could not be sent right now. Please email us at ${toEmail} or call ${PHONE_DISPLAY}.`
    });
  }

  return respond(request, 200, {
    ok: true,
    title: 'Request sent',
    message: 'Thank you. Your request has been sent, and we will be in touch shortly.'
  });
}
