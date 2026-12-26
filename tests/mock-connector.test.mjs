import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ConnectorError } from '../packages/contracts/dist/index.js';
import {
  createDefaultLondonFixtures,
  MockPlatformConnector,
} from '../plugins/connectors/mock/dist/index.js';

describe('MockPlatformConnector', () => {
  it('should load default London fixtures when listings option is omitted', async () => {
    const connector = new MockPlatformConnector();
    const result = await connector.discoverListings({}, { originOutcode: 'E8', maxTravelMinutes: 40 });
    const defaults = createDefaultLondonFixtures();

    assert.equal(connector.id, 'mock');
    assert.equal(result.listings.length, defaults.length);
    assert.deepEqual(
      result.listings.map((l) => l.externalId),
      ['ldn-t480-1', 'ldn-t480-cracked', 'ldn-t480-paid'],
    );
  });

  it('should return matching default fixture metadata with free, cracked, and paid listings', () => {
    const fixtures = createDefaultLondonFixtures();
    const freeListing = fixtures.find((l) => l.externalId === 'ldn-t480-1');
    const crackedListing = fixtures.find((l) => l.externalId === 'ldn-t480-cracked');
    const paidListing = fixtures.find((l) => l.externalId === 'ldn-t480-paid');

    assert.equal(freeListing?.isFree, true);
    assert.equal(freeListing?.photos.length, 1);
    assert.equal(crackedListing?.isFree, true);
    assert.equal(crackedListing?.approximateLocation, 'SW9');
    assert.equal(paidListing?.isFree, false);
    assert.equal(paidListing?.price, 120);
  });

  it('should report updated health status after setHealthStatus is called', async () => {
    const connector = new MockPlatformConnector({ healthStatus: 'ok' });
    assert.equal((await connector.healthCheck()).status, 'ok');

    connector.setHealthStatus('rate_limited');
    const updated = await connector.healthCheck();
    assert.equal(updated.status, 'rate_limited');
    assert.equal(updated.rateLimitRemaining, 59);
  });

  it('should return true from refreshAuth only when health status is ok', async () => {
    const connector = new MockPlatformConnector({ healthStatus: 'ok' });
    assert.equal(await connector.refreshAuth(), true);

    connector.setHealthStatus('auth_expired');
    assert.equal(await connector.refreshAuth(), false);
  });

  it('should return human-readable auth instructions', () => {
    const connector = new MockPlatformConnector();
    assert.match(connector.getAuthInstructions(), /no authentication/i);
  });

  it('should return listing details for an existing externalId', async () => {
    const connector = new MockPlatformConnector();
    const details = await connector.getListingDetails('ldn-t480-1');

    assert.equal(details.externalId, 'ldn-t480-1');
    assert.equal(details.approximateLocation, 'E8');
  });

  it('should throw ConnectorError LISTING_GONE when listing externalId does not exist', async () => {
    const connector = new MockPlatformConnector();

    await assert.rejects(
      () => connector.getListingDetails('does-not-exist'),
      (err) => err instanceof ConnectorError && err.code === 'LISTING_GONE',
    );
  });

  it('should throw ConnectorError UNSUPPORTED_CAPABILITY when sending on a read-only connector', async () => {
    const connector = new MockPlatformConnector({ id: 'readonly-mock', supportsMessaging: false });

    await assert.rejects(
      () => connector.sendMessage('ldn-t480-1', undefined, 'Hi', 'idem-ro-1'),
      (err) => err instanceof ConnectorError && err.code === 'UNSUPPORTED_CAPABILITY',
    );
    assert.equal(connector.sentMessages.length, 0);
  });

  it('should return cached SendMessageResult without duplicating sentMessages on idempotency key replay', async () => {
    const connector = new MockPlatformConnector();
    const first = await connector.sendMessage('ldn-t480-1', undefined, 'Hello', 'idem-1');
    const replay = await connector.sendMessage('ldn-t480-1', 'other-thread', 'Different text', 'idem-1');

    assert.deepEqual(replay, first);
    assert.equal(first.externalThreadId, 'thread-ldn-t480-1');
    assert.equal(first.externalMessageId, 'msg-1');
    assert.equal(connector.sentMessages.length, 1);
  });

  it('should preserve an explicit threadId when sending a new message', async () => {
    const connector = new MockPlatformConnector();
    const res = await connector.sendMessage('ldn-t480-1', 'custom-thread-42', 'Follow-up', 'idem-2');

    assert.equal(res.externalThreadId, 'custom-thread-42');
    assert.equal(connector.sentMessages[0]?.threadId, 'custom-thread-42');
  });

  it('should return empty updates and mock cursor from pollConversations', async () => {
    const connector = new MockPlatformConnector();
    const polled = await connector.pollConversations('prev-cursor');

    assert.deepEqual(polled, { updates: [], nextCursor: 'mock-poll-1' });
  });
});
