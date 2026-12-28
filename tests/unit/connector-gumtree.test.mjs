import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ConnectorError } from '../../packages/contracts/dist/index.js';
import { GumtreeConnector, parseGumtreeSearchHtml } from '../../plugins/connectors/gumtree/dist/index.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const FIXTURE = readFileSync(join(__dirname, '..', 'fixtures', 'gumtree-london-sample.html'), 'utf8');
const CLOCK_ISO = '2026-12-25T10:00:00.000Z';
const clock = () => new Date(CLOCK_ISO);

function makeItem(overrides = {}) {
  return {
    id: 'item-1',
    rawPrompt: 'Free desk',
    title: 'Desk',
    category: 'Furniture',
    inclusionKeywords: [],
    strongKeywords: [],
    createdAt: CLOCK_ISO,
    updatedAt: CLOCK_ISO,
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

describe('GumtreeConnector identity and capabilities', () => {
  it('defaults id to gumtree', () => {
    const c = new GumtreeConnector();
    assert.equal(c.id, 'gumtree');
  });

  it('declares read-only search-only capabilities', () => {
    const c = new GumtreeConnector();
    const cap = c.capabilities;
    assert.equal(cap.supportsSearch, true);
    assert.equal(cap.supportsStreaming, false);
    assert.equal(cap.supportsMessaging, false);
    assert.equal(cap.messagingTransport, 'none');
    assert.equal(cap.supportsImageFetch, true);
    assert.equal(cap.supportsThreadPolling, false);
  });

  it('refreshAuth returns false (unauthenticated)', async () => {
    const c = new GumtreeConnector();
    assert.equal(await c.refreshAuth(), false);
  });

  it('sendMessage throws UNSUPPORTED_CAPABILITY', async () => {
    const c = new GumtreeConnector();
    await assert.rejects(
      () => c.sendMessage('ext-1', undefined, 'hi', 'idem-1'),
      (err) => err instanceof ConnectorError && err.code === 'UNSUPPORTED_CAPABILITY',
    );
  });

  it('pollConversations returns empty updates', async () => {
    const c = new GumtreeConnector();
    assert.deepEqual(await c.pollConversations(), { updates: [] });
  });

  it('getAuthInstructions returns operator instructions', () => {
    const c = new GumtreeConnector();
    const instr = c.getAuthInstructions();
    assert.ok(typeof instr === 'string' && instr.length > 0);
    assert.match(instr, /gumtree.com\/freebies\/london/i);
    assert.match(instr, /not supported/i);
  });
});

describe('parseGumtreeSearchHtml fixture parsing', () => {
  it('parses four listings from the London freebies fixture', () => {
    const listings = parseGumtreeSearchHtml(FIXTURE, { clock });
    assert.equal(listings.length, 4);

    const first = listings[0];
    assert.equal(first.externalId, '1510950290');
    assert.equal(first.url, 'https://www.gumtree.com/p/freebies/wooden-pallets-collection-/1510950290');
    assert.equal(first.title, 'Wooden Pallets (collection)');
    assert.equal(first.description, 'Sturdy wooden pallets, good for projects. Collection from Hackney E8.');
    assert.deepEqual(first.photos, ['https://cdn.gumtree.com/pallets.jpg']);
    assert.equal(first.approximateLocation, 'Hackney, E8');
    assert.equal(first.locationPrecision, 'outcode');
    assert.equal(first.price, 0);
    assert.equal(first.isFree, true);
    assert.equal(first.postedAt, '2026-12-25T08:00:00.000Z');
    assert.equal(first.status, 'available');

    const second = listings[1];
    assert.equal(second.externalId, '1806019787');
    assert.equal(second.title, 'Vispring king size mattress');
    assert.equal(second.approximateLocation, 'Brixton, SW9');
    assert.equal(second.locationPrecision, 'outcode');
    assert.equal(second.postedAt, '2026-12-25T09:45:00.000Z');

    const third = listings[2];
    assert.equal(third.title, 'Pine desk & 4 drawers');
    assert.equal(third.approximateLocation, 'Camden, NW1');
    assert.equal(third.locationPrecision, 'outcode');
    assert.equal(third.price, 50);
    assert.equal(third.isFree, false);
    assert.equal(third.postedAt, '2026-12-24T10:00:00.000Z');

    const fourth = listings[3];
    assert.equal(fourth.externalId, '1122334455');
    assert.equal(fourth.title, 'Solid Wood Table - Free for Restoration');
    assert.equal(fourth.approximateLocation, '');
    assert.equal(fourth.locationPrecision, 'unknown');
    assert.equal(fourth.price, 0);
    assert.equal(fourth.isFree, true);
    assert.deepEqual(fourth.photos, ['https://cdn.gumtree.com/table.jpg']);
    assert.equal(fourth.postedAt, '2026-12-22T10:00:00.000Z');
  });

  it('unescapes HTML entities in titles', () => {
    const listings = parseGumtreeSearchHtml(FIXTURE, { clock });
    assert.equal(listings[2].title, 'Pine desk & 4 drawers');
  });

  it('prefers src over data-src for photos', () => {
    const listings = parseGumtreeSearchHtml(FIXTURE, { clock });
    assert.deepEqual(listings[0].photos, ['https://cdn.gumtree.com/pallets.jpg']);
    assert.deepEqual(listings[1].photos, ['https://cdn.gumtree.com/mattress.jpg']);
  });
});

describe('parseGumtreeSearchHtml challenge and drift detection', () => {
  for (const marker of ['cf-turnstile', 'Just a moment...', 'Attention Required! | Cloudflare', 'challenges.cloudflare.com', 'Verify you are human']) {
    it(`throws CHALLENGE_REQUIRED when HTML contains ${marker}`, () => {
      assert.throws(
        () => parseGumtreeSearchHtml(`<html><body>${marker}</body></html>`, { clock }),
        (err) => err instanceof ConnectorError && err.code === 'CHALLENGE_REQUIRED',
      );
    });
  }

  it('returns empty listings for an explicit 0 results page', () => {
    const listings = parseGumtreeSearchHtml('<html><body>No results found - 0 results</body></html>', { clock });
    assert.deepEqual(listings, []);
  });

  it('throws SCHEMA_DRIFT for a non-empty 200 page with zero cards', () => {
    assert.throws(
      () => parseGumtreeSearchHtml('<html><body><p>Something changed</p></body></html>', { clock }),
      (err) => err instanceof ConnectorError && err.code === 'SCHEMA_DRIFT',
    );
  });

  it('throws SCHEMA_DRIFT when cards are absent and page is not a 0 results page', () => {
    assert.throws(
      () => parseGumtreeSearchHtml('<html><body><div class="other">content</div></body></html>', { clock }),
      (err) => err instanceof ConnectorError && err.code === 'SCHEMA_DRIFT',
    );
  });

  it('parses relative postedAt against the injected clock', () => {
    const listings = parseGumtreeSearchHtml(
      '<article data-q="search-result"><a href="/p/x/1"><h2>T</h2></a><time>2 hours ago</time></article>' +
        '<article data-q="search-result"><a href="/p/x/2"><h2>T2</h2></a><time>15 mins ago</time></article>' +
        '<article data-q="search-result"><a href="/p/x/3"><h2>T3</h2></a><time>Yesterday</time></article>',
      { clock },
    );
    assert.equal(listings[0].postedAt, '2026-12-25T08:00:00.000Z');
    assert.equal(listings[1].postedAt, '2026-12-25T09:45:00.000Z');
    assert.equal(listings[2].postedAt, '2026-12-24T10:00:00.000Z');
  });

  it('price guard marks explicit non-zero price as not free', () => {
    const listings = parseGumtreeSearchHtml(
      '<article data-q="search-result"><a href="/p/x/1"><h2>Paid item</h2></a><span class="listing-price">£50</span></article>',
      { clock },
    );
    assert.equal(listings[0].price, 50);
    assert.equal(listings[0].isFree, false);
  });
});

describe('GumtreeConnector discoverListings', () => {
  it('builds the freebies URL with q and returns parsed listings', async () => {
    const { fetchImpl, requests } = fetchQueue({ status: 200, body: FIXTURE });
    const c = new GumtreeConnector({ fetchImpl, clock });
    const result = await c.discoverListings({ ...makeItem(), strongKeywords: ['mattress'] }, makeLocation());
    const url = urlOf(requests[0]);
    assert.equal(url.pathname, '/freebies/london');
    assert.equal(url.searchParams.get('q'), 'mattress');
    assert.equal(requests[0].method, 'GET');
    assert.equal(result.listings.length, 4);
    assert.equal(result.nextCursor, undefined);
    assert.equal(result.listings[0].externalId, '1510950290');
  });

  it('omits q when there are no keywords or title', async () => {
    const { fetchImpl, requests } = fetchQueue({ status: 200, body: FIXTURE });
    const c = new GumtreeConnector({ fetchImpl, clock });
    await c.discoverListings({ ...makeItem(), strongKeywords: [], inclusionKeywords: [], title: '' }, makeLocation());
    assert.equal(urlOf(requests[0]).searchParams.get('q'), null);
  });

  it('throws CHALLENGE_REQUIRED on HTTP 403', async () => {
    const { fetchImpl } = fetchQueue({ status: 403, body: 'forbidden' });
    const c = new GumtreeConnector({ fetchImpl });
    await assert.rejects(
      () => c.discoverListings(makeItem(), makeLocation()),
      (err) => err instanceof ConnectorError && err.code === 'CHALLENGE_REQUIRED',
    );
  });

  it('throws CHALLENGE_REQUIRED when a 200 page contains challenge markers', async () => {
    const { fetchImpl } = fetchQueue({ status: 200, body: '<html>Just a moment...</html>' });
    const c = new GumtreeConnector({ fetchImpl });
    await assert.rejects(
      () => c.discoverListings(makeItem(), makeLocation()),
      (err) => err instanceof ConnectorError && err.code === 'CHALLENGE_REQUIRED',
    );
  });

  it('throws RATE_LIMITED on HTTP 429', async () => {
    const { fetchImpl } = fetchQueue({ status: 429, body: 'rate limited' });
    const c = new GumtreeConnector({ fetchImpl });
    await assert.rejects(
      () => c.discoverListings(makeItem(), makeLocation()),
      (err) => err instanceof ConnectorError && err.code === 'RATE_LIMITED',
    );
  });

  it('throws TRANSIENT_NETWORK on HTTP 500 and network failure', async () => {
    const { fetchImpl } = fetchQueue({ status: 500, body: 'boom' });
    const c = new GumtreeConnector({ fetchImpl });
    await assert.rejects(
      () => c.discoverListings(makeItem(), makeLocation()),
      (err) => err instanceof ConnectorError && err.code === 'TRANSIENT_NETWORK',
    );

    const fetchFails = async () => {
      throw new TypeError('failed to fetch');
    };
    const c2 = new GumtreeConnector({ fetchImpl: fetchFails });
    await assert.rejects(
      () => c2.discoverListings(makeItem(), makeLocation()),
      (err) => err instanceof ConnectorError && err.code === 'TRANSIENT_NETWORK',
    );
  });

  it('throws SCHEMA_DRIFT propagates from parseGumtreeSearchHtml', async () => {
    const { fetchImpl } = fetchQueue({ status: 200, body: '<html><body>drifted</body></html>' });
    const c = new GumtreeConnector({ fetchImpl });
    await assert.rejects(
      () => c.discoverListings(makeItem(), makeLocation()),
      (err) => err instanceof ConnectorError && err.code === 'SCHEMA_DRIFT',
    );
  });
});

describe('GumtreeConnector getListingDetails', () => {
  it('maps a details page to a RawListing', async () => {
    const detailsHtml = `<html><body>
      <h1>Wooden Pallets (collection)</h1>
      <div class="listing-description">Sturdy wooden pallets. Collection from Hackney E8.</div>
      <img class="listing-image" src="https://cdn.gumtree.com/pallets.jpg" />
      <span class="listing-location">Hackney, E8</span>
    </body></html>`;
    const { fetchImpl, requests } = fetchQueue({ status: 200, body: detailsHtml });
    const c = new GumtreeConnector({ fetchImpl, clock });
    const details = await c.getListingDetails('1510950290');
    assert.equal(details.externalId, '1510950290');
    assert.equal(details.url, 'https://www.gumtree.com/p/1510950290');
    assert.equal(details.title, 'Wooden Pallets (collection)');
    assert.equal(details.description, 'Sturdy wooden pallets. Collection from Hackney E8.');
    assert.deepEqual(details.photos, ['https://cdn.gumtree.com/pallets.jpg']);
    assert.equal(details.approximateLocation, 'Hackney, E8');
    assert.equal(details.locationPrecision, 'outcode');
    assert.equal(details.price, 0);
    assert.equal(details.isFree, true);
    assert.equal(details.status, 'available');
    assert.equal(urlOf(requests[0]).pathname, '/p/1510950290');
  });

  for (const status of [404, 410]) {
    it(`throws LISTING_GONE on HTTP ${status}`, async () => {
      const { fetchImpl } = fetchQueue({ status, body: 'gone' });
      const c = new GumtreeConnector({ fetchImpl });
      await assert.rejects(
        () => c.getListingDetails('dead'),
        (err) => err instanceof ConnectorError && err.code === 'LISTING_GONE',
      );
    });
  }

  it('throws CHALLENGE_REQUIRED on HTTP 403 for details', async () => {
    const { fetchImpl } = fetchQueue({ status: 403, body: 'forbidden' });
    const c = new GumtreeConnector({ fetchImpl });
    await assert.rejects(
      () => c.getListingDetails('dead'),
      (err) => err instanceof ConnectorError && err.code === 'CHALLENGE_REQUIRED',
    );
  });

  it('throws CHALLENGE_REQUIRED when a 200 details page contains challenge markers', async () => {
    const { fetchImpl } = fetchQueue({ status: 200, body: '<html>Attention Required! | Cloudflare</html>' });
    const c = new GumtreeConnector({ fetchImpl });
    await assert.rejects(
      () => c.getListingDetails('dead'),
      (err) => err instanceof ConnectorError && err.code === 'CHALLENGE_REQUIRED',
    );
  });
});

describe('GumtreeConnector healthCheck', () => {
  it('returns ok on a clean 200 page', async () => {
    const { fetchImpl } = fetchQueue({ status: 200, body: FIXTURE });
    const c = new GumtreeConnector({ fetchImpl });
    assert.equal((await c.healthCheck()).status, 'ok');
  });

  it('returns challenge_required on 403', async () => {
    const { fetchImpl } = fetchQueue({ status: 403, body: 'forbidden' });
    const c = new GumtreeConnector({ fetchImpl });
    assert.equal((await c.healthCheck()).status, 'challenge_required');
  });

  it('returns challenge_required when a 200 page has challenge markers', async () => {
    const { fetchImpl } = fetchQueue({ status: 200, body: '<html>Just a moment...</html>' });
    const c = new GumtreeConnector({ fetchImpl });
    assert.equal((await c.healthCheck()).status, 'challenge_required');
  });

  it('returns rate_limited on 429', async () => {
    const { fetchImpl } = fetchQueue({ status: 429, body: 'rate limited' });
    const c = new GumtreeConnector({ fetchImpl });
    assert.equal((await c.healthCheck()).status, 'rate_limited');
  });

  it('returns degraded on 500', async () => {
    const { fetchImpl } = fetchQueue({ status: 500, body: 'boom' });
    const c = new GumtreeConnector({ fetchImpl });
    assert.equal((await c.healthCheck()).status, 'degraded');
  });

  it('returns degraded on network failure', async () => {
    const fetchImpl = async () => {
      throw new TypeError('down');
    };
    const c = new GumtreeConnector({ fetchImpl });
    assert.equal((await c.healthCheck()).status, 'degraded');
  });
});

describe('GumtreeConnector auth metadata and date/price branches', () => {
  it('returns false from refreshAuth and actionable getAuthInstructions', async () => {
    const connector = new GumtreeConnector({ fetchImpl: async () => ({ ok: true, status: 200, text: async () => '' }) });
    assert.equal(await connector.refreshAuth(), false);
    assert.match(connector.getAuthInstructions(), /unauthenticated/i);
  });

  it('parses non-free prices, ISO timestamps, relative hours/days/yesterday/today, and non-http images', () => {
    const fixedNow = () => new Date('2026-12-28T12:00:00.000Z');
    const html = `<html><body>
      <article data-q="search-result">
        <a href="/p/freebies/paid-item/9001"><h2>Paid item</h2></a>
        <div class="listing-price">£25</div>
        <div class="listing-location">Clapham SW4</div>
        <div class="listing-posted-date">2026-12-27T10:30:00Z</div>
        <img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" />
      </article>
      <article data-q="search-result">
        <a href="/p/freebies/hours-item/9002"><h2>Hours item</h2></a>
        <div class="listing-posted-date">3 hours ago</div>
      </article>
      <article data-q="search-result">
        <a href="/p/freebies/days-item/9003"><h2>Days item</h2></a>
        <div class="listing-posted-date">2 days ago</div>
      </article>
      <article data-q="search-result">
        <a href="/p/freebies/yesterday-item/9004"><h2>Yesterday item</h2></a>
        <div class="listing-posted-date">yesterday</div>
      </article>
      <article data-q="search-result">
        <a href="/p/freebies/today-item/9005"><h2>Today item</h2></a>
        <div class="listing-posted-date">today</div>
      </article>
    </body></html>`;
    const listings = parseGumtreeSearchHtml(html, { clock: fixedNow });
    assert.equal(listings.length, 5);
    assert.equal(listings[0].price, 25);
    assert.equal(listings[0].isFree, false);
    assert.deepEqual(listings[0].photos, []);
    assert.equal(listings[0].postedAt, '2026-12-27T10:30:00.000Z');
    assert.equal(listings[1].postedAt, '2026-12-28T09:00:00.000Z');
    assert.equal(listings[2].postedAt, '2026-12-26T12:00:00.000Z');
    assert.equal(listings[3].postedAt, '2026-12-27T12:00:00.000Z');
    assert.equal(listings[4].postedAt, '2026-12-28T12:00:00.000Z');
  });
});
