import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';

import {
  ActionTokenService,
  AIProviderRouter,
  createMagpieServer,
  MagpieOrchestrator,
  QuotaGovernor,
  SqliteStorageProvider,
} from '../../packages/core/dist/index.js';
import { MockAIProvider } from '../../plugins/ai/mock/dist/index.js';
import { MockPlatformConnector } from '../../plugins/connectors/mock/dist/index.js';
import { makeBaseConfig, makeUserProfile } from '../helpers/fixtures.mjs';

describe('PWA static serving (single-origin http-server)', () => {
  let tmpDir;
  let staticDir;
  let storage;
  let orchestrator;
  let server;
  let baseUrl;

  before(async () => {
    tmpDir = mkdtempSync(join(tmpdir(), 'magpie-pwa-test-'));
    staticDir = join(tmpDir, 'web');
    mkdirSync(staticDir, { recursive: true });

    // The Vite build output is served single-origin; index.html links the manifest.
    writeFileSync(
      join(staticDir, 'index.html'),
      '<!doctype html><html><head><link rel="manifest" href="/manifest.webmanifest"></head><body>Magpie PWA</body></html>',
    );
    writeFileSync(
      join(staticDir, 'manifest.webmanifest'),
      JSON.stringify({
        name: 'Magpie',
        short_name: 'Magpie',
        start_url: '/',
        display: 'standalone',
        theme_color: '#0f172a',
        background_color: '#0f172a',
        description: 'London £0 free-item discovery & pickup coordinator',
      }),
    );

    storage = new SqliteStorageProvider(join(tmpDir, 'magpie.db'));
    const config = makeBaseConfig();
    const quotaGovernor = new QuotaGovernor(storage, 0.85);
    const aiProvider = new MockAIProvider();
    const aiRouter = new AIProviderRouter({
      providers: new Map([[aiProvider.id, aiProvider]]),
      routing: config.ai.routing,
      quotaGovernor,
    });
    const mockConnector = new MockPlatformConnector({
      id: 'mock-readonly',
      supportsMessaging: false,
      listings: [],
    });
    const connectors = new Map([['mock-readonly', mockConnector]]);
    const actionTokens = new ActionTokenService({
      secret: 'unit-test-hmac-secret-32-bytes-long!!',
      storage,
      undoGraceWindowSeconds: 180,
    });
    const profile = makeUserProfile();
    orchestrator = new MagpieOrchestrator({
      config,
      storage,
      aiRouter,
      connectors,
      actionTokens,
      userProfile: profile,
    });

    server = createMagpieServer({
      config,
      storage,
      orchestrator,
      actionTokens,
      quotaGovernor,
      connectorIds: ['mock-readonly'],
      getUserProfile: () => profile,
      setUserProfile: () => {},
      staticDir,
    });

    await new Promise((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
    const addr = server.address();
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  after(async () => {
    await new Promise((resolveClose) => server.close(resolveClose));
    storage.close();
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it('serves index.html linking the manifest at GET /', async () => {
    const res = await fetch(`${baseUrl}/`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') ?? '', /html/);
    const text = await res.text();
    assert.match(text, /manifest\.webmanifest/);
    assert.match(text, /Magpie PWA/);
  });

  it('serves manifest.webmanifest with a manifest media type', async () => {
    const res = await fetch(`${baseUrl}/manifest.webmanifest`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') ?? '', /manifest/);
    const body = await res.json();
    assert.equal(body.name, 'Magpie');
    assert.equal(body.display, 'standalone');
  });

  it('falls back to index.html for SPA client routes', async () => {
    const res = await fetch(`${baseUrl}/leads`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') ?? '', /html/);
    assert.match(await res.text(), /Magpie PWA/);
  });
});
