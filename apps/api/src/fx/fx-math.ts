/** Rounding step per currency, so prices look clean (R$ 11,50 / $ 2.750 ARS). */
export const CURRENCY_STEPS: Record<string, number> = {
  USD: 0.01,
  BRL: 0.5,
  ARS: 50,
  CLP: 50,
  COP: 500,
  PEN: 0.5,
  MXN: 1,
  UYU: 1,
  PYG: 500,
  BOB: 0.5,
};

export const SUPPORTED_CURRENCIES = Object.keys(CURRENCY_STEPS);

/**
 * Converts a USD amount into a clean local price.
 * The spread is added and the value is rounded UP to the currency step,
 * so the platform always receives at least the USD amount after conversion fees.
 */
export function localPrice(usd: number, rate: number, currency: string, spreadPct: number): number {
  if (currency === 'USD') return Math.round(usd * 100) / 100;
  const step = CURRENCY_STEPS[currency] ?? 0.5;
  const raw = usd * rate * (1 + spreadPct / 100);
  const rounded = Math.ceil(raw / step - 1e-9) * step;
  return Math.round(rounded * 100) / 100;
}
