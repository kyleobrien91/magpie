import type { IStorageProvider } from '@magpie/contracts';
import type { MagpieOrchestrator } from '../orchestrator/orchestrator.js';

export interface SchedulerLogger {
  info(message: string): void;
  warn(message: string): void;
  error(message: string): void;
}

export interface MagpieSchedulerOptions {
  storage: IStorageProvider;
  orchestrator: MagpieOrchestrator;
  scanIntervalMs: number;
  jobIntervalMs?: number;
  logger?: SchedulerLogger;
}

export class MagpieScheduler {
  private readonly storage: IStorageProvider;
  private readonly orchestrator: MagpieOrchestrator;
  private readonly scanIntervalMs: number;
  private readonly jobIntervalMs: number;
  private readonly logger: SchedulerLogger;
  private scanTimer: ReturnType<typeof setInterval> | undefined;
  private jobTimer: ReturnType<typeof setInterval> | undefined;
  private scanRunning = false;
  private jobsRunning = false;

  constructor(options: MagpieSchedulerOptions) {
    this.storage = options.storage;
    this.orchestrator = options.orchestrator;
    this.scanIntervalMs = Math.max(1_000, options.scanIntervalMs);
    this.jobIntervalMs = Math.max(500, options.jobIntervalMs ?? 15_000);
    this.logger = options.logger ?? {
      info: (m) => console.log(`[scheduler] ${m}`),
      warn: (m) => console.warn(`[scheduler] ${m}`),
      error: (m) => console.error(`[scheduler] ${m}`),
    };
  }

  start(): void {
    if (this.scanTimer || this.jobTimer) return;
    this.scanTimer = setInterval(() => {
      void this.runScanTick();
    }, this.scanIntervalMs);
    this.jobTimer = setInterval(() => {
      void this.runJobsTick();
    }, this.jobIntervalMs);
  }

  stop(): void {
    if (this.scanTimer) {
      clearInterval(this.scanTimer);
      this.scanTimer = undefined;
    }
    if (this.jobTimer) {
      clearInterval(this.jobTimer);
      this.jobTimer = undefined;
    }
  }

  async runScanTick(): Promise<number> {
    if (this.scanRunning) return 0;
    this.scanRunning = true;
    try {
      const items = this.storage.wantedItems.list('Searching');
      for (let i = 0; i < items.length; i += 1) {
        const item = items[i]!;
        const pct = (((i + 1) / items.length) * 100).toFixed(1);
        this.logger.info(`[${i + 1}/${items.length} | ${pct}%] Scanning item ${item.id} (${item.title})`);
        await this.orchestrator.scanItem(item.id);
      }
      return items.length;
    } catch (err) {
      this.logger.error(`Scan tick failed: ${err instanceof Error ? err.message : String(err)}`);
      return 0;
    } finally {
      this.scanRunning = false;
    }
  }

  async runJobsTick(): Promise<number> {
    if (this.jobsRunning) return 0;
    this.jobsRunning = true;
    try {
      const result = await this.orchestrator.processDueJobs();
      if (result.processed > 0) {
        this.logger.info(`Processed ${result.processed} due job(s), auto-cancelled ${result.autoCancelled.length}`);
      }
      return result.processed;
    } catch (err) {
      this.logger.error(`Job tick failed: ${err instanceof Error ? err.message : String(err)}`);
      return 0;
    } finally {
      this.jobsRunning = false;
    }
  }
}
