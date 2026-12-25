import type { Listing, WantedItem } from '@magpie/contracts';

export interface Stage1Options {
  defaultMaxTravelMinutes: number;
  borderlineTravelMarginPercent: number;
  unknownLocationDailyCap: number;
  unknownLocationUsedToday: number;
  requireTravelEstimate?: boolean;
}

export interface Stage1Result {
  passed: boolean;
  reason?:
    | 'not_free'
    | 'duplicate_listing'
    | 'listing_unavailable'
    | 'excluded_keyword'
    | 'no_inclusion_match'
    | 'travel_too_far'
    | 'missing_travel_estimate'
    | 'unknown_location_cap_exceeded'
    | 'unknown_location_weak_match';
  travelBorderline: boolean;
  matchedUnknownLocation: boolean;
}

export function evaluateStage1(
  item: WantedItem,
  listing: Listing,
  options: Stage1Options,
): Stage1Result {
  if (!listing.isFree || listing.price !== 0) {
    return {
      passed: false,
      reason: 'not_free',
      travelBorderline: false,
      matchedUnknownLocation: false,
    };
  }

  if (listing.status !== 'available') {
    return {
      passed: false,
      reason: 'listing_unavailable',
      travelBorderline: false,
      matchedUnknownLocation: false,
    };
  }

  if (listing.duplicateOfListingId) {
    return {
      passed: false,
      reason: 'duplicate_listing',
      travelBorderline: false,
      matchedUnknownLocation: false,
    };
  }

  const haystack = `${listing.title}\n${listing.description}`.toLowerCase();

  for (const excluded of item.exclusionKeywords) {
    const kw = excluded.trim().toLowerCase();
    if (kw && haystack.includes(kw)) {
      return {
        passed: false,
        reason: 'excluded_keyword',
        travelBorderline: false,
        matchedUnknownLocation: false,
      };
    }
  }

  // Only user-approved donor devices are eligible for matching (never unapproved AI suggestions)
  const approvedDonorKeywords = item.donorDeviceSuggestions
    .filter((d) => d.approved)
    .flatMap((d) => (d.partNumber ? [d.name, d.partNumber] : [d.name]));

  const inclusionPool = [
    ...item.inclusionKeywords,
    ...item.strongKeywords,
    ...approvedDonorKeywords,
  ]
    .map((k) => k.trim().toLowerCase())
    .filter(Boolean);

  const matchesInclusion =
    inclusionPool.length === 0 || inclusionPool.some((kw) => haystack.includes(kw));

  if (!matchesInclusion) {
    return {
      passed: false,
      reason: 'no_inclusion_match',
      travelBorderline: false,
      matchedUnknownLocation: false,
    };
  }

  if (listing.locationPrecision === 'unknown') {
    const strongPool = item.strongKeywords
      .map((k) => k.trim().toLowerCase())
      .filter(Boolean);
    const hasStrongMatch =
      strongPool.length > 0 && strongPool.some((kw) => haystack.includes(kw));
    if (!hasStrongMatch) {
      return {
        passed: false,
        reason: 'unknown_location_weak_match',
        travelBorderline: false,
        matchedUnknownLocation: true,
      };
    }
    if (options.unknownLocationUsedToday >= options.unknownLocationDailyCap) {
      return {
        passed: false,
        reason: 'unknown_location_cap_exceeded',
        travelBorderline: false,
        matchedUnknownLocation: true,
      };
    }
    return {
      passed: true,
      travelBorderline: false,
      matchedUnknownLocation: true,
    };
  }

  const maxMinutes = item.maxTravelMinutesOverride ?? options.defaultMaxTravelMinutes;
  const borderlineCap = maxMinutes * (1 + options.borderlineTravelMarginPercent / 100);
  const est = listing.estimatedTravelMinutes;

  let travelBorderline = false;
  if (est === undefined) {
    if (options.requireTravelEstimate) {
      return {
        passed: false,
        reason: 'missing_travel_estimate',
        travelBorderline: false,
        matchedUnknownLocation: false,
      };
    }
  } else {
    if (est > borderlineCap) {
      return {
        passed: false,
        reason: 'travel_too_far',
        travelBorderline: false,
        matchedUnknownLocation: false,
      };
    }
    if (est > maxMinutes) {
      travelBorderline = true;
    }
  }

  return {
    passed: true,
    travelBorderline,
    matchedUnknownLocation: false,
  };
}
