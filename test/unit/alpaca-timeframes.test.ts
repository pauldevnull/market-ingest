import { describe, expect, it } from 'vitest';

import { parseTimeframe } from '../../src/domain/timeframe.js';
import { toAlpacaTimeframe } from '../../src/providers/alpaca/timeframes.js';
import { UnsupportedTimeframeError } from '../../src/providers/provider.js';

describe('toAlpacaTimeframe', () => {
  it.each([
    ['1m', '1Min'],
    ['5m', '5Min'],
    ['15m', '15Min'],
    ['30m', '30Min'],
    ['1h', '1Hour'],
    ['4h', '4Hour'],
    ['1d', '1Day'],
    ['1w', '1Week'],
  ])('maps canonical %s to alpaca %s', (canonical, alpaca) => {
    expect(toAlpacaTimeframe(parseTimeframe(canonical))).toBe(alpaca);
  });

  it('throws UnsupportedTimeframeError for timeframes not supported', () => {
    expect(() => toAlpacaTimeframe(parseTimeframe('1s'))).toThrow(UnsupportedTimeframeError);
    expect(() => toAlpacaTimeframe(parseTimeframe('10m'))).toThrow(UnsupportedTimeframeError);
  });
});
