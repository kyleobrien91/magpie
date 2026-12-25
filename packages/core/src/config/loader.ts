import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { PluginsConfigSchema, type PluginsConfig } from '@magpie/contracts';

export function loadPluginsConfig(configPath: string): PluginsConfig {
  const raw = readFileSync(configPath, 'utf8');
  const parsed = parse(raw) as unknown;
  return PluginsConfigSchema.parse(parsed);
}
