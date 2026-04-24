export type TimeframeUnit = 's' | 'm' | 'h' | 'd' | 'w';

export interface Timeframe {
  readonly code: string;
  readonly quantity: number;
  readonly unit: TimeframeUnit;
  readonly milliseconds: number;
}

const UNIT_MS: Record<TimeframeUnit, number> = {
  s: 1_000,
  m: 60_000,
  h: 3_600_000,
  d: 86_400_000,
  w: 604_800_000,
};

const TIMEFRAME_RE = /^(\d+)([smhdw])$/;

export function parseTimeframe(input: string): Timeframe {
  const match = TIMEFRAME_RE.exec(input);
  if (!match) {
    throw new Error(`Invalid timeframe: "${input}" (expected e.g. "1m", "5m", "1h", "1d", "1w")`);
  }
  const quantity = Number(match[1]);
  const unit = match[2] as TimeframeUnit;
  if (quantity <= 0) {
    throw new Error(`Invalid timeframe: "${input}" (quantity must be positive)`);
  }
  return Object.freeze({
    code: `${quantity.toString()}${unit}`,
    quantity,
    unit,
    milliseconds: quantity * UNIT_MS[unit],
  });
}
