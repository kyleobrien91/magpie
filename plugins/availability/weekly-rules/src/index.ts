import {
  type IAvailabilityProvider,
  type Listing,
  type TimeWindow,
  type TransportMode,
  type TravelEstimate,
  type UserProfile,
} from '@magpie/contracts';
import {
  LONDON_BOUNDING_BOX,
  isWithinLondonBoundingBox,
  lookupLondonCentroid,
} from './london-centroids.js';

export interface WeeklyRulesAvailabilityProviderOptions {
  handoffBufferMinutes?: number;
  fetchImpl?: typeof fetch;
  postcodesBaseUrl?: string;
  londonBoundingBox?: {
    minLat: number;
    maxLat: number;
    minLon: number;
    maxLon: number;
  };
}

export const DEFAULT_HANDOFF_BUFFER_MINUTES = 15;
export const DEFAULT_POSTCODES_BASE_URL = 'https://api.postcodes.io';
const URBAN_ROUTE_FACTOR = 1.3;
const MILLISECONDS_PER_MINUTE = 60_000;
const LONDON_DATE_HOUR = 12; // safe from DST transitions (01:00 UTC)

const SPEED_MPH: Record<TransportMode, number> = {
  Walk: 3,
  Cycle: 10,
  'Bus/Tube/Overground': 12,
  Car: 15,
};

const OUTCODE_REGEX = /\b([a-z]{1,2}[0-9][a-z0-9]?)\b/;

interface Coordinates {
  lat: number;
  lon: number;
}

interface OutcodeLookup {
  latitude: number;
  longitude: number;
}

function partValue(parts: Intl.DateTimeFormatPart[], type: string): string {
  const part = parts.find((p) => p.type === type);
  if (!part) throw new Error(`Missing ${type} in London date-time parts`);
  return part.value;
}

const londonDateTimeFormatter = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/London',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

export function haversineMiles(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number,
): number {
  const toRad = (degrees: number) => (degrees * Math.PI) / 180;
  const earthRadiusMiles = 3958.8;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) *
      Math.cos(toRad(lat2)) *
      Math.sin(dLon / 2) ** 2;
  return 2 * earthRadiusMiles * Math.asin(Math.sqrt(a));
}

export function roundToTwoDecimals(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * Convert a Europe/London wall-clock instant (calendar date + HH:MM) to a UTC
 * instant, handling GMT <-> BST DST transitions. Iterates because the London
 * offset at the candidate instant can differ from the offset at the true UTC
 * instant across a transition boundary.
 */
export interface LondonTimeParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
}

export function londonTimeParts(ms: number): LondonTimeParts {
  const parts = londonDateTimeFormatter.formatToParts(new Date(ms));
  return {
    year: Number(partValue(parts, 'year')),
    month: Number(partValue(parts, 'month')),
    day: Number(partValue(parts, 'day')),
    hour: Number(partValue(parts, 'hour')),
    minute: Number(partValue(parts, 'minute')),
  };
}

/**
 * Convert a Europe/London wall-clock instant (calendar date + HH:MM) to a UTC
 * instant, handling GMT <-> BST DST transitions.
 *
 * Samples a reference instant whose UTC fields equal the desired wall fields,
 * reads the London wall-clock at that instant, then shifts by the observed
 * wall-clock difference (date + time-of-day). This is exact across DST
 * boundaries because the offset is observed rather than assumed.
 */
export function londonLocalToUtcMs(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
): number {
  const refMs = Date.UTC(year, month - 1, day, hour, minute);
  const actual = londonTimeParts(refMs);
  const dayDiffMs =
    Date.UTC(year, month - 1, day) -
    Date.UTC(actual.year, actual.month - 1, actual.day);
  const todDiffMs =
    (hour * 60 + minute - (actual.hour * 60 + actual.minute)) * 60_000;
  return refMs + dayDiffMs + todDiffMs;
}

export function londonLocalDate(utcMs: number): string {
  const parts = londonTimeParts(utcMs);
  return `${parts.year}-${String(parts.month).padStart(2, '0')}-${String(
    parts.day,
  ).padStart(2, '0')}`;
}

export function londonWeekday(isoDate: string): number {
  const year = Number(isoDate.substring(0, 4));
  const month = Number(isoDate.substring(5, 7));
  const day = Number(isoDate.substring(8, 10));
  return new Date(Date.UTC(year, month - 1, day, LONDON_DATE_HOUR, 0))
    .getUTCDay();
}

export function nextLondonDate(isoDate: string): string {
  const year = Number(isoDate.substring(0, 4));
  const month = Number(isoDate.substring(5, 7));
  const day = Number(isoDate.substring(8, 10));
  const noonMs = Date.UTC(year, month - 1, day, LONDON_DATE_HOUR, 0);
  return londonLocalDate(noonMs + 24 * MILLISECONDS_PER_MINUTE * 60);
}

export class WeeklyRulesAvailabilityProvider implements IAvailabilityProvider {
  readonly id = 'weekly-rules';

  private readonly options: Required<WeeklyRulesAvailabilityProviderOptions>;
  private readonly outcodeCache = new Map<string, Coordinates>();
  private readonly placesCache = new Map<string, Coordinates[]>();

  constructor(options: WeeklyRulesAvailabilityProviderOptions = {}) {
    this.options = {
      handoffBufferMinutes: options.handoffBufferMinutes ?? DEFAULT_HANDOFF_BUFFER_MINUTES,
      fetchImpl: options.fetchImpl ?? globalThis.fetch,
      postcodesBaseUrl: options.postcodesBaseUrl ?? DEFAULT_POSTCODES_BASE_URL,
      londonBoundingBox: options.londonBoundingBox ?? LONDON_BOUNDING_BOX,
    };
  }

  private async fetchJson<T>(url: string): Promise<T> {
    const response = await this.options.fetchImpl(url);
    if (!response.ok) {
      throw new Error(`Upstream ${url} returned ${response.status}`);
    }
    return (await response.json()) as T;
  }

  private parseOutcodeLookup(json: unknown): Coordinates | undefined {
    const result = (json as { result?: OutcodeLookup | OutcodeLookup[] })?.result;
    if (Array.isArray(result)) {
      return result[0] ? { lat: result[0].latitude, lon: result[0].longitude } : undefined;
    }
    if (result) {
      return { lat: result.latitude, lon: result.longitude };
    }
    return undefined;
  }

  private async resolveOutcode(outcode: string): Promise<Coordinates | undefined> {
    const key = outcode.toLowerCase();
    const cached = this.outcodeCache.get(key);
    if (cached) return cached;

    const bundled = lookupLondonCentroid(key);
    if (bundled) {
      this.outcodeCache.set(key, bundled);
      return bundled;
    }

    const url = `${this.options.postcodesBaseUrl}/outcodes/${encodeURIComponent(key)}`;
    try {
      const json = await this.fetchJson<{ result?: OutcodeLookup }>(url);
      const coords = this.parseOutcodeLookup(json);
      if (!coords || !isWithinLondonBoundingBox(coords.lat, coords.lon)) {
        throw new Error(
          `postcodes.io result for outcode '${key}' is outside Greater London`,
        );
      }
      this.outcodeCache.set(key, coords);
      return coords;
    } catch (err) {
      throw new Error(
        `Unable to resolve origin coordinates for outcode '${outcode}' (${err instanceof Error ? err.message : String(err)})`,
      );
    }
  }

  private async resolveListing(listing: Pick<Listing, 'approximateLocation' | 'locationPrecision' | 'latitude' | 'longitude'>): Promise<Coordinates | undefined> {
    // 1. Exact coordinates take priority.
    if (listing.latitude !== undefined && listing.longitude !== undefined) {
      return { lat: listing.latitude, lon: listing.longitude };
    }

    // 2. UK outcode embedded in the approximate location.
    const outcodeMatch = String(listing.approximateLocation ?? '').match(OUTCODE_REGEX);
    const outcode = outcodeMatch?.[1];
    if (outcode) {
      const coords = await this.resolveOutcode(outcode);
      if (coords) return coords;
    }

    // 3. Bundled borough / neighbourhood centroid table.
    const bundled = lookupLondonCentroid(listing.approximateLocation ?? '');
    if (bundled) return bundled;

    // 4. postcodes.io places search, filtered to the London bounding box.
    const query = String(listing.approximateLocation ?? '').trim();
    if (!query) return undefined;
    const key = query.toLowerCase();
    let candidates: Coordinates[] | undefined = this.placesCache.get(key);
    if (!candidates) {
      const url = `${this.options.postcodesBaseUrl}/places?q=${encodeURIComponent(query)}`;
      let json: { result?: OutcodeLookup[] };
      try {
        json = await this.fetchJson<{ result?: OutcodeLookup[] }>(url);
      } catch {
        return undefined;
      }
      const raw = json?.result ?? [];
      const fetched = Array.isArray(raw) ? raw : [raw];
      candidates = fetched
        .filter((c): c is OutcodeLookup => c != null)
        .filter((c) => isWithinLondonBoundingBox(c.latitude, c.longitude))
        .map((c) => ({ lat: c.latitude, lon: c.longitude }));
      this.placesCache.set(key, candidates);
    }
    return candidates?.[0];
  }

  async estimateTravel(
    originOutcode: string,
    listing: Pick<Listing, 'approximateLocation' | 'locationPrecision' | 'latitude' | 'longitude'>,
    mode: TransportMode,
    maxTravelMinutes: number,
    borderlineMarginPercent: number,
  ): Promise<TravelEstimate> {
    const origin = await this.resolveOutcode(originOutcode);
    const destination = await this.resolveListing(listing);

    if (!origin) {
      throw new Error(
        `Unable to resolve origin coordinates for outcode '${originOutcode}'`,
      );
    }
    if (!destination) {
      throw new Error(
        `Unable to resolve listing coordinates for '${listing.approximateLocation ?? ''}'`,
      );
    }

    const straightMiles = haversineMiles(
      origin.lat,
      origin.lon,
      destination.lat,
      destination.lon,
    );
    const distanceMiles = roundToTwoDecimals(straightMiles * URBAN_ROUTE_FACTOR);
    const speedMph = SPEED_MPH[mode];
    const estimatedMinutes = Math.max(
      1,
      Math.round((distanceMiles / speedMph) * 60),
    );

    const maxBorderlineMinutes = maxTravelMinutes * (1 + borderlineMarginPercent / 100);
    const feasible = estimatedMinutes <= maxBorderlineMinutes;
    const borderline = estimatedMinutes > maxTravelMinutes && estimatedMinutes <= maxBorderlineMinutes;

    return { distanceMiles, estimatedMinutes, feasible, borderline, mode };
  }

  async getAvailableWindows(
    profile: UserProfile,
    dateRange: { startIso: string; endIso: string },
    estimatedTravelMinutes: number,
  ): Promise<TimeWindow[]> {
    const bufferMs =
      this.options.handoffBufferMinutes * MILLISECONDS_PER_MINUTE;
    const travelMs = estimatedTravelMinutes * MILLISECONDS_PER_MINUTE;
    const minDurationMs = 2 * travelMs + bufferMs;

    const rangeStart = new Date(dateRange.startIso).getTime();
    const rangeEnd = new Date(dateRange.endIso).getTime();

    const windows: TimeWindow[] = [];
    let current = londonLocalDate(rangeStart);
    const endDate = londonLocalDate(rangeEnd);

    while (current <= endDate) {
      const weekday = londonWeekday(current);
      for (const window of profile.weeklyWindows ?? []) {
        if (window.dayOfWeek !== weekday) continue;

        const startHour = Number(window.startHHMM.substring(0, 2));
        const startMinute = Number(window.startHHMM.substring(3, 5));
        const endHour = Number(window.endHHMM.substring(0, 2));
        const endMinute = Number(window.endHHMM.substring(3, 5));
        const year = Number(current.substring(0, 4));
        const month = Number(current.substring(5, 7));
        const day = Number(current.substring(8, 10));
        const slotStart = londonLocalToUtcMs(year, month, day, startHour, startMinute);
        const slotEnd = londonLocalToUtcMs(year, month, day, endHour, endMinute);

        const intersectedStart = Math.max(slotStart, rangeStart);
        const intersectedEnd = Math.min(slotEnd, rangeEnd);
        if (intersectedEnd - intersectedStart < minDurationMs) continue;

        windows.push({
          startIso: new Date(intersectedStart + travelMs).toISOString(),
          endIso: new Date(intersectedEnd - travelMs).toISOString(),
        });
      }
      current = nextLondonDate(current);
    }

    return windows;
  }
}
