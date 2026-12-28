import { existsSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import type {
  IAIProvider,
  IAvailabilityProvider,
  INotificationProvider,
  IPlatformConnector,
  PluginsConfig,
} from '@magpie/contracts';
import { AIProviderRouter } from '../ai/router.js';
import { loadPluginsConfig } from '../config/loader.js';
import {
  loadDotEnv,
  createRotatingLogger,
  createDefaultProfile,
  resolveActionHmacSecret,
} from './bootstrap.js';
import { MagpieOrchestrator } from '../orchestrator/orchestrator.js';
import { QuotaGovernor } from '../quota/quota-governor.js';
import { ActionTokenService } from '../security/action-tokens.js';
import { createMagpieServer } from '../server/http-server.js';
import { SqliteStorageProvider } from '../storage/sqlite-store.js';
import { MagpieScheduler, type SchedulerLogger } from './scheduler.js';

async function buildAiProviders(
  config: PluginsConfig,
  logger: SchedulerLogger,
): Promise<Map<string, IAIProvider>> {
  const providers = new Map<string, IAIProvider>();
  for (const [id, cfg] of Object.entries(config.ai.providers)) {
    if (!cfg.enabled) continue;
    if (cfg.plugin === '@magpie/ai-free-http') {
      const apiKey = process.env.GEMINI_API_KEY;
      if (!apiKey) {
        logger.warn(`Skipping ${id}: GEMINI_API_KEY is not set`);
        continue;
      }
      const mod = (await import('@magpie/ai-free-http')) as unknown as {
        GeminiFreeHttpProvider: new (opts: Record<string, unknown>) => IAIProvider;
      };
      providers.set(
        id,
        new mod.GeminiFreeHttpProvider({
          id,
          apiKey,
          model: cfg.model,
          dailyQuotaLimit: cfg.dailyQuotaLimit,
          requestsPerMinuteLimit: cfg.requestsPerMinuteLimit,
        }),
      );
    } else if (cfg.plugin === '@magpie/ai-mock') {
      const mod = (await import('@magpie/ai-mock')) as unknown as {
        MockAIProvider: new (opts?: Record<string, unknown>) => IAIProvider;
      };
      providers.set(id, new mod.MockAIProvider({ id, model: cfg.model }));
    }
  }
  return providers;
}

async function buildConnectors(
  config: PluginsConfig,
  logger: SchedulerLogger,
): Promise<Map<string, IPlatformConnector>> {
  const connectors = new Map<string, IPlatformConnector>();
  for (const [id, cfg] of Object.entries(config.connectors)) {
    if (!cfg.enabled) continue;
    if (cfg.plugin === '@magpie/connector-trash-nothing') {
      const apiKey = process.env.TRASH_NOTHING_API_KEY;
      if (!apiKey) {
        logger.warn(`Skipping ${id}: TRASH_NOTHING_API_KEY is not set`);
        continue;
      }
      const mod = (await import('@magpie/connector-trash-nothing')) as unknown as {
        TrashNothingConnector: new (opts: Record<string, unknown>) => IPlatformConnector;
      };
      connectors.set(id, new mod.TrashNothingConnector({ id, apiKey }));
    } else if (cfg.plugin === '@magpie/connector-gumtree') {
      const mod = (await import('@magpie/connector-gumtree')) as unknown as {
        GumtreeConnector: new (opts?: Record<string, unknown>) => IPlatformConnector;
      };
      connectors.set(id, new mod.GumtreeConnector({ id }));
    } else if (cfg.plugin === '@magpie/connector-mock') {
      const mod = (await import('@magpie/connector-mock')) as unknown as {
        MockPlatformConnector: new (opts: Record<string, unknown>) => IPlatformConnector;
      };
      connectors.set(
        id,
        new mod.MockPlatformConnector({ id, supportsMessaging: cfg.supportsMessaging }),
      );
    }
  }
  return connectors;
}

async function buildNotifier(
  config: PluginsConfig,
  logger: SchedulerLogger,
): Promise<INotificationProvider | undefined> {
  const ntfyCfg = config.notifications.providers.ntfy;
  if (!ntfyCfg?.enabled) return undefined;
  const topic = process.env.NTFY_TOPIC;
  if (!topic) {
    logger.warn('ntfy enabled in config but NTFY_TOPIC is unset; notifications disabled');
    return undefined;
  }
  const mod = (await import('@magpie/notifications-ntfy')) as unknown as {
    NtfyNotificationProvider: new (opts: Record<string, unknown>) => INotificationProvider;
  };
  return new mod.NtfyNotificationProvider({
    serverUrl: process.env.NTFY_SERVER_URL ?? 'https://ntfy.sh',
    topic,
    mode: ntfyCfg.mode,
    pwaBaseUrl: process.env.MAGPIE_PWA_BASE_URL,
    quietHours: ntfyCfg.quietHours,
  });
}

async function buildAvailability(config: PluginsConfig): Promise<IAvailabilityProvider | undefined> {
  const wrCfg = config.availability.providers['weekly-rules'];
  if (!wrCfg?.enabled) return undefined;
  const mod = (await import('@magpie/availability-weekly-rules')) as unknown as {
    WeeklyRulesAvailabilityProvider: new (opts?: Record<string, unknown>) => IAvailabilityProvider;
  };
  return new mod.WeeklyRulesAvailabilityProvider({
    handoffBufferMinutes: wrCfg.handoffBufferMinutes,
    londonBoundingBox: wrCfg.londonBoundingBox,
  });
}

export async function startDaemon(): Promise<void> {
  const cwd = process.cwd();
  loadDotEnv(resolve(cwd, '.env'));
  const logger = createRotatingLogger(resolve(cwd, 'logs/magpie.log'));

  logger.info('[1/5 | 20.0%] Loading plugins.config.yaml and initializing SQLite WAL store');
  const config = loadPluginsConfig(resolve(cwd, 'config/plugins.config.yaml'));
  if (process.env.MAGPIE_DRY_RUN === 'false') config.core.dryRun = false;
  if (process.env.MAGPIE_DRY_RUN === 'true') config.core.dryRun = true;

  const dbPath = resolve(cwd, process.env.MAGPIE_DB_PATH ?? './data/magpie.db');
  mkdirSync(dirname(dbPath), { recursive: true });
  const storage = new SqliteStorageProvider(dbPath);
  const quotaGovernor = new QuotaGovernor(storage, config.core.quota.hardCapRatio);
  const hmacSecret = resolveActionHmacSecret(process.env, config.core.dryRun, logger);
  const actionTokens = new ActionTokenService({
    secret: hmacSecret,
    storage,
    undoGraceWindowSeconds: config.core.undoGraceWindowSeconds,
  });

  logger.info('[2/5 | 40.0%] Instantiating configured AI, connector, availability, and notification plugins');
  const aiProviders = await buildAiProviders(config, logger);
  const aiRouter = new AIProviderRouter({ providers: aiProviders, routing: config.ai.routing, quotaGovernor });
  const connectors = await buildConnectors(config, logger);
  const notifier = await buildNotifier(config, logger);
  const availabilityProvider = await buildAvailability(config);

  let userProfile = createDefaultProfile();
  const orchestrator = new MagpieOrchestrator({
    config,
    storage,
    aiRouter,
    connectors,
    availabilityProvider,
    notifier,
    actionTokens,
    userProfile,
  });

  logger.info('[3/5 | 60.0%] Starting Core HTTP server');
  const port = Number(process.env.MAGPIE_PORT ?? '4180');
  const host = process.env.MAGPIE_HOST ?? '127.0.0.1';
  const staticDir = resolve(cwd, 'apps/web/dist');
  const server = createMagpieServer({
    config,
    storage,
    orchestrator,
    actionTokens,
    quotaGovernor,
    connectorIds: [...connectors.keys()],
    getUserProfile: () => userProfile,
    setUserProfile: (next) => {
      userProfile = next;
    },
    staticDir: existsSync(staticDir) ? staticDir : undefined,
  });

  await new Promise<void>((resolveListen) => server.listen(port, host, resolveListen));
  logger.info(`[4/5 | 80.0%] Magpie HTTP server listening on http://${host}:${port} (dryRun=${config.core.dryRun})`);

  const minPollSeconds = Math.min(
    300,
    ...Object.values(config.connectors)
      .filter((c) => c.enabled)
      .map((c) => c.rateLimitPolicy.minPollIntervalSeconds),
  );
  const scheduler = new MagpieScheduler({
    storage,
    orchestrator,
    scanIntervalMs: minPollSeconds * 1000,
    logger,
  });
  scheduler.start();
  logger.info(`[5/5 | 100.0%] Magpie daemon ready (connectors=[${[...connectors.keys()].join(', ')}], poll=${minPollSeconds}s)`);

  const shutdown = (signal: string): void => {
    logger.info(`Received ${signal}; shutting down gracefully...`);
    scheduler.stop();
    server.close(() => {
      storage.close();
      logger.info('Shutdown complete.');
      process.exit(0);
    });
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

const isDirectEntry = process.argv[1] && resolve(process.argv[1]).endsWith('daemon.js');
if (isDirectEntry) {
  void startDaemon();
}
