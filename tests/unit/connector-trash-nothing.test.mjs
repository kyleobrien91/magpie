import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ConnectorError } from '../../packages/contracts/dist/index.js';
import { TrashNothingConnector } from '../../plugins/connectors/trash-nothing/dist/index.js';

const NOW = '2026-12-25T10:00:00.000Z';

function makeItem(overrides = {}) {
  return {
    id: 'item-1',
    rawPrompt: 'Free ThinkPad',
    title: 'ThinkPad',
    category: 'Electronics',
    inclusionKeywords: [],
    strongKeywords: [],
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function makeLocation(overrides = {}) {
  return { originOutcode: 'E8', maxTravelMinutes: 20, ...overrides };
}

function fetchQueue(entries) {
  const requests = [];
  let index = 0;
  const fetchImpl = async (input, init) => {
    requests.push({ url: String(input), method: init && init.method });
    let entry = entries;
    if (Array.isArray(entries)) {
      entry = entries[Math.min(index++, entries.length - 1)];
    }
    if (typeof entry === 'function') {
      return entry(input, init);
    }
    const { status = 200, statusText = 'OK', body } = entry;
    return new globalThis.Response(
      typeof body === 'string' ? body : JSON.stringify(body),
      { status, statusText },
    );
  };
  return { fetchImpl, requests };
}

function urlOf(request) {
  return new URL(request.url);
}

describe('TrashNothingConnector identity and capabilities', () => {
  it('defaults id to trash-nothing', () => {
    const c = new TrashNothingConnector({ apiKey: 'k' });
    assert.equal(c.id, 'trash-nothing');
  });

  it('accepts a custom id', () => {
    const c = new TrashNothingConnector({ id: 'tn-custom', apiKey: 'k' });
    assert.equal(c.id, 'tn-custom');
  });

  it('declares read-only search-only capabilities', () => {
    const c = new TrashNothingConnector({ apiKey: 'k' });
    const cap = c.capabilities;
    assert.equal(cap.supportsSearch, true);
    assert.equal(cap.supportsStreaming, false);
    assert.equal(cap.supportsMessaging, false);
    assert.equal(cap.messagingTransport, 'none');
    assert.equal(cap.supportsImageFetch, true);
    assert.equal(cap.supportsThreadPolling, false);
    assert.equal(cap.rateLimitPolicy.maxRequestsPerWindow, 60);
    assert.equal(cap.rateLimitPolicy.windowSeconds, 60);
    assert.equal(cap.rateLimitPolicy.minPollIntervalSeconds, 0);
  });

  it('refreshAuth returns false (API key / unauthenticated)', async () => {
    const c = new TrashNothingConnector({ apiKey: 'k' });
    assert.equal(await c.refreshAuth(), false);
  });

  it('sendMessage throws UNSUPPORTED_CAPABILITY', async () => {
    const c = new TrashNothingConnector({ apiKey: 'k' });
    await assert.rejects(
      () => c.sendMessage('ext-1', undefined, 'hi', 'idem-1'),
      (err) => err instanceof ConnectorError && err.code === 'UNSUPPORTED_CAPABILITY',
    );
  });

  it('pollConversations returns empty updates', async () => {
    const c = new TrashNothingConnector({ apiKey: 'k' });
    const result = await c.pollConversations('cursor');
    assert.deepEqual(result, { updates: [] });
  });

  it('getAuthInstructions returns operator instructions', () => {
    const c = new TrashNothingConnector({ apiKey: 'k' });
    const instr = c.getAuthInstructions();
    assert.ok(typeof instr === 'string' && instr.length > 0);
    assert.match(instr, /api key/i);
    assert.match(instr, /read-only/i);
  });
});

describe('TrashNothingConnector discoverListings request building', () => {
  it('sends api_key, types, sources, latitude, longitude, radius, per_page', async () => {
    const { fetchImpl, requests } = fetchQueue({ status: 200, body: { posts: [] } });
    const c = new TrashNothingConnector({ apiKey: 'key-1', fetchImpl });
    await c.discoverListings(makeItem(), makeLocation());
    const url = urlOf(requests[0]);
    assert.equal(url.pathname, '/api/v1.4/posts/search');
    assert.equal(url.searchParams.get('api_key'), 'key-1');
    assert.equal(url.searchParams.get('types'), 'offer');
    assert.equal(url.searchParams.get('sources'), 'trashnothing,open_archive_groups');
    assert.equal(url.searchParams.get('latitude'), '51.545');
    assert.equal(url.searchParams.get('longitude'), '-0.055');
    assert.equal(url.searchParams.get('radius'), '7000');
    assert.equal(url.searchParams.get('per_page'), '25');
    assert.equal(url.searchParams.get('search'), 'ThinkPad');
    assert.equal(url.searchParams.get('date_min'), null);
  });

  it('derives radius from maxTravelMinutes with min/max clamping', async () => {
    const { fetchImpl, requests } = fetchQueue(async (_input) => {
      return new globalThis.Response(JSON.stringify({ posts: [] }), { status: 200 });
    });
    const c = new TrashNothingConnector({ apiKey: 'k', fetchImpl });
    await c.discoverListings(makeItem(), { originOutcode: 'E8', maxTravelMinutes: 0 });
    assert.equal(urlOf(requests[0]).searchParams.get('radius'), '5000');
    await c.discoverListings(makeItem(), { originOutcode: 'E8', maxTravelMinutes: 120 });
    assert.equal(urlOf(requests[1]).searchParams.get('radius'), '40000');
    await c.discoverListings(makeItem(), { originOutcode: 'E8', maxTravelMinutes: 30 });
    assert.equal(urlOf(requests[2]).searchParams.get('radius'), '10500');
  });

  it('picks search term strongKeywords > inclusionKeywords > title, omits when empty', async () => {
    const searches = [];
    const { fetchImpl } = fetchQueue(async (input) => {
      searches.push(urlOf({ url: String(input) }).searchParams.get('search'));
      return new globalThis.Response(JSON.stringify({ posts: [] }), { status: 200 });
    });
    const c = new TrashNothingConnector({ apiKey: 'k', fetchImpl });
    await c.discoverListings({ ...makeItem(), strongKeywords: ['strong'] }, makeLocation());
    await c.discoverListings({ ...makeItem(), strongKeywords: [], inclusionKeywords: ['incl'] }, makeLocation());
    await c.discoverListings({ ...makeItem(), strongKeywords: [], inclusionKeywords: [], title: 'Thing' }, makeLocation());
    await c.discoverListings({ ...makeItem(), strongKeywords: [], inclusionKeywords: [], title: '' }, makeLocation());
    assert.deepEqual(searches, ['strong', 'incl', 'Thing', null]);
  });

  it('passes sinceCursor as date_min', async () => {
    const { fetchImpl, requests } = fetchQueue({ status: 200, body: { posts: [] } });
    const c = new TrashNothingConnector({ apiKey: 'k', fetchImpl });
    await c.discoverListings(makeItem(), makeLocation(), '2026-12-20T00:00:00Z');
    assert.equal(urlOf(requests[0]).searchParams.get('date_min'), '2026-12-20T00:00:00Z');
  });

  it('uses resolveOriginCoords, built-in centroid, then central London fallback', async () => {
    const { fetchImpl, requests } = fetchQueue({ status: 200, body: { posts: [] } });
    const c = new TrashNothingConnector({
      apiKey: 'k',
      fetchImpl,
      resolveOriginCoords: (outcode) => (outcode === 'E8' ? { lat: 51.545, lon: -0.055 } : undefined),
    });
    await c.discoverListings(makeItem(), { originOutcode: 'E8', maxTravelMinutes: 10 });
    assert.equal(urlOf(requests[0]).searchParams.get('latitude'), '51.545');
    await c.discoverListings(makeItem(), { originOutcode: 'N1', maxTravelMinutes: 10 });
    const n1Lat = urlOf(requests[1]).searchParams.get('latitude');
    assert.notEqual(n1Lat, '51.545');
    assert.notEqual(n1Lat, '51.5074');
    await c.discoverListings(makeItem(), { originOutcode: 'ZZ9', maxTravelMinutes: 10 });
    assert.equal(urlOf(requests[2]).searchParams.get('latitude'), '51.5074');
    assert.equal(urlOf(requests[2]).searchParams.get('longitude'), '-0.1278');
  });
});

describe('TrashNothingConnector post mapping', () => {
  it('maps a post with exact coordinates to a RawListing', async () => {
    const { fetchImpl } = fetchQueue({
      status: 200,
      body: {
        posts: [
          {
            post_id: 42,
            url: 'https://trashnothing.com/beta/post/42',
            title: 'Free laptop',
            content: 'Collection from Hackney E8.',
            latitude: 51.545,
            longitude: -0.055,
            date: '2026-12-25T09:00:00Z',
            outcome: 'available',
            photos: [{ url: 'https://cdn.example/photo.jpg' }, 'https://cdn.example/thumb.jpg', 'not-a-url', 'ftp://bad.example/x'],
            giverHandle: 'alice',
          },
        ],
      },
    });
    const c = new TrashNothingConnector({ apiKey: 'k', fetchImpl });
    const result = await c.discoverListings(makeItem(), makeLocation());
    assert.equal(result.listings.length, 1);
    assert.equal(result.nextCursor, '2026-12-25T09:00:00.000Z');
    const l = result.listings[0];
    assert.equal(l.externalId, '42');
    assert.equal(l.url, 'https://trashnothing.com/beta/post/42');
    assert.equal(l.title, 'Free laptop');
    assert.equal(l.description, 'Collection from Hackney E8.');
    assert.equal(l.price, 0);
    assert.equal(l.isFree, true);
    assert.deepEqual(l.photos, ['https://cdn.example/photo.jpg', 'https://cdn.example/thumb.jpg']);
    assert.equal(l.approximateLocation, 'E8');
    assert.equal(l.locationPrecision, 'exact');
    assert.equal(l.latitude, 51.545);
    assert.equal(l.longitude, -0.055);
    assert.equal(l.postedAt, '2026-12-25T09:00:00.000Z');
    assert.equal(l.giverHandle, 'alice');
    assert.equal(l.status, 'available');
  });

  it('returns empty listings and undefined cursor when no posts', async () => {
    const { fetchImpl } = fetchQueue({ status: 200, body: { posts: [] } });
    const c = new TrashNothingConnector({ apiKey: 'k', fetchImpl });
    const result = await c.discoverListings(makeItem(), makeLocation());
    assert.deepEqual(result.listings, []);
    assert.equal(result.nextCursor, undefined);
  });

  it('falls back title to subject and content to description', async () => {
    const { fetchImpl } = fetchQueue({
      status: 200,
      body: { posts: [{ post_id: '7', subject: 'Subj title', description: 'Desc text', photos: [] }] },
    });
    const c = new TrashNothingConnector({ apiKey: 'k', fetchImpl });
    const result = await c.discoverListings(makeItem(), makeLocation());
    assert.equal(result.listings[0].title, 'Subj title');
    assert.equal(result.listings[0].description, 'Desc text');
    assert.equal(result.listings[0].externalId, '7');
  });

  it('defaults description to empty string and url to beta/post fallback', async () => {
    const { fetchImpl } = fetchQueue({ status: 200, body: { posts: [{ post_id: 9, title: 'T' }] } });
    const c = new TrashNothingConnector({ apiKey: 'k', fetchImpl });
    const result = await c.discoverListings(makeItem(), makeLocation());
    assert.equal(result.listings[0].description, '');
    assert.equal(result.listings[0].url, 'https://trashnothing.com/beta/post/9');
  });

  it('detects outcode location precision from text when no coordinates', async () => {
    const { fetchImpl } = fetchQueue({
      status: 200,
      body: { posts: [{ post_id: 1, title: 'Free desk', content: 'Collect in N1 5AA please', photos: [] }] },
    });
    const c = new TrashNothingConnector({ apiKey: 'k', fetchImpl });
    const result = await c.discoverListings(makeItem(), makeLocation());
    assert.equal(result.listings[0].locationPrecision, 'outcode');
    assert.equal(result.listings[0].approximateLocation, 'N1');
    assert.equal(result.listings[0].latitude, undefined);
  });

  it('defaults to unknown location precision without coords or outcode', async () => {
    const { fetchImpl } = fetchQueue({
      status: 200,
      body: { posts: [{ post_id: 1, title: 'Free item', content: 'Just a thing', photos: [] }] },
    });
    const c = new TrashNothingConnector({ apiKey: 'k', fetchImpl });
    const result = await c.discoverListings(makeItem(), makeLocation());
    assert.equal(result.listings[0].locationPrecision, 'unknown');
    assert.equal(result.listings[0].approximateLocation, '');
  });

  it('maps outcome values to status', async () => {
    const cases = [
      { outcome: 'taken', status: 'taken' },
      { outcome: 'promised', status: 'pending' },
      { outcome: 'withdrawn', status: 'removed' },
      { outcome: 'available', status: 'available' },
      { outcome: 'closed', status: 'available' },
      { outcome: undefined, status: 'available' },
    ];
    for (const { outcome, status } of cases) {
      const { fetchImpl } = fetchQueue({ status: 200, body: { posts: [{ post_id: 1, outcome }] } });
      const c = new TrashNothingConnector({ apiKey: 'k', fetchImpl });
      const result = await c.discoverListings(makeItem(), makeLocation());
      assert.equal(result.listings[0].status, status, `outcome ${outcome}`);
    }
  });
});

describe('TrashNothingConnector error mapping', () => {
  const location = makeLocation();

  for (const status of [401, 403]) {
    it(`throws AUTH_EXPIRED on HTTP ${status}`, async () => {
      const { fetchImpl } = fetchQueue({ status, body: 'unauthorized' });
      const c = new TrashNothingConnector({ apiKey: 'k', fetchImpl });
      await assert.rejects(
        () => c.discoverListings(makeItem(), location),
        (err) => err instanceof ConnectorError && err.code === 'AUTH_EXPIRED',
      );
    });
  }

  it('throws RATE_LIMITED on HTTP 429', async () => {
    const { fetchImpl } = fetchQueue({ status: 429, body: 'rate limited' });
    const c = new TrashNothingConnector({ apiKey: 'k', fetchImpl });
    await assert.rejects(
      () => c.discoverListings(makeItem(), location),
      (err) => err instanceof ConnectorError && err.code === 'RATE_LIMITED',
    );
  });

  it('throws TRANSIENT_NETWORK on HTTP 500', async () => {
    const { fetchImpl } = fetchQueue({ status: 500, body: 'boom' });
    const c = new TrashNothingConnector({ apiKey: 'k', fetchImpl });
    await assert.rejects(
      () => c.discoverListings(makeItem(), location),
      (err) => err instanceof ConnectorError && err.code === 'TRANSIENT_NETWORK',
    );
  });

  it('throws TRANSIENT_NETWORK on network failure', async () => {
    const fetchImpl = async () => {
      throw new TypeError('failed to fetch');
    };
    const c = new TrashNothingConnector({ apiKey: 'k', fetchImpl });
    await assert.rejects(
      () => c.discoverListings(makeItem(), location),
      (err) => err instanceof ConnectorError && err.code === 'TRANSIENT_NETWORK',
    );
  });

  it('throws LISTING_GONE on 404 for getListingDetails', async () => {
    const { fetchImpl } = fetchQueue({ status: 404, body: 'not found' });
    const c = new TrashNothingConnector({ apiKey: 'k', fetchImpl });
    await assert.rejects(
      () => c.getListingDetails('nope'),
      (err) => err instanceof ConnectorError && err.code === 'LISTING_GONE',
    );
  });
});

describe('TrashNothingConnector getListingDetails', () => {
  it('maps a single post from the details endpoint', async () => {
    const { fetchImpl, requests } = fetchQueue({
      status: 200,
      body: { post_id: 9, title: 'Detail item', content: 'detail desc', latitude: 51.5, longitude: -0.1, photos: [], date: '2026-01-01T00:00:00Z', outcome: 'promised' },
    });
    const c = new TrashNothingConnector({ apiKey: 'k', fetchImpl });
    const l = await c.getListingDetails('9');
    assert.equal(l.externalId, '9');
    assert.equal(l.title, 'Detail item');
    assert.equal(l.description, 'detail desc');
    assert.equal(l.price, 0);
    assert.equal(l.isFree, true);
    assert.equal(l.locationPrecision, 'exact');
    assert.equal(l.latitude, 51.5);
    assert.equal(l.longitude, -0.1);
    assert.equal(l.postedAt, '2026-01-01T00:00:00.000Z');
    assert.equal(l.status, 'pending');
    const url = urlOf(requests[0]);
    assert.equal(url.pathname, '/api/v1.4/posts/9');
    assert.equal(url.searchParams.get('api_key'), 'k');
  });
});

describe('TrashNothingConnector healthCheck', () => {
  it('returns ok on a successful search', async () => {
    const { fetchImpl } = fetchQueue({ status: 200, body: { posts: [] } });
    const c = new TrashNothingConnector({ apiKey: 'k', fetchImpl });
    const h = await c.healthCheck();
    assert.equal(h.status, 'ok');
    assert.ok(h.lastSyncAt);
  });

  it('returns auth_expired on 401', async () => {
    const { fetchImpl } = fetchQueue({ status: 401 });
    const c = new TrashNothingConnector({ apiKey: 'k', fetchImpl });
    assert.equal((await c.healthCheck()).status, 'auth_expired');
  });

  it('returns rate_limited on 429', async () => {
    const { fetchImpl } = fetchQueue({ status: 429 });
    const c = new TrashNothingConnector({ apiKey: 'k', fetchImpl });
    assert.equal((await c.healthCheck()).status, 'rate_limited');
  });

  it('returns degraded on 500', async () => {
    const { fetchImpl } = fetchQueue({ status: 500 });
    const c = new TrashNothingConnector({ apiKey: 'k', fetchImpl });
    assert.equal((await c.healthCheck()).status, 'degraded');
  });

  it('returns degraded on network failure', async () => {
    const fetchImpl = async () => {
      throw new TypeError('down');
    };
    const c = new TrashNothingConnector({ apiKey: 'k', fetchImpl });
    assert.equal((await c.healthCheck()).status, 'degraded');
  });
});
