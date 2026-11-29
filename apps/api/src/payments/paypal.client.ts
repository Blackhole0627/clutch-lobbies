import { Injectable } from '@nestjs/common';
import { env } from '../common/env';

/** Item statuses after which a PayPal payout will not change any more. */
export const PAYPAL_PAYOUT_FAILED = ['FAILED', 'RETURNED', 'BLOCKED', 'REFUNDED', 'REVERSED', 'DENIED'];

/** Thin client for the PayPal REST API: deposits (Orders v2) and withdrawals (Payouts). */
@Injectable()
export class PaypalClient {
  private token: { value: string; expiresAt: number } | null = null;

  get configured() {
    return Boolean(env.paypalClientId && env.paypalClientSecret);
  }

  private async accessToken() {
    if (this.token && this.token.expiresAt > Date.now() + 60_000) return this.token.value;
    const res = await fetch(`${env.paypalApi}/v1/oauth2/token`, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${Buffer.from(`${env.paypalClientId}:${env.paypalClientSecret}`).toString('base64')}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: 'grant_type=client_credentials',
    });
    const data: any = await res.json().catch(() => ({}));
    if (!res.ok || !data.access_token) throw new Error(`PayPal auth HTTP ${res.status}`);
    this.token = { value: data.access_token, expiresAt: Date.now() + Number(data.expires_in ?? 300) * 1000 };
    return this.token.value;
  }

  private async request(method: string, path: string, body?: unknown, requestId?: string) {
    const res = await fetch(`${env.paypalApi}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${await this.accessToken()}`,
        'Content-Type': 'application/json',
        ...(requestId ? { 'PayPal-Request-Id': requestId } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data: any = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`PayPal HTTP ${res.status}: ${data?.message ?? data?.name ?? 'erro'}`);
    return data;
  }

  /** Creates an order for exactly `amountUsd` and returns the page where the player approves it. */
  async createOrder(params: { amountUsd: string; reference: string; returnUrl: string; cancelUrl: string }) {
    const data = await this.request(
      'POST',
      '/v2/checkout/orders',
      {
        intent: 'CAPTURE',
        purchase_units: [
          {
            reference_id: params.reference,
            custom_id: params.reference,
            description: 'Depósito na carteira Clutch Lobbies',
            amount: { currency_code: 'USD', value: params.amountUsd },
          },
        ],
        payment_source: {
          paypal: {
            experience_context: {
              brand_name: 'Clutch Lobbies',
              user_action: 'PAY_NOW',
              shipping_preference: 'NO_SHIPPING',
              return_url: params.returnUrl,
              cancel_url: params.cancelUrl,
            },
          },
        },
      },
      `order-${params.reference}`,
    );
    const approve = (data.links ?? []).find((l: any) => l.rel === 'payer-action' || l.rel === 'approve');
    return { id: String(data.id), url: String(approve?.href ?? '') };
  }

  /** Captures an approved order. Returns the captured amount and the reference we sent. */
  async captureOrder(orderId: string, reference: string): Promise<{ status: string; amountUsd: number; reference: string | null; captureId: string | null }> {
    let data: any;
    try {
      data = await this.request('POST', `/v2/checkout/orders/${encodeURIComponent(orderId)}/capture`, {}, `capture-${reference}`);
    } catch (e) {
      // already captured (e.g. second click): read the order instead
      if (!String((e as Error).message).includes('422')) throw e;
      data = await this.request('GET', `/v2/checkout/orders/${encodeURIComponent(orderId)}`);
    }
    const unit = data.purchase_units?.[0] ?? {};
    const capture = unit.payments?.captures?.[0];
    return {
      status: String(data.status),
      amountUsd: Number(capture?.amount?.value ?? unit.amount?.value ?? 0),
      reference: unit.custom_id ?? unit.reference_id ?? null,
      captureId: capture?.id ?? null,
    };
  }

  /** Sends USD to the player's PayPal e-mail. */
  async createPayout(params: { amountUsd: string; email: string; reference: string }) {
    const id = params.reference.replace(/-/g, '');
    const data = await this.request('POST', '/v1/payments/payouts', {
      sender_batch_header: {
        sender_batch_id: id,
        recipient_type: 'EMAIL',
        email_subject: 'Seu saque da Clutch Lobbies chegou',
        email_message: 'Pagamento do seu saque na Clutch Lobbies.',
      },
      items: [
        {
          recipient_type: 'EMAIL',
          receiver: params.email,
          sender_item_id: id,
          note: 'Saque Clutch Lobbies',
          amount: { currency: 'USD', value: params.amountUsd },
        },
      ],
    });
    return String(data.batch_header?.payout_batch_id);
  }

  /** Status of the single item in a payout batch (SUCCESS, PENDING, UNCLAIMED, FAILED...). */
  async payoutStatus(batchId: string): Promise<{ status: string; itemId: string | null; error: string | null }> {
    const data = await this.request('GET', `/v1/payments/payouts/${encodeURIComponent(batchId)}`);
    const item = data.items?.[0];
    return {
      status: String(item?.transaction_status ?? data.batch_header?.batch_status ?? 'PENDING'),
      itemId: item?.payout_item_id ?? null,
      error: item?.errors?.message ?? item?.errors?.name ?? null,
    };
  }
}
