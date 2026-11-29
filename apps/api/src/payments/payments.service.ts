import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Gateway, Prisma, TransactionStatus, TransactionType } from '@prisma/client';
import { env } from '../common/env';
import { fromCents, toCents } from '../common/money';
import { FxService } from '../fx/fx.service';
import { PrismaService } from '../prisma/prisma.service';
import { RealtimeGateway } from '../realtime/realtime.gateway';
import { SettingsService } from '../settings/settings.service';
import { WalletService } from '../wallet/wallet.service';
import { MercadoPagoClient } from './mercadopago.client';
import { PaypalClient } from './paypal.client';
import { StripeClient, verifyStripeSignature } from './stripe.client';

/** 1x1 transparent PNG used as the QR placeholder in simulated mode. */
const PLACEHOLDER_QR =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

export type DepositMethod = 'PIX' | 'CARD' | 'PAYPAL';
export type MethodMode = 'live' | 'simulated' | 'off';

const LIVE_GATEWAY: Record<DepositMethod, Gateway> = { PIX: Gateway.MERCADOPAGO, CARD: Gateway.STRIPE, PAYPAL: Gateway.PAYPAL };

@Injectable()
export class PaymentsService {
  private readonly logger = new Logger(PaymentsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly wallet: WalletService,
    private readonly fx: FxService,
    private readonly settings: SettingsService,
    private readonly mp: MercadoPagoClient,
    private readonly stripe: StripeClient,
    private readonly paypal: PaypalClient,
    private readonly realtime: RealtimeGateway,
  ) {}

  /** PIX mode, kept for the health check. */
  get mode() {
    return env.paymentsMode;
  }

  /** live = real provider, simulated = test payments, off = no credentials in production. */
  methodMode(method: DepositMethod): MethodMode {
    const configured = method === 'PIX' ? Boolean(env.mpAccessToken) : method === 'CARD' ? this.stripe.configured : this.paypal.configured;
    if (configured) return 'live';
    return env.paymentsSimulation ? 'simulated' : 'off';
  }

  depositMethods() {
    return (['PIX', 'CARD', 'PAYPAL'] as DepositMethod[]).map((method) => ({ method, mode: this.methodMode(method) })).filter((m) => m.mode !== 'off');
  }

  /**
   * Creates a deposit that credits exactly `amountUsd` once paid:
   * PIX charges the converted BRL amount (with the spread), card and PayPal charge USD.
   */
  async createDeposit(userId: string, amountUsd: number, method: DepositMethod = 'PIX') {
    const minDeposit = await this.settings.get('minDepositUsd');
    if (!Number.isFinite(amountUsd) || amountUsd < minDeposit) {
      throw new BadRequestException(`O depósito mínimo é de $ ${minDeposit.toFixed(2)} USD`);
    }
    if (amountUsd > 5000) throw new BadRequestException('Valor máximo por depósito: $ 5000 USD');
    const mode = this.methodMode(method);
    if (mode === 'off') throw new BadRequestException('Forma de pagamento indisponível no momento');
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId }, include: { wallet: true } });
    const cents = toCents(amountUsd);
    const amountBrl =
      method === 'PIX'
        ? await this.fx.convert(amountUsd, 'BRL').catch(() => {
            throw new BadRequestException('Cotação do real indisponível no momento, tente novamente');
          })
        : null;
    const gateway = mode === 'live' ? LIVE_GATEWAY[method] : Gateway.SIMULATED;

    const tx = await this.prisma.transaction.create({
      data: {
        walletId: user.wallet!.id,
        type: TransactionType.DEPOSIT,
        amountUsd: fromCents(cents),
        localAmount: amountBrl !== null ? amountBrl.toFixed(2) : null,
        localCurrency: amountBrl !== null ? 'BRL' : null,
        gateway,
        status: TransactionStatus.PENDING,
        meta: { method },
      },
    });

    const returnUrl = `${env.webUrl}/carteira?deposito=${tx.id}`;
    const cancelUrl = `${env.webUrl}/carteira?cancelado=1`;
    let gatewayTxId: string;
    let meta: Record<string, unknown> = { method };
    try {
      if (mode === 'simulated') {
        gatewayTxId = `sim-${tx.id}`;
        if (method === 'PIX') {
          meta = { ...meta, qrCode: `SIMULADO-PIX-${tx.id}`, qrCodeBase64: PLACEHOLDER_QR, ticketUrl: null, expiresAt: new Date(Date.now() + 30 * 60_000).toISOString() };
        }
      } else if (method === 'PIX') {
        const charge = await this.mp.createPixCharge({
          amountBrl: amountBrl!,
          description: `Depósito Clutch Lobbies $ ${amountUsd.toFixed(2)} USD`,
          payerEmail: user.email,
          externalReference: tx.id,
        });
        gatewayTxId = charge.paymentId;
        meta = { ...meta, qrCode: charge.qrCode, qrCodeBase64: charge.qrCodeBase64, ticketUrl: charge.ticketUrl, expiresAt: charge.expiresAt };
      } else if (method === 'CARD') {
        const session = await this.stripe.createCheckout({ cents, email: user.email, reference: tx.id, successUrl: returnUrl, cancelUrl });
        gatewayTxId = session.id;
        meta = { ...meta, redirectUrl: session.url };
      } else {
        const order = await this.paypal.createOrder({ amountUsd: fromCents(cents), reference: tx.id, returnUrl, cancelUrl });
        gatewayTxId = order.id;
        meta = { ...meta, redirectUrl: order.url };
      }
    } catch (e) {
      await this.prisma.transaction.update({
        where: { id: tx.id },
        data: { status: TransactionStatus.FAILED, meta: { method, error: (e as Error).message } },
      });
      this.logger.error(`${method} deposit failed: ${(e as Error).message}`);
      throw new BadRequestException('Não foi possível iniciar o pagamento agora, tente novamente');
    }

    await this.prisma.transaction.update({ where: { id: tx.id }, data: { gatewayTxId, meta: meta as Prisma.InputJsonValue } });
    return { id: tx.id, amountUsd: fromCents(cents), amountBrl, status: 'PENDING', simulated: mode === 'simulated', ...meta };
  }

  async getDeposit(userId: string, id: string) {
    const tx = await this.ownDeposit(userId, id);
    if (tx.status === TransactionStatus.PENDING && tx.gatewayTxId) {
      if (tx.gateway === Gateway.MERCADOPAGO) await this.syncMercadoPago(tx.gatewayTxId).catch(() => undefined);
      if (tx.gateway === Gateway.STRIPE) await this.syncStripe(tx.gatewayTxId).catch(() => undefined);
      return this.getDepositRaw(id);
    }
    return this.formatDeposit(tx);
  }

  /** Called when the player comes back from Stripe or PayPal: confirms (PayPal: captures) the payment. */
  async confirmDeposit(userId: string, id: string) {
    const tx = await this.ownDeposit(userId, id);
    if (tx.status !== TransactionStatus.PENDING || !tx.gatewayTxId) return this.formatDeposit(tx);
    if (tx.gateway === Gateway.STRIPE) await this.syncStripe(tx.gatewayTxId);
    else if (tx.gateway === Gateway.PAYPAL) {
      const capture = await this.paypal.captureOrder(tx.gatewayTxId, tx.id).catch((e) => {
        this.logger.warn(`PayPal capture failed for ${tx.id}: ${(e as Error).message}`);
        return null;
      });
      if (capture && capture.status === 'COMPLETED' && capture.reference === tx.id && Math.abs(capture.amountUsd - Number(tx.amountUsd)) < 0.005) {
        await this.complete(tx.id, { captureId: capture.captureId });
      }
    } else if (tx.gateway === Gateway.MERCADOPAGO) await this.syncMercadoPago(tx.gatewayTxId).catch(() => undefined);
    return this.getDepositRaw(id);
  }

  private async ownDeposit(userId: string, id: string) {
    const tx = await this.prisma.transaction.findUnique({ where: { id }, include: { wallet: true } });
    if (!tx || tx.wallet.userId !== userId || tx.type !== TransactionType.DEPOSIT) throw new NotFoundException('Depósito não encontrado');
    return tx;
  }

  private async getDepositRaw(id: string) {
    return this.formatDeposit(await this.prisma.transaction.findUniqueOrThrow({ where: { id } }));
  }

  private formatDeposit(tx: { id: string; amountUsd: Prisma.Decimal; localAmount: Prisma.Decimal | null; status: TransactionStatus; meta: Prisma.JsonValue; gateway: Gateway }) {
    return {
      id: tx.id,
      amountUsd: tx.amountUsd.toFixed(2),
      amountBrl: tx.localAmount ? Number(tx.localAmount) : null,
      status: tx.status,
      simulated: tx.gateway === Gateway.SIMULATED,
      ...((tx.meta as Record<string, unknown>) ?? {}),
    };
  }

  /** Called by the webhook (or by polling): confirms the payment on Mercado Pago and credits the wallet once. */
  async syncMercadoPago(paymentId: string) {
    const payment = await this.mp.getPayment(paymentId);
    if (!payment.externalReference) return;
    const tx = await this.prisma.transaction.findUnique({ where: { id: payment.externalReference }, include: { wallet: true } });
    if (!tx || tx.gatewayTxId !== payment.id || tx.status !== TransactionStatus.PENDING) return;

    if (payment.status === 'approved') {
      if (tx.localAmount && Math.abs(payment.amount - Number(tx.localAmount)) > 0.01) {
        this.logger.error(`Amount mismatch on payment ${payment.id}`);
        return;
      }
      await this.complete(tx.id);
    } else if (['rejected', 'cancelled', 'refunded', 'charged_back'].includes(payment.status)) {
      await this.prisma.transaction.updateMany({
        where: { id: tx.id, status: TransactionStatus.PENDING },
        data: { status: TransactionStatus.FAILED },
      });
    }
  }

  /** Confirms a Stripe Checkout session and credits the wallet once (exact USD amount required). */
  async syncStripe(sessionId: string) {
    const session = await this.stripe.getCheckout(sessionId);
    if (!session.reference) return;
    const tx = await this.prisma.transaction.findUnique({ where: { id: session.reference } });
    if (!tx || tx.gatewayTxId !== session.id || tx.status !== TransactionStatus.PENDING) return;
    if (session.paymentStatus !== 'paid') return;
    if (session.currency !== 'usd' || session.amountTotal !== toCents(tx.amountUsd)) {
      this.logger.error(`Amount mismatch on Stripe session ${session.id}`);
      return;
    }
    await this.complete(tx.id);
  }

  /** Stripe webhook: card payments and Connect account updates. */
  async handleStripeWebhook(rawBody: string, signature: string | undefined) {
    if (!verifyStripeSignature(rawBody, signature, env.stripeWebhookSecret)) throw new ForbiddenException('Assinatura inválida');
    const event = JSON.parse(rawBody);
    const obj = event.data?.object ?? {};
    if (event.type === 'checkout.session.completed' || event.type === 'checkout.session.async_payment_succeeded') {
      await this.syncStripe(obj.id);
    } else if (event.type === 'account.updated' && obj.id) {
      const ready = Boolean(obj.payouts_enabled) && obj.capabilities?.transfers === 'active';
      await this.prisma.user.updateMany({ where: { stripeAccountId: obj.id }, data: { stripePayoutsReady: ready } });
    }
    return { ok: true };
  }

  /** Starts (or resumes) the Stripe onboarding so the player can withdraw to a bank account. */
  async connectStripe(userId: string) {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    if (!this.stripe.configured) {
      if (!env.paymentsSimulation) throw new BadRequestException('Saque por conta bancária indisponível no momento');
      await this.prisma.user.update({ where: { id: userId }, data: { stripeAccountId: `sim_acct_${userId}`, stripePayoutsReady: true } });
      return { url: null, simulated: true };
    }
    let accountId = user.stripeAccountId;
    if (!accountId) {
      accountId = await this.stripe.createAccount({ email: user.email, country: user.countryCode, userId });
      await this.prisma.user.update({ where: { id: userId }, data: { stripeAccountId: accountId, stripePayoutsReady: false } });
    }
    const url = await this.stripe.onboardingLink(accountId, `${env.webUrl}/perfil?stripe=ok`, `${env.webUrl}/perfil?stripe=refazer`);
    return { url, simulated: false };
  }

  /** Re-reads the connected account on Stripe (after the player returns from onboarding). */
  async stripeStatus(userId: string) {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    let ready = user.stripePayoutsReady;
    if (user.stripeAccountId && this.stripe.configured && !user.stripeAccountId.startsWith('sim_')) {
      ready = await this.stripe.accountReady(user.stripeAccountId).catch(() => ready);
      if (ready !== user.stripePayoutsReady) await this.prisma.user.update({ where: { id: userId }, data: { stripePayoutsReady: ready } });
    }
    return { connected: Boolean(user.stripeAccountId), ready };
  }

  /** Test mode only: confirms a simulated deposit. */
  async simulateApprove(userId: string, id: string) {
    if (!env.paymentsSimulation) throw new ForbiddenException('Disponível apenas no modo de testes');
    const tx = await this.ownDeposit(userId, id);
    if (tx.gateway !== Gateway.SIMULATED) throw new NotFoundException('Depósito não encontrado');
    await this.complete(id);
    return this.getDepositRaw(id);
  }

  private async complete(id: string, extraMeta?: Record<string, unknown>) {
    const userId = await this.prisma.$transaction(async (db) => {
      const changed = await db.transaction.updateMany({
        where: { id, status: TransactionStatus.PENDING },
        data: { status: TransactionStatus.COMPLETED },
      });
      if (changed.count === 0) return null;
      const tx = await db.transaction.findUniqueOrThrow({ where: { id }, include: { wallet: true } });
      if (extraMeta) {
        await db.transaction.update({ where: { id }, data: { meta: { ...((tx.meta as object) ?? {}), ...extraMeta } as Prisma.InputJsonValue } });
      }
      await db.wallet.update({ where: { id: tx.walletId }, data: { balanceUsd: { increment: tx.amountUsd } } });
      return tx.wallet.userId;
    });
    if (userId) {
      await this.wallet.notify(userId);
      this.realtime.toUser(userId, 'deposit:approved', { id });
    }
  }
}
