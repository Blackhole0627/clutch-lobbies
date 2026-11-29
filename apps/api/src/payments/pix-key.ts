export type PixKeyType = 'EMAIL' | 'PHONE' | 'CPF' | 'CNPJ' | 'PIX_CODE';

export interface PixKey {
  type: PixKeyType;
  /** Value in the format Mercado Pago expects for the type. */
  value: string;
}

function validCpf(d: string) {
  if (!/^\d{11}$/.test(d) || /^(\d)\1{10}$/.test(d)) return false;
  const calc = (len: number) => {
    let sum = 0;
    for (let i = 0; i < len; i++) sum += Number(d[i]) * (len + 1 - i);
    const r = (sum * 10) % 11;
    return r === 10 ? 0 : r;
  };
  return calc(9) === Number(d[9]) && calc(10) === Number(d[10]);
}

function validCnpj(d: string) {
  if (!/^\d{14}$/.test(d) || /^(\d)\1{13}$/.test(d)) return false;
  const calc = (len: number) => {
    const weights = len === 12 ? [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2] : [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
    const sum = weights.reduce((s, w, i) => s + w * Number(d[i]), 0);
    const r = sum % 11;
    return r < 2 ? 0 : 11 - r;
  };
  return calc(12) === Number(d[12]) && calc(13) === Number(d[13]);
}

/**
 * Detects the PIX key type. Phones must start with + (e.g. +5511999998888) so they are not
 * confused with a CPF, which is the same length.
 */
export function parsePixKey(raw: string | null | undefined): PixKey | null {
  const key = (raw ?? '').trim();
  if (!key) return null;
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(key)) return { type: 'EMAIL', value: key.toLowerCase() };
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(key)) return { type: 'PIX_CODE', value: key.toLowerCase() };
  if (key.startsWith('+')) {
    const digits = key.replace(/\D/g, '');
    return /^\d{12,13}$/.test(digits) ? { type: 'PHONE', value: `+${digits}` } : null;
  }
  const digits = key.replace(/[.\-\/\s]/g, '');
  if (validCpf(digits)) return { type: 'CPF', value: digits };
  if (validCnpj(digits)) return { type: 'CNPJ', value: digits };
  return null;
}
