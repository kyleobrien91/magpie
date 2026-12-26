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

type Stage1RejectionReason = NonNullable<Stage1Result['reason']>;

function reject(
  reason: Stage1RejectionReason,
  matchedUnknownLocation = false,
): Stage1Result {
  return {
    passed: false,
    reason,
    travelBorderline: false,
    matchedUnknownLocation,
  };
}

function normalizeKeywords(keywords: readonly string[]): string[] {
  return keywords.map((k) => k.trim().toLowerCase()).filter(Boolean);
}

function checkBasicEligibility(listing: Listing): Stage1RejectionReason | undefined {
  if (!listing.isFree || listing.price !== 0) return 'not_free';
  if (listing.status !== 'available') return 'listing_unavailable';
  if (listing.duplicateOfListingId) return 'duplicate_listing';
  return undefined;
}

function getApprovedDonorKeywords(item: WantedItem): string[] {
  // Only user-approved donor devices are eligible for matching (never unapproved AI suggestions)
  return item.donorDeviceSuggestions
    .filter((d) => d.approved)
    .flatMap((d) => (d.partNumber ? [d.name, d.partNumber] : [d.name]));
}

function checkKeywordRules(item: WantedItem, haystack: string): Stage1RejectionReason | undefined {
  const excludedKeywords = normalizeKeywords(item.exclusionKeywords);
  if (excludedKeywords.some((kw) => haystack.includes(kw))) {
    return 'excluded_keyword';
  }

  const inclusionPool = normalizeKeywords([
    ...item.inclusionKeywords,
    ...item.strongKeywords,
    ...getApprovedDonorKeywords(item),
  ]);

  if (inclusionPool.length > 0 && !inclusionPool.some((kw) => haystack.includes(kw))) {
    return 'no_inclusion_match';
  }
  return undefined;
}

function evaluateUnknownLocation(
  item: WantedItem,
  haystack: string,
  options: Stage1Options,
): Stage1Result {
  const strongPool = normalizeKeywords(item.strongKeywords);
  const hasStrongMatch = strongPool.some((kw) => haystack.includes(kw));
  if (!hasStrongMatch) {
    return reject('unknown_location_weak_match', true);
  }
  if (options.unknownLocationUsedToday >= options.unknownLocationDailyCap) {
    return reject('unknown_location_cap_exceeded', true);
  }
  return {
    passed: true,
    travelBorderline: false,
    matchedUnknownLocation: true,
  };
}

function evaluateTravelDistance(
  item: WantedItem,
  listing: Listing,
  options: Stage1Options,
): Stage1Result {
  const est = listing.estimatedTravelMinutes;
  if (est === undefined) {
    return options.requireTravelEstimate
      ? reject('missing_travel_estimate')
      : { passed: true, travelBorderline: false, matchedUnknownLocation: false };
  }

  const maxMinutes = item.maxTravelMinutesOverride ?? options.defaultMaxTravelMinutes;
  const borderlineCap = maxMinutes * (1 + options.borderlineTravelMarginPercent / 100);
  if (est > borderlineCap) {
    return reject('travel_too_far');
  }

  return {
    passed: true,
    travelBorderline: est > maxMinutes,
    matchedUnknownLocation: false,
  };
}

export function evaluateStage1(
  item: WantedItem,
  listing: Listing,
  options: Stage1Options,
): Stage1Result {
  const eligibilityRejection = checkBasicEligibility(listing);
  if (eligibilityRejection) {
    return reject(eligibilityRejection);
  }

  const haystack = `${listing.title}\n${listing.description}`.toLowerCase();
  const keywordRejection = checkKeywordRules(item, haystack);
  if (keywordRejection) {
    return reject(keywordRejection);
  }

  if (listing.locationPrecision === 'unknown') {
    return evaluateUnknownLocation(item, haystack, options);
  }

  return evaluateTravelDistance(item, listing, options);
}
