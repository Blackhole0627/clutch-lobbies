import { Injectable } from '@nestjs/common';
import { createHmac, createPrivateKey, sign, timingSafeEqual } from 'crypto';
import { PixKey } from './pix-key';
import { env } from '../common/env';

const MP_API = 'https://api.mercadopago.com';

export interface PixCharge {
  paymentId: string;
  status: string;
  qrCode: string;
  qrCodeBase64: string;
  ticketUrl: string | null;
  expiresAt: string | null;
}

/** Thin client for the Mercado Pago REST API (PIX payments). */
@Injectable()
export class MercadoPagoClient {
  private async request(method: string, path: string, body?: unknown, idempotencyKey?: string) {
    const payload = body ? JSON.stringify(body) : undefined;
    const res = await fetch(`${MP_API}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${env.mpAccessToken}`,
        'Content-Type': 'application/json',
        ...(idempotencyKey ? { 'X-Idempotency-Key': idempotencyKey } : {}),
        ...(payload && path.startsWith('/v1/payouts') && method === 'POST' ? this.payoutSignature(payload) : {}),
      },
      body: payload,
    });
    const data: any = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`Mercado Pago HTTP ${res.status}: ${data?.message ?? 'erro'}`);
    return data;
  }

  async createPixCharge(params: {
    amountBrl: number;
    description: string;
    payerEmail: string;
    externalReference: string;
  }): Promise<PixCharge> {
    const expires = new Date(Date.now() + 30 * 60_000);
    const data = await this.request(
      'POST',
      '/v1/payments',
      {
        transaction_amount: params.amountBrl,
        description: params.description,
        payment_method_id: 'pix',
        payer: { email: params.payerEmail },
        external_reference: params.externalReference,
        notification_url: `${env.publicApiUrl}/payments/mercadopago/webhook`,
        date_of_expiration: expires.toISOString().replace('Z', '-00:00'),
      },
      params.externalReference,
    );
    const tx = data.point_of_interaction?.transaction_data ?? {};
    return {
      paymentId: String(data.id),
      status: data.status,
      qrCode: tx.qr_code ?? '',
      qrCodeBase64: tx.qr_code_base64 ?? '',
      ticketUrl: tx.ticket_url ?? null,
      expiresAt: data.date_of_expiration ?? null,
    };
  }

  async getPayment(paymentId: string): Promise<{ id: string; status: string; externalReference: string; amount: number }> {
    const data = await this.request('GET', `/v1/payments/${encodeURIComponent(paymentId)}`);
    return {
      id: String(data.id),
      status: data.status,
      externalReference: data.external_reference,
      amount: Number(data.transaction_amount),
    };
  }

  /** Headers for Mercado Pago Payouts: test token, or the Ed25519 body signature required in production. */
  private payoutSignature(payload: string): Record<string, string> {
    if (env.mpPayoutTest) return { 'X-test-token': 'true' };
    if (!env.mpPayoutPrivateKey) return {};
    const signature = sign(null, Buffer.from(payload), createPrivateKey(env.mpPayoutPrivateKey)).toString('base64');
    return { 'X-enforce-signature': 'true', 'X-signature': signature };
  }

  /** Sends a PIX transfer from the platform Mercado Pago balance (Payouts API). */
  async createPixPayout(params: { amountBrl: number; key: PixKey; reference: string }): Promise<{ payoutId: string; transactionId: string | null; status: string }> {
    const ref = params.reference.replace(/-/g, '').slice(0, 50);
    const data = await this.request(
      'POST',
      '/v1/payouts',
      {
        external_reference: ref,
        description: 'Saque Clutch Lobbies',
        config: { notification_url: `${env.publicApiUrl}/payments/mercadopago/payout-webhook` },
        transactions: [
          {
            type: 'pix',
            description: 'Saque Clutch Lobbies',
            external_reference: ref,
            pix: { type: params.key.type, chave: params.key.value },
            amount: { currency: 'BRL', value: params.amountBrl },
          },
        ],
      },
      params.reference,
    );
    return { payoutId: String(data.id), transactionId: data.transactions?.[0]?.id ? String(data.transactions[0].id) : null, status: String(data.status ?? 'created') };
  }

  /** Current status of the PIX transfer: created, approved, success, transaction_in_process, rejected, error, canceled, refunded. */
  async pixPayoutStatus(payoutId: string): Promise<{ status: string; detail: string | null }> {
    const data = await this.request('GET', `/v1/payouts/${encodeURIComponent(payoutId)}/transactions?limit=1&offset=0`);
    const tx = data.transactions?.[0];
    return { status: String(tx?.status ?? 'created'), detail: tx?.status_detail ?? null };
  }

  /**
   * Validates the x-signature header of a webhook.
   * Manifest format documented by Mercado Pago: id:<data.id>;request-id:<x-request-id>;ts:<ts>;
   */
  verifySignature(signature: string | undefined, requestId: string | undefined, dataId: string): boolean {
    if (!env.mpWebhookSecret) return true;
    if (!signature) return false;
    const parts = Object.fromEntries(
      signature.split(',').map((p) => {
        const [k, v] = p.split('=');
        return [k?.trim(), v?.trim()];
      }),
    );
    if (!parts.ts || !parts.v1) return false;
    const manifest = `id:${dataId.toLowerCase()};request-id:${requestId ?? ''};ts:${parts.ts};`;
    const expected = createHmac('sha256', env.mpWebhookSecret).update(manifest).digest('hex');
    const a = Buffer.from(expected);
    const b = Buffer.from(parts.v1);
    return a.length === b.length && timingSafeEqual(a, b);
  }
}
