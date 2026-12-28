import { randomBytes } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync } from 'node:fs';
import { dirname } from 'node:path';
import type { UserProfile } from '@magpie/contracts';
import type { SchedulerLogger } from './scheduler.js';

export const MAX_LOG_BYTES = 2 * 1024 * 1024;

export function loadDotEnv(envPath: string): void {
  if (!existsSync(envPath)) return;
  for (const rawLine of readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    const val = line.slice(eq + 1).trim().replace(/^(['"])(.*)\1$/, '$2');
    if (process.env[key] === undefined) {
      process.env[key] = val;
    }
  }
}

export function createRotatingLogger(logPath: string): SchedulerLogger {
  mkdirSync(dirname(logPath), { recursive: true });
  const write = (level: string, message: string): void => {
    const line = `${new Date().toISOString()} [${level}] ${message}`;
    if (level === 'ERROR') console.error(line);
    else if (level === 'WARN') console.warn(line);
    else console.log(line);
    try {
      if (existsSync(logPath) && statSync(logPath).size >= MAX_LOG_BYTES) {
        renameSync(logPath, `${logPath}.1`);
      }
      appendFileSync(logPath, `${line}\n`, 'utf8');
    } catch {
      // Avoid crashing the daemon if log rotation hits a transient FS error.
    }
  };
  return {
    info: (m) => write('INFO', m),
    warn: (m) => write('WARN', m),
    error: (m) => write('ERROR', m),
  };
}

export function resolveActionHmacSecret(
  env: Record<string, string | undefined>,
  isDryRun: boolean,
  logger: SchedulerLogger,
): string {
  const configured = env.MAGPIE_ACTION_HMAC_SECRET?.trim();
  if (configured && configured.length >= 16) {
    return configured;
  }
  if (!isDryRun) {
    throw new Error(
      'MAGPIE_ACTION_HMAC_SECRET (>= 16 chars) is required when MAGPIE_DRY_RUN=false',
    );
  }
  logger.warn(
    'MAGPIE_ACTION_HMAC_SECRET not set in dry-run mode; generated ephemeral random secret for this session',
  );
  return randomBytes(32).toString('hex');
}

export function createDefaultProfile(): UserProfile {
  return {
    id: 'owner',
    firstName: process.env.MAGPIE_FIRST_NAME ?? 'Owner',
    originOutcode: process.env.MAGPIE_ORIGIN_OUTCODE ?? 'SW4',
    defaultMaxTravelMinutes: Number(process.env.MAGPIE_MAX_TRAVEL_MINUTES ?? '35'),
    defaultTransportMode: 'Bus/Tube/Overground',
    defaultAutonomyMode: 'Semi-Auto',
    weeklyWindows: [
      { dayOfWeek: 1, startHHMM: '18:00', endHHMM: '21:00', tz: 'Europe/London' },
      { dayOfWeek: 2, startHHMM: '18:00', endHHMM: '21:00', tz: 'Europe/London' },
      { dayOfWeek: 3, startHHMM: '18:00', endHHMM: '21:00', tz: 'Europe/London' },
      { dayOfWeek: 4, startHHMM: '18:00', endHHMM: '21:00', tz: 'Europe/London' },
      { dayOfWeek: 5, startHHMM: '18:00', endHHMM: '21:00', tz: 'Europe/London' },
      { dayOfWeek: 6, startHHMM: '10:00', endHHMM: '18:00', tz: 'Europe/London' },
      { dayOfWeek: 0, startHHMM: '10:00', endHHMM: '18:00', tz: 'Europe/London' },
    ],
    quietHours: {
      enabled: true,
      startHHMM: '23:00',
      endHHMM: '07:00',
      tz: 'Europe/London',
    },
  };
}
