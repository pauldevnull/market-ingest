export interface SeriesKey {
  readonly providerId: number;
  readonly symbol: string;
  readonly timeframe: string;
}

export interface Candle extends SeriesKey {
  readonly openTime: Date;
  readonly closeTime: Date;
  // OHLCV as decimal strings to preserve full NUMERIC precision end-to-end.
  readonly open: string;
  readonly high: string;
  readonly low: string;
  readonly close: string;
  readonly volume: string;
  readonly trades: number | null;
}
