import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateStage1 } from '../packages/core/dist/index.js';

function makeItem(overrides = {}) {
  return {
    id: 'item-1',
    rawPrompt: 'ThinkPad T480 LCD',
    title: 'ThinkPad T480 LCD',
    category: 'Electronics',
    inclusionKeywords: ['thinkpad t480'],
    strongKeywords: ['t480'],
    donorDeviceSuggestions: [
      { name: 'ThinkPad T470', approved: false },
      { name: 'Dell Latitude', partNumber: 'N140HCE-EN1', approved: true },
    ],
    exclusionKeywords: ['cracked'],
    conditionRules: 'No cracks',
    quantityNeeded: 1,
    quantityCollected: 0,
    haulageRequirement: 'fits_in_backpack',
    autonomyMode: 'Semi-Auto',
    status: 'Searching',
    createdAt: '2026-12-25T00:00:00.000Z',
    updatedAt: '2026-12-25T00:00:00.000Z',
    ...overrides,
  };
}

function makeListing(overrides = {}) {
  return {
    id: 'listing-1',
    platform: 'mock',
    externalId: 'ext-1',
    url: 'https://example.org/ext-1',
    title: 'Free ThinkPad T480 laptop',
    description: 'Working screen in Hackney E8',
    price: 0,
    isFree: true,
    photos: [],
    approximateLocation: 'E8',
    locationPrecision: 'outcode',
    estimatedTravelMinutes: 20,
    travelBorderline: false,
    postedAt: '2026-12-25T00:00:00.000Z',
    status: 'available',
    createdAt: '2026-12-25T00:00:00.000Z',
    updatedAt: '2026-12-25T00:00:00.000Z',
    ...overrides,
  };
}

const defaultOptions = {
  defaultMaxTravelMinutes: 40,
  borderlineTravelMarginPercent: 25, // borderline cap = 50
  unknownLocationDailyCap: 2,
  unknownLocationUsedToday: 0,
};

describe('evaluateStage1', () => {
  it('should reject listings marked free that still carry a non-zero price', () => {
    const res = evaluateStage1(makeItem(), makeListing({ isFree: true, price: 5 }), defaultOptions);
    assert.deepEqual(res, {
      passed: false,
      reason: 'not_free',
      travelBorderline: false,
      matchedUnknownLocation: false,
    });
  });

  it('should reject listings whose status is not available', () => {
    const res = evaluateStage1(makeItem(), makeListing({ status: 'reserved' }), defaultOptions);
    assert.deepEqual(res, {
      passed: false,
      reason: 'listing_unavailable',
      travelBorderline: false,
      matchedUnknownLocation: false,
    });
  });

  it('should reject listings already marked as duplicates of another listing', () => {
    const res = evaluateStage1(
      makeItem(),
      makeListing({ duplicateOfListingId: 'canonical-1' }),
      defaultOptions,
    );
    assert.deepEqual(res, {
      passed: false,
      reason: 'duplicate_listing',
      travelBorderline: false,
      matchedUnknownLocation: false,
    });
  });

  it('should match an approved donor device by its partNumber', () => {
    const res = evaluateStage1(
      makeItem(),
      makeListing({ title: 'Free N140HCE-EN1 replacement panel', description: 'Clean display' }),
      defaultOptions,
    );
    assert.equal(res.passed, true);
    assert.equal(res.matchedUnknownLocation, false);
  });

  it('should reject unknown-location listings that only match a weak inclusion keyword', () => {
    const res = evaluateStage1(
      makeItem({ inclusionKeywords: ['laptop'], strongKeywords: ['n140hce-en1'] }),
      makeListing({
        title: 'Free laptop for parts',
        description: 'Location omitted',
        locationPrecision: 'unknown',
        estimatedTravelMinutes: undefined,
      }),
      defaultOptions,
    );
    assert.deepEqual(res, {
      passed: false,
      reason: 'unknown_location_weak_match',
      travelBorderline: false,
      matchedUnknownLocation: true,
    });
  });

  it('should reject listings missing travel estimate when requireTravelEstimate is true', () => {
    const res = evaluateStage1(
      makeItem(),
      makeListing({ estimatedTravelMinutes: undefined }),
      { ...defaultOptions, requireTravelEstimate: true },
    );
    assert.deepEqual(res, {
      passed: false,
      reason: 'missing_travel_estimate',
      travelBorderline: false,
      matchedUnknownLocation: false,
    });
  });

  it('should reject listings whose travel estimate exceeds the borderline cap', () => {
    const res = evaluateStage1(
      makeItem(),
      makeListing({ estimatedTravelMinutes: 51 }), // cap is 50 (40 * 1.25)
      defaultOptions,
    );
    assert.deepEqual(res, {
      passed: false,
      reason: 'travel_too_far',
      travelBorderline: false,
      matchedUnknownLocation: false,
    });
  });

  it('should apply item maxTravelMinutesOverride when evaluating travel distance', () => {
    const res = evaluateStage1(
      makeItem({ maxTravelMinutesOverride: 20 }), // borderline cap = 25
      makeListing({ estimatedTravelMinutes: 30 }),
      defaultOptions,
    );
    assert.equal(res.passed, false);
    assert.equal(res.reason, 'travel_too_far');
  });

  it('should reject listings matching exclusion keywords', () => {
    const res = evaluateStage1(
      makeItem(),
      makeListing({ description: 'Sadly cracked bezel and lid' }),
      defaultOptions,
    );
    assert.equal(res.passed, false);
    assert.equal(res.reason, 'excluded_keyword');
  });
});
