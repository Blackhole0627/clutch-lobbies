import { Injectable } from '@nestjs/common';
import { createHmac, timingSafeEqual } from 'crypto';
import { env } from '../common/env';

const STRIPE_API = 'https://api.stripe.com';

/** Encodes nested objects the way the Stripe API expects (a[b][c]=v). */
export function stripeForm(data: Record<string, unknown>, prefix = ''): string[] {
  const out: string[] = [];
  for (const [k, v] of Object.entries(data)) {
    if (v === undefined || v === null) continue;
    const key = prefix ? `${prefix}[${k}]` : k;
    if (Array.isArray(v)) {
      v.forEach((item, i) => {
        if (item !== null && typeof item === 'object') out.push(...stripeForm(item as Record<string, unknown>, `${key}[${i}]`));
        else out.push(`${encodeURIComponent(`${key}[${i}]`)}=${encodeURIComponent(String(item))}`);
      });
    } else if (typeof v === 'object') {
      out.push(...stripeForm(v as Record<string, unknown>, key));
    } else {
      out.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(v))}`);
    }
  }
  return out;
}

/**
 * Checks the Stripe-Signature header (t=timestamp,v1=hmac) against the raw request body.
 * Rejects events older than `toleranceSec`.
 */
export function verifyStripeSignature(rawBody: string, header: string | undefined, secret: string, toleranceSec = 300, now = Date.now()) {
  if (!header || !secret) return false;
  const parts = header.split(',').map((p) => p.split('='));
  const t = parts.find(([k]) => k === 't')?.[1];
  const signatures = parts.filter(([k]) => k === 'v1').map(([, v]) => v);
  if (!t || !signatures.length) return false;
  if (Math.abs(now / 1000 - Number(t)) > toleranceSec) return false;
  const expected = Buffer.from(createHmac('sha256', secret).update(`${t}.${rawBody}`).digest('hex'));
  return signatures.some((s) => {
    const b = Buffer.from(s ?? '');
    return b.length === expected.length && timingSafeEqual(b, expected);
  });
}

/** Thin client for the Stripe REST API: card deposits (Checkout) and payouts (Connect transfers). */
@Injectable()
export class StripeClient {
  get configured() {
    return Boolean(env.stripeSecretKey);
  }

  private async request(method: string, path: string, body?: Record<string, unknown>, idempotencyKey?: string) {
    const res = await fetch(`${STRIPE_API}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${env.stripeSecretKey}`,
        'Content-Type': 'application/x-www-form-urlencoded',
        ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
      },
      body: body ? stripeForm(body).join('&') : undefined,
    });
    const data: any = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`Stripe HTTP ${res.status}: ${data?.error?.message ?? 'erro'}`);
    return data;
  }

  /** Hosted card checkout for a wallet deposit of exactly `cents` USD. */
  async createCheckout(params: { cents: number; email: string; reference: string; successUrl: string; cancelUrl: string }) {
    const data = await this.request(
      'POST',
      '/v1/checkout/sessions',
      {
        mode: 'payment',
        customer_email: params.email,
        client_reference_id: params.reference,
        metadata: { transactionId: params.reference },
        payment_intent_data: { metadata: { transactionId: params.reference } },
        line_items: [
          {
            quantity: 1,
            price_data: { currency: 'usd', unit_amount: params.cents, product_data: { name: 'Depósito na carteira Clutch Lobbies' } },
          },
        ],
        success_url: params.successUrl,
        cancel_url: params.cancelUrl,
      },
      `checkout-${params.reference}`,
    );
    return { id: String(data.id), url: String(data.url) };
  }

  async getCheckout(id: string): Promise<{ id: string; paymentStatus: string; amountTotal: number; currency: string; reference: string | null }> {
    const data = await this.request('GET', `/v1/checkout/sessions/${encodeURIComponent(id)}`);
    return {
      id: data.id,
      paymentStatus: data.payment_status,
      amountTotal: Number(data.amount_total),
      currency: String(data.currency).toLowerCase(),
      reference: data.client_reference_id ?? data.metadata?.transactionId ?? null,
    };
  }

  /** Express connected account that receives prize withdrawals to the player's bank account. */
  async createAccount(params: { email: string; country: string; userId: string }) {
    const crossBorder = params.country !== env.stripePlatformCountry;
    const data = await this.request(
      'POST',
      '/v1/accounts',
      {
        type: 'express',
        country: params.country,
        email: params.email,
        business_type: 'individual',
        capabilities: crossBorder ? { transfers: { requested: true } } : { transfers: { requested: true }, card_payments: { requested: true } },
        tos_acceptance: crossBorder ? { service_agreement: 'recipient' } : undefined,
        metadata: { userId: params.userId },
      },
      `account-${params.userId}`,
    );
    return String(data.id);
  }

  async onboardingLink(accountId: string, returnUrl: string, refreshUrl: string) {
    const data = await this.request('POST', '/v1/account_links', {
      account: accountId,
      type: 'account_onboarding',
      return_url: returnUrl,
      refresh_url: refreshUrl,
    });
    return String(data.url);
  }

  /** true when the account can receive transfers and Stripe can pay it out to the bank. */
  async accountReady(accountId: string) {
    const data = await this.request('GET', `/v1/accounts/${encodeURIComponent(accountId)}`);
    return Boolean(data.payouts_enabled) && data.capabilities?.transfers === 'active';
  }

  /** Moves USD from the platform balance to the player's connected account (Stripe pays the bank automatically). */
  async transfer(params: { cents: number; accountId: string; reference: string }) {
    const data = await this.request(
      'POST',
      '/v1/transfers',
      { amount: params.cents, currency: 'usd', destination: params.accountId, transfer_group: params.reference, metadata: { transactionId: params.reference } },
      `transfer-${params.reference}`,
    );
    return String(data.id);
  }
}
