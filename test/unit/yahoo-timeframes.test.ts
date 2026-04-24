import { describe, expect, it } from 'vitest';

import { parseTimeframe } from '../../src/domain/timeframe.js';
import { UnsupportedTimeframeError } from '../../src/providers/provider.js';
import { toYahooInterval } from '../../src/providers/yahoo/timeframes.js';

describe('toYahooInterval', () => {
  it.each([
    ['1m', '1m'],
    ['5m', '5m'],
    ['15m', '15m'],
    ['30m', '30m'],
    ['1h', '1h'],
    ['1d', '1d'],
    ['1w', '1wk'],
  ])('maps canonical %s to yahoo %s', (canonical, yahoo) => {
    expect(toYahooInterval(parseTimeframe(canonical))).toBe(yahoo);
  });

  it('throws UnsupportedTimeframeError for timeframes Yahoo does not serve', () => {
    expect(() => toYahooInterval(parseTimeframe('4h'))).toThrow(UnsupportedTimeframeError);
    expect(() => toYahooInterval(parseTimeframe('3m'))).toThrow(UnsupportedTimeframeError);
  });
});
