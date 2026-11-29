import { createHmac } from 'crypto';
import { stripeForm, verifyStripeSignature } from './stripe.client';

describe('stripeForm', () => {
  it('encodes nested objects and arrays', () => {
    const out = stripeForm({ mode: 'payment', line_items: [{ quantity: 1, price_data: { unit_amount: 1000 } }], skip: undefined });
    expect(out).toEqual(['mode=payment', 'line_items%5B0%5D%5Bquantity%5D=1', 'line_items%5B0%5D%5Bprice_data%5D%5Bunit_amount%5D=1000']);
  });
});

describe('verifyStripeSignature', () => {
  const secret = 'whsec_test';
  const body = '{"id":"evt_1"}';
  const now = 1_800_000_000_000;
  const t = Math.floor(now / 1000);
  const sig = createHmac('sha256', secret).update(`${t}.${body}`).digest('hex');

  it('accepts a valid signature', () => {
    expect(verifyStripeSignature(body, `t=${t},v1=${sig}`, secret, 300, now)).toBe(true);
  });

  it('rejects a changed body, a wrong secret or an old event', () => {
    expect(verifyStripeSignature(body + ' ', `t=${t},v1=${sig}`, secret, 300, now)).toBe(false);
    expect(verifyStripeSignature(body, `t=${t},v1=${sig}`, 'other', 300, now)).toBe(false);
    expect(verifyStripeSignature(body, `t=${t},v1=${sig}`, secret, 300, now + 600_000)).toBe(false);
    expect(verifyStripeSignature(body, undefined, secret, 300, now)).toBe(false);
  });
});
