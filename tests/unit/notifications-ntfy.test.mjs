import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  NtfyNotificationProvider,
  redactSensitiveText,
} from '../../plugins/notifications/ntfy/dist/index.js';

const PWA_BASE_URL = 'https://magpie.example';
const TOPIC = 'magpie-test';

const baseEvent = {
  dedupKey: 'evt-1',
  category: 'draft_ready',
  title: 'Draft ready for review',
  body: 'Your draft is ready.',
};

function captureFetch() {
  const requests = [];
  const fetchImpl = async (input, init) => {
    requests.push({
      url: String(input),
      body: init && init.body ? JSON.parse(String(init.body)) : undefined,
    });
    return new globalThis.Response(JSON.stringify({ ok: true }), {
      status: 200,
      statusText: 'OK',
    });
  };
  return { fetchImpl, requests };
}

function makeProvider(options = {}) {
  const { fetchImpl: defaultFetch, requests } = captureFetch();
  let now = options.clockIso ? new Date(options.clockIso) : new Date('2026-01-15T12:00:00Z');
  const provider = new NtfyNotificationProvider({
    topic: TOPIC,
    pwaBaseUrl: PWA_BASE_URL,
    mode: 'public-redacted',
    fetchImpl: defaultFetch,
    clock: () => now,
    ...options,
  });
  return {
    provider,
    requests,
    setClock: (iso) => {
      now = new Date(iso);
    },
  };
}

describe('redactSensitiveText', () => {
  it('redacts full UK postcodes', () => {
    assert.equal(redactSensitiveText('Flat in SW4 7AB now'), 'Flat in [redacted] now');
    assert.equal(redactSensitiveText('E1A 1BB office'), '[redacted] office');
  });

  it('redacts UK outcodes', () => {
    assert.equal(redactSensitiveText('from SW4 area'), 'from [redacted] area');
    assert.equal(redactSensitiveText('E1 office'), '[redacted] office');
  });

  it('redacts UK phone numbers', () => {
    assert.equal(redactSensitiveText('call 07700 900123 now'), 'call [redacted] now');
    assert.equal(redactSensitiveText('020 7946 0958'), '[redacted]');
  });

  it('redacts international phone numbers', () => {
    assert.equal(redactSensitiveText('+44 20 7946 0958'), '[redacted]');
    assert.equal(redactSensitiveText('+1 415 555 0123'), '[redacted]');
  });

  it('redacts email addresses', () => {
    assert.equal(redactSensitiveText('a@b.com'), '[redacted]');
    assert.equal(redactSensitiveText('reply to user.name@example.co.uk'), 'reply to [redacted]');
  });

  it('redacts http(s) URLs to link placeholders', () => {
    assert.equal(
      redactSensitiveText('see https://gumtree.com/p/123 now'),
      'see [link in Magpie] now',
    );
    assert.equal(redactSensitiveText('http://trashnothing.com/x'), '[link in Magpie]');
  });

  it('leaves safe text untouched', () => {
    assert.equal(redactSensitiveText('Draft ready for review'), 'Draft ready for review');
  });
});

describe('NtfyNotificationProvider identity', () => {
  it('has id ntfy', () => {
    const { provider } = makeProvider();
    assert.equal(provider.id, 'ntfy');
  });
});

describe('NtfyNotificationProvider public-redacted PII', () => {
  it('strips PII from title and body and never leaks external click URLs', async () => {
    const { provider, requests } = makeProvider();
    const event = {
      ...baseEvent,
      dedupKey: 'pii-1',
      title: 'Flat in SW4 7AB - call 07700 900123 or email a@b.com',
      body: 'See https://gumtree.com/p/123 and +44 20 7946 0958',
      deepLinkUrl: 'https://gumtree.com/p/123',
    };
    await provider.sendAlert(event, [{ label: 'View', type: 'view', url: 'https://gumtree.com/p/123' }]);

    assert.equal(requests.length, 1);
    const body = requests[0].body;
    assert.equal(requests[0].url, 'https://ntfy.sh');
    assert.equal(body.topic, TOPIC);
    assert.equal(body.title, 'Flat in [redacted] - call [redacted] or email [redacted]');
    assert.ok(!body.message.includes('gumtree'));
    assert.ok(!body.message.includes('07700'));
    assert.ok(!body.message.includes('7946'));
    assert.ok(body.message.includes('[link in Magpie]'));
    assert.ok(body.message.includes('[redacted]'));
    assert.equal(body.click, PWA_BASE_URL);
    assert.equal(body.actions[0].action, 'view');
    assert.equal(body.actions[0].label, 'View');
    assert.equal(body.actions[0].url, PWA_BASE_URL);
  });

  it('keeps click on the private PWA origin when deepLinkUrl matches it', async () => {
    const { provider, requests } = makeProvider();
    await provider.sendAlert({
      ...baseEvent,
      dedupKey: 'click-1',
      deepLinkUrl: 'https://magpie.example/listing/5',
    }, []);
    assert.equal(requests[0].body.click, 'https://magpie.example/listing/5');
  });

  it('falls back to pwaBaseUrl for an external deepLinkUrl', async () => {
    const { provider, requests } = makeProvider();
    await provider.sendAlert({
      ...baseEvent,
      dedupKey: 'click-2',
      deepLinkUrl: 'https://trashnothing.com/item/9',
    }, []);
    assert.equal(requests[0].body.click, PWA_BASE_URL);
  });

  it('keeps a view action on the PWA origin and redacts its text', async () => {
    const { provider, requests } = makeProvider();
    await provider.sendAlert({
      ...baseEvent,
      dedupKey: 'view-1',
      title: 'user@host.com messaged you',
    }, [{ label: 'View', type: 'view', url: 'https://magpie.example/listing/5' }]);
    const body = requests[0].body;
    assert.equal(body.title, '[redacted] messaged you');
    assert.equal(body.actions[0].url, 'https://magpie.example/listing/5');
  });

  it('omits a view action with no pwaBaseUrl configured', async () => {
    const { provider, requests } = makeProvider({ pwaBaseUrl: undefined, mode: 'public-redacted' });
    await provider.sendAlert({
      ...baseEvent,
      dedupKey: 'view-2',
    }, [{ label: 'View', type: 'view', url: 'https://gumtree.com/p/123' }]);
    assert.equal(requests[0].body.actions.length, 0);
    assert.equal(requests[0].body.click, 'https://ntfy.sh');
  });
});

describe('NtfyNotificationProvider http quick actions', () => {
  it('puts the Bearer token in headers and strips the query string', async () => {
    const { provider, requests } = makeProvider();
    await provider.sendAlert({
      ...baseEvent,
      dedupKey: 'http-1',
    }, [
      { label: 'Pay now', type: 'http', url: 'https://magpie.example/pay/9?x=1', bearerToken: 'tok-123' },
      { label: 'View', type: 'view', url: 'https://magpie.example/listing/1' },
    ]);

    const body = requests[0].body;
    const httpAction = body.actions.find((a) => a.action === 'http');
    assert.equal(httpAction.action, 'http');
    assert.equal(httpAction.label, 'Pay now');
    assert.equal(httpAction.method, 'POST');
    assert.equal(httpAction.url, 'https://magpie.example/pay/9');
    assert.ok(!httpAction.url.includes('tok-123'));
    assert.equal(httpAction.headers.Authorization, 'Bearer tok-123');

    const view = body.actions.find((a) => a.action === 'view');
    assert.equal(view.url, 'https://magpie.example/listing/1');
    assert.equal(view.headers, undefined);
  });

  it('rejects http actions that embed the bearer token in the URL', async () => {
    const { provider } = makeProvider();
    await assert.rejects(
      () => provider.sendAlert({
        ...baseEvent,
        dedupKey: 'http-2',
      }, [{ label: 'Pay', type: 'http', url: 'https://example.com/callback?token=tok-123', bearerToken: 'tok-123' }]),
      /bearer token/i,
    );
  });

  it('sends http actions without headers when no bearer token', async () => {
    const { provider, requests } = makeProvider();
    await provider.sendAlert({
      ...baseEvent,
      dedupKey: 'http-3',
    }, [{ label: 'Webhook', type: 'http', url: 'https://magpie.example/hook' }]);
    assert.equal(requests[0].body.actions[0].headers, undefined);
    assert.equal(requests[0].body.actions[0].method, 'POST');
  });
});

describe('NtfyNotificationProvider dedup', () => {
  it('suppresses duplicate dedupKey within TTL', async () => {
    const { provider, requests, setClock } = makeProvider({ dedupTtlMs: 60_000 });
    await provider.sendAlert({ ...baseEvent, dedupKey: 'dup-1' }, []);
    await provider.sendAlert({ ...baseEvent, dedupKey: 'dup-1' }, []);
    assert.equal(requests.length, 1);

    setClock('2026-01-15T12:01:01Z');
    await provider.sendAlert({ ...baseEvent, dedupKey: 'dup-1' }, []);
    assert.equal(requests.length, 2);
  });

  it('allows different dedupKeys concurrently', async () => {
    const { provider, requests } = makeProvider();
    await provider.sendAlert({ ...baseEvent, dedupKey: 'dup-a' }, []);
    await provider.sendAlert({ ...baseEvent, dedupKey: 'dup-b' }, []);
    assert.equal(requests.length, 2);
  });
});

describe('NtfyNotificationProvider quiet hours Europe/London', () => {
  it('suppresses non-urgent alerts in winter GMT quiet hours', async () => {
    const { provider, requests } = makeProvider({ clockIso: '2026-01-15T23:30:00Z' });
    await provider.sendAlert({ ...baseEvent, dedupKey: 'qh-1' }, []);
    assert.equal(requests.length, 0);
  });

  it('is quiet just before 07:00 GMT but not at 07:00', async () => {
    const { provider: p1, requests: r1 } = makeProvider({ clockIso: '2026-01-15T06:59:00Z' });
    await p1.sendAlert({ ...baseEvent, dedupKey: 'qh-2' }, []);
    assert.equal(r1.length, 0);

    const { provider: p2, requests: r2 } = makeProvider({ clockIso: '2026-01-15T07:00:00Z' });
    await p2.sendAlert({ ...baseEvent, dedupKey: 'qh-3' }, []);
    assert.equal(r2.length, 1);
  });

  it('is quiet at 23:00 GMT', async () => {
    const { provider, requests } = makeProvider({ clockIso: '2026-01-15T23:00:00Z' });
    await provider.sendAlert({ ...baseEvent, dedupKey: 'qh-4' }, []);
    assert.equal(requests.length, 0);
  });

  it('sends outside quiet hours in winter', async () => {
    const { provider, requests } = makeProvider({ clockIso: '2026-01-15T10:00:00Z' });
    await provider.sendAlert({ ...baseEvent, dedupKey: 'qh-5' }, []);
    assert.equal(requests.length, 1);
  });

  it('is quiet during BST (23:30 UTC = 00:30 BST)', async () => {
    const { provider, requests } = makeProvider({ clockIso: '2026-07-15T23:30:00Z' });
    await provider.sendAlert({ ...baseEvent, dedupKey: 'qh-6' }, []);
    assert.equal(requests.length, 0);
  });

  it('sends in summer outside quiet hours (BST)', async () => {
    const { provider, requests } = makeProvider({ clockIso: '2026-07-15T10:00:00Z' });
    await provider.sendAlert({ ...baseEvent, dedupKey: 'qh-7' }, []);
    assert.equal(requests.length, 1);
  });

  it('lets urgent alerts through during quiet hours', async () => {
    const { provider, requests } = makeProvider({ clockIso: '2026-01-15T03:00:00Z' });
    await provider.sendAlert({ ...baseEvent, dedupKey: 'qh-8', urgent: true }, []);
    assert.equal(requests.length, 1);
  });

  it('lets pickup_reminder alerts through during quiet hours', async () => {
    const { provider, requests } = makeProvider({ clockIso: '2026-01-15T04:00:00Z' });
    await provider.sendAlert({ ...baseEvent, dedupKey: 'qh-9', category: 'pickup_reminder' }, []);
    assert.equal(requests.length, 1);
  });

  it('still suppresses non-urgent non-pickup alerts at night', async () => {
    const { provider, requests } = makeProvider({ clockIso: '2026-01-15T02:00:00Z' });
    await provider.sendAlert({ ...baseEvent, dedupKey: 'qh-10', category: 'escalation' }, []);
    assert.equal(requests.length, 0);
  });
});

describe('NtfyNotificationProvider HTTP errors', () => {
  it('throws an informative error on non-2xx responses', async () => {
    let calls = 0;
    const fetchImpl = async () => {
      calls += 1;
      return new globalThis.Response('gateway down', { status: 502, statusText: 'Bad Gateway' });
    };
    let now = new Date('2026-01-15T12:00:00Z');
    const provider = new NtfyNotificationProvider({
      topic: TOPIC,
      pwaBaseUrl: PWA_BASE_URL,
      fetchImpl,
      clock: () => now,
    });
    await assert.rejects(
      () => provider.sendAlert({ ...baseEvent, dedupKey: 'err-1' }, []),
      /502/,
    );
    assert.equal(calls, 1);
  });
});
