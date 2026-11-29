import { Prisma } from '@prisma/client';

type DecimalLike = Prisma.Decimal | string | number | null | undefined;

/** Money is handled in integer cents to avoid floating point errors. */
export function toCents(value: DecimalLike): number {
  if (value === null || value === undefined) return 0;
  return Math.round(Number(value.toString()) * 100);
}

export function fromCents(cents: number): string {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(Math.trunc(cents));
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}

export function percentOf(cents: number, percent: number): number {
  return Math.floor((cents * Math.round(percent * 100)) / 10000);
}
