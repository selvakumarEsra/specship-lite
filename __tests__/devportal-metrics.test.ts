/**
 * DEVPORTAL-DOC metric catalogue (REQ-DEVPORTAL-012) on the shared fixture
 * `__tests__/fixtures/devportal/figures-fixture.json`, whose expected figures
 * were worked out by hand. The portal's tests load the same file.
 */
import * as fs from 'fs';
import * as path from 'path';
import { describe, expect, it } from 'vitest';
import { computeFigures, median, nearestRank, MIN_SAMPLES } from '../src/telemetry/metrics';
import type { ModelPrice } from '../src/telemetry/policy';
import type { TelemetryEnvelope } from '../src/telemetry/schemas';

interface Fixture {
  window: { from: string; to: string };
  prices: Record<string, ModelPrice>;
  events: TelemetryEnvelope[];
  expected: Record<string, unknown>;
}
const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'devportal', 'figures-fixture.json'), 'utf-8')) as Fixture;
const opts = { from: new Date(fixture.window.from), to: new Date(fixture.window.to), prices: fixture.prices };
const figures = (events: TelemetryEnvelope[] = fixture.events) => computeFigures(events, opts);

/** Deep compare with floats to 9 places. */
function close(actual: unknown, expected: unknown, at = '$'): void {
  if (typeof expected === 'number' && typeof actual === 'number') {
    expect(actual, at).toBeCloseTo(expected, 9);
    return;
  }
  if (expected === null || typeof expected !== 'object') {
    expect(actual, at).toEqual(expected);
    return;
  }
  if (Array.isArray(expected)) {
    expect(Array.isArray(actual), at).toBe(true);
    expect((actual as unknown[]).length, at).toBe(expected.length);
    expected.forEach((v, i) => close((actual as unknown[])[i], v, `${at}[${i}]`));
    return;
  }
  for (const [k, v] of Object.entries(expected)) close((actual as Record<string, unknown>)[k], v, `${at}.${k}`);
}

function reqDevportal012A1(): void {
  close(figures(), fixture.expected);
}

function reqDevportal012A2(): void {
  const base = figures();
  const extra: TelemetryEnvelope[] = fixture.events
    .filter((e) => e.source === 'developer')
    .slice(0, 40)
    .flatMap((e, i) => [
      { ...e, event_id: `ci-${i}`, source: 'ci' as const },
      { ...e, event_id: `test-${i}`, source: 'test' as const },
    ]);
  expect(figures([...fixture.events, ...extra])).toEqual(base);
}

function reqDevportal012A3(): void {
  const base = figures();
  const stripped = figures(fixture.events.filter((e) => !e.schema.startsWith('specship.text/') && !e.schema.startsWith('specship.tool/')));
  expect({ ...stripped, events: 0, tool_health: {} }).toEqual({ ...base, events: 0, tool_health: {} });
  expect(stripped.tool_health).toEqual({});
}

function reqDevportal012A4(): void {
  const f = figures();
  expect(MIN_SAMPLES).toBe(5);
  // 4 active developers: per-developer-week throughput is insufficient data.
  expect(f.throughput.verified_per_developer_week).toEqual({ value: null, samples: 4 });
  // One drift repaired: time to repair is insufficient data, its count is still given.
  expect(f.rework).toMatchObject({ repaired_events: 1, time_to_repair_days: { value: null, samples: 1 } });
  // REQ-6 has no authored event: left out of lead time and counted.
  expect(f.throughput.lead_time_excluded).toBe(1);
  // An empty slice: counts are zero, every rate is null.
  const empty = computeFigures([], opts);
  expect(empty.adoption.sessions).toBe(0);
  expect(empty.first_pass.first_pass_rate).toEqual({ value: null, samples: 0 });
  expect(empty.cost.cost_per_session).toEqual({ value: null, samples: 0 });
}

describe('REQ-DEVPORTAL-012: metric catalogue', () => {
  it('returns the hand-computed figures on the shared fixture (REQ-DEVPORTAL-012.A1)', reqDevportal012A1);
  it('ci and test events change no figure (REQ-DEVPORTAL-012.A2)', reqDevportal012A2);
  it('text and tool events change only tool health (REQ-DEVPORTAL-012.A3)', reqDevportal012A3);
  it('fewer than 5 samples is insufficient data; lead time counts what it left out (REQ-DEVPORTAL-012.A4)', reqDevportal012A4);
  it('median and nearest-rank percentiles follow the catalogue definitions', () => {
    expect(median([4, 1, 3, 2])).toBe(2.5);
    expect(median([5])).toBe(5);
    expect(median([])).toBeNull();
    expect(nearestRank([1, 2, 2.5, 7, 13], 0.75)).toBe(7);
    expect(nearestRank([10, 20, 30, 40, 50, 60], 0.95)).toBe(60);
    expect(nearestRank([10, 20, 30, 40, 50, 60], 0.5)).toBe(30);
  });
});
