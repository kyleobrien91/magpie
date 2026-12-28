import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  WeeklyRulesAvailabilityProvider,
  haversineMiles,
  londonLocalToUtcMs,
} from '../../plugins/availability/weekly-rules/dist/index.js';
import {
  lookupLondonCentroid,
  LONDON_CENTROIDS,
  isWithinLondonBoundingBox,
} from '../../plugins/availability/weekly-rules/dist/london-centroids.js';

const makeProfile = (overrides = {}) => ({
  id: 'user-1',
  firstName: 'Alex',
  originOutcode: 'e8',
  defaultMaxTravelMinutes: 40,
  defaultTransportMode: 'Bus/Tube/Overground',
  defaultAutonomyMode: 'Semi-Auto',
  weeklyWindows: [],
  quietHours: {
    enabled: true,
    startHHMM: '23:00',
    endHHMM: '07:00',
    tz: 'Europe/London',
  },
  ...overrides,
});

const listingWithCoords = {
  approximateLocation: 'Clapham Common',
  locationPrecision: 'borough',
  latitude: 51.4636,
  longitude: -0.1386,
};

describe('london-centroids', () => {
  it('bounding box contains London and excludes the extremities', () => {
    assert.ok(isWithinLondonBoundingBox(51.5, -0.1));
    assert.ok(!isWithinLondonBoundingBox(51.27, -0.1));
    assert.ok(!isWithinLondonBoundingBox(51.71, -0.1));
    assert.ok(!isWithinLondonBoundingBox(51.5, -0.52));
    assert.ok(!isWithinLondonBoundingBox(51.5, 0.35));
  });

  it('all 33 boroughs plus City of London are present', () => {
    const ids = new Set(LONDON_CENTROIDS.map((c) => c.id));
    for (const borough of [
      'city of london',
      'barking and dagenham',
      'barnet',
      'bexley',
      'brent',
      'bromley',
      'camden',
      'croydon',
      'ealing',
      'enfield',
      'greenwich',
      'hackney',
      'hammersmith and fulham',
      'haringey',
      'harrow',
      'havering',
      'hillingdon',
      'hounslow',
      'islington',
      'kensington and chelsea',
      'kingston upon thames',
      'lambeth',
      'lewisham',
      'merton',
      'newham',
      'redbridge',
      'richmond upon thames',
      'southwark',
      'sutton',
      'tower hamlets',
      'waltham forest',
      'wandsworth',
      'westminster',
    ]) {
      assert.ok(ids.has(borough), `missing borough: ${borough}`);
    }
  });

  it('Clapham resolves to SW4 London (~51.46, -0.14), not Yorkshire', () => {
    const c = lookupLondonCentroid('Clapham');
    assert.ok(c);
    assert.ok(Math.abs(c.lat - 51.46) < 0.01);
    assert.ok(Math.abs(c.lon - (-0.14)) < 0.01);
    assert.ok(isWithinLondonBoundingBox(c.lat, c.lon));
  });

  it('Richmond resolves to London (~51.46, -0.30), not Yorkshire', () => {
    const c = lookupLondonCentroid('Richmond');
    assert.ok(c);
    assert.ok(Math.abs(c.lat - 51.46) < 0.01);
    assert.ok(Math.abs(c.lon - (-0.30)) < 0.01);
  });

  it('Stratford resolves to London E15 (~51.54, ~0.00), not Stratford-upon-Avon', () => {
    const c = lookupLondonCentroid('Stratford');
    assert.ok(c);
    assert.ok(Math.abs(c.lat - 51.54) < 0.01);
    assert.ok(Math.abs(c.lon - 0.00) < 0.01);
  });

  it('outcodes resolve from the bundled table', () => {
    assert.deepEqual(lookupLondonCentroid('SW4'), {
      lat: 51.4636,
      lon: -0.1386,
    });
    assert.deepEqual(lookupLondonCentroid('e15'), {
      lat: 51.5425,
      lon: -0.0004,
    });
    assert.equal(lookupLondonCentroid('ZZ9'), undefined);
    assert.equal(lookupLondonCentroid(''), undefined);
  });
});

describe('haversineMiles', () => {
  it('computes straight-line miles (same point = 0)', () => {
    assert.equal(haversineMiles(51.5, -0.1, 51.5, -0.1), 0);
  });

  it('approx distance from SW1 to Stratford', () => {
    const miles = haversineMiles(51.4991, -0.1364, 51.5425, -0.0004);
    assert.ok(miles > 4 && miles < 8);
  });
});

describe('estimateTravel (bundled centroids, no network)', () => {
  const provider = new WeeklyRulesAvailabilityProvider();
  const originOutcode = 'n1'; // Islington, bundled
  const listing = {
    approximateLocation: 'Highbury, N5',
    locationPrecision: 'borough',
  }; // Highbury, bundled

  it('within maxTravelMinutes -> feasible true, borderline false', async () => {
    const estimate = await provider.estimateTravel(
      originOutcode,
      listing,
      'Walk',
      40,
      25,
    );
    assert.equal(estimate.mode, 'Walk');
    assert.equal(estimate.estimatedMinutes, 35);
    assert.equal(estimate.feasible, true);
    assert.equal(estimate.borderline, false);
    assert.ok(estimate.distanceMiles > 0);
  });

  it('between max and max * 1.25 -> feasible true, borderline true', async () => {
    const estimate = await provider.estimateTravel(
      originOutcode,
      listing,
      'Walk',
      30,
      25,
    );
    assert.equal(estimate.estimatedMinutes, 35);
    assert.equal(estimate.feasible, true);
    assert.equal(estimate.borderline, true);
  });

  it('above max * 1.25 -> feasible false, borderline false', async () => {
    const estimate = await provider.estimateTravel(
      originOutcode,
      listing,
      'Walk',
      25,
      25,
    );
    assert.equal(estimate.estimatedMinutes, 35);
    assert.equal(estimate.feasible, false);
    assert.equal(estimate.borderline, false);
  });

  it('uses explicit lat/lon on the listing', async () => {
    const estimate = await provider.estimateTravel(
      originOutcode,
      listingWithCoords,
      'Car',
      60,
      25,
    );
    assert.ok(estimate.estimatedMinutes > 0);
    assert.equal(estimate.mode, 'Car');
  });

  it('throws when the origin outcode cannot be resolved', async () => {
    await assert.rejects(
      () =>
        provider.estimateTravel(
          'zz9',
          listingWithCoords,
          'Walk',
          60,
          25,
        ),
      /origin/,
    );
  });

  it('throws when the listing cannot be resolved', async () => {
    await assert.rejects(
      () => provider.estimateTravel('n1', { approximateLocation: '', locationPrecision: 'unknown' }, 'Walk', 60, 25),
      /listing/,
    );
  });
});

describe('estimateTravel (mocked postcodes.io)', () => {
  const londonResult = { latitude: 51.5074, longitude: -0.148 };
  const edinburghResult = { latitude: 55.9533, longitude: -3.1883 };

  const fetchImpl = async (input) => {
    const url = String(input);
    if (url.includes('/outcodes/')) {
      return { ok: true, json: async () => ({ result: londonResult }) };
    }
    if (url.includes('/places?q=')) {
      return {
        ok: true,
        json: async () => ({ result: [edinburghResult, londonResult] }),
      };
    }
    throw new Error(`Unexpected fetch: ${url}`);
  };

  it('calls postcodes.io once per outcode and caches in memory', async () => {
    let calls = 0;
    const provider = new WeeklyRulesAvailabilityProvider({
      fetchImpl: async (input) => {
        calls += 1;
        return fetchImpl(input);
      },
      postcodesBaseUrl: 'https://api.postcodes.io',
    });
    const listing = { ...listingWithCoords }; // explicit coords, no places call
    delete listing.latitude;
    delete listing.longitude;
    listing.approximateLocation = 'SW1'; // bundled -> no fetch either

    // Use an outcode not in the bundled table so postcodes.io is hit.
    await provider.estimateTravel('zz1', listing, 'Walk', 60, 25);
    await provider.estimateTravel('zz1', listing, 'Walk', 60, 25);
    assert.equal(calls, 1);
  });

  it('filters non-London places candidates by the bounding box', async () => {
    let calls = 0;
    const provider = new WeeklyRulesAvailabilityProvider({
      fetchImpl: async (input) => {
        calls += 1;
        return fetchImpl(input);
      },
      postcodesBaseUrl: 'https://api.postcodes.io',
    });
    // 'somewhere vague east london' matches no bundled centroid -> places search.
    const listing = {
      approximateLocation: 'somewhere vague east london',
      locationPrecision: 'borough',
    };
    const estimate = await provider.estimateTravel('sw1', listing, 'Walk', 60, 25);
    assert.equal(calls, 1);
    assert.ok(estimate.distanceMiles > 0);
    assert.ok(estimate.distanceMiles < 5, 'should resolve to the London candidate, not Edinburgh');
  });

  it('rejects outcode lookups outside the London bounding box', async () => {
    const provider = new WeeklyRulesAvailabilityProvider({
      fetchImpl: async () => ({ ok: true, json: async () => ({ result: edinburghResult }) }),
      postcodesBaseUrl: 'https://api.postcodes.io',
    });
    await assert.rejects(
      () => provider.estimateTravel('zz9', listingWithCoords, 'Walk', 60, 25),
      /origin/,
    );
  });
});

describe('getAvailableWindows (Europe/London DST accuracy)', () => {
  const provider = new WeeklyRulesAvailabilityProvider({ handoffBufferMinutes: 15 });
  const thursdayProfile = makeProfile({
    weeklyWindows: [
      { dayOfWeek: 4, startHHMM: '18:00', endHHMM: '20:00', tz: 'Europe/London' },
    ],
  });
  const allDay = {
    startIso: '2026-01-15T00:00:00Z',
    endIso: '2026-01-15T23:59:59Z',
  };

  it('winter GMT maps to identical UTC offsets', async () => {
    const windows = await provider.getAvailableWindows(
      thursdayProfile,
      allDay,
      30,
    );
    assert.deepEqual(windows, [
      { startIso: '2026-01-15T18:30:00.000Z', endIso: '2026-01-15T19:30:00.000Z' },
    ]);
  });

  it('summer BST shifts local 18:00-20:00 to 17:00-19:00 UTC', async () => {
    const windows = await provider.getAvailableWindows(
      thursdayProfile,
      { startIso: '2026-07-16T00:00:00Z', endIso: '2026-07-16T23:59:59Z' },
      30,
    );
    assert.deepEqual(windows, [
      { startIso: '2026-07-16T17:30:00.000Z', endIso: '2026-07-16T18:30:00.000Z' },
    ]);
  });

  it('spring-forward boundary 2026-03-29 maps 10:00-12:00 BST to 09:00-11:00 UTC', async () => {
    const sundayProfile = makeProfile({
      weeklyWindows: [
        { dayOfWeek: 0, startHHMM: '10:00', endHHMM: '12:00', tz: 'Europe/London' },
      ],
    });
    const windows = await provider.getAvailableWindows(
      sundayProfile,
      { startIso: '2026-03-29T00:00:00Z', endIso: '2026-03-29T23:59:59Z' },
      30,
    );
    assert.deepEqual(windows, [
      { startIso: '2026-03-29T09:30:00.000Z', endIso: '2026-03-29T10:30:00.000Z' },
    ]);
  });

  it('window shorter than 2 * travel + handoff is excluded', async () => {
    const shortProfile = makeProfile({
      weeklyWindows: [
        { dayOfWeek: 4, startHHMM: '18:00', endHHMM: '18:20', tz: 'Europe/London' },
      ],
    });
    const windows = await provider.getAvailableWindows(
      shortProfile,
      allDay,
      30,
    );
    assert.deepEqual(windows, []);
  });

  it('clips windows to the date range and still enforces the minimum duration', async () => {
    const windows = await provider.getAvailableWindows(
      thursdayProfile,
      { startIso: '2026-01-15T18:30:00Z', endIso: '2026-01-15T20:00:00Z' },
      30,
    );
    assert.deepEqual(windows, [
      { startIso: '2026-01-15T19:00:00.000Z', endIso: '2026-01-15T19:30:00.000Z' },
    ]);
  });

  it('returns an empty array when no weekday matches', async () => {
    const noMatch = makeProfile({
      weeklyWindows: [
        { dayOfWeek: 6, startHHMM: '10:00', endHHMM: '12:00', tz: 'Europe/London' },
      ],
    });
    const windows = await provider.getAvailableWindows(noMatch, allDay, 30);
    assert.deepEqual(windows, []);
  });
});

describe('londonLocalToUtcMs', () => {
  it('winter and summer offsets for 18:00', () => {
    const winter = londonLocalToUtcMs(2026, 1, 15, 18, 0);
    const summer = londonLocalToUtcMs(2026, 7, 16, 18, 0);
    assert.equal(new Date(winter).toISOString(), '2026-01-15T18:00:00.000Z');
    assert.equal(new Date(summer).toISOString(), '2026-07-16T17:00:00.000Z');
  });

  it('spring forward: 2026-03-29 10:00 London = 09:00 UTC', () => {
    assert.equal(
      new Date(londonLocalToUtcMs(2026, 3, 29, 10, 0)).toISOString(),
      '2026-03-29T09:00:00.000Z',
    );
  });
});
