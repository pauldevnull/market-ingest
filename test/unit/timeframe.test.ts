import { describe, expect, it } from 'vitest';

import { parseTimeframe } from '../../src/domain/timeframe.js';

describe('parseTimeframe', () => {
  it.each([
    ['1s', 1, 's', 1_000],
    ['1m', 1, 'm', 60_000],
    ['5m', 5, 'm', 5 * 60_000],
    ['15m', 15, 'm', 15 * 60_000],
    ['1h', 1, 'h', 3_600_000],
    ['4h', 4, 'h', 4 * 3_600_000],
    ['1d', 1, 'd', 86_400_000],
    ['1w', 1, 'w', 604_800_000],
  ])('parses %s', (input, quantity, unit, milliseconds) => {
    const tf = parseTimeframe(input);
    expect(tf.code).toBe(input);
    expect(tf.quantity).toBe(quantity);
    expect(tf.unit).toBe(unit);
    expect(tf.milliseconds).toBe(milliseconds);
  });

  it('returns a frozen object', () => {
    const tf = parseTimeframe('1m');
    expect(Object.isFrozen(tf)).toBe(true);
  });

  it.each(['', '1', 'm', '1x', '1.5m', '0m', '-1m', ' 1m', '1m ', '1M'])(
    'rejects invalid input %p',
    (input) => {
      expect(() => parseTimeframe(input)).toThrow(/invalid timeframe/i);
    },
  );
});
