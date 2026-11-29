import { InjectQueue } from '@nestjs/bullmq';
import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Gateway, Prisma, TransactionStatus, TransactionType, User } from '@prisma/client';
import { Queue } from 'bullmq';
import { env } from '../common/env';
import { fromCents, toCents } from '../common/money';
import { FxService } from '../fx/fx.service';
import { PrismaService } from '../prisma/prisma.service';
import { RealtimeGateway } from '../realtime/realtime.gateway';
import { SettingsService } from '../settings/settings.service';
import { WalletService } from '../wallet/wallet.service';
import { MercadoPagoClient } from './mercadopago.client';
import { PAYPAL_PAYOUT_FAILED, PaypalClient } from './paypal.client';
import { parsePixKey } from './pix-key';
import { StripeClient } from './stripe.client';

export const PAYMENTS_QUEUE = 'payments';

export type WithdrawalMethod = 'PIX' | 'PAYPAL' | 'STRIPE';

/**
 * Where a pending withdrawal is (kept in meta.stage, the ledger row stays PENDING and the money locked):
 * REVIEW = waiting for the admin, QUEUED = automatic payout scheduled, SENDING = calling the provider,
 * SENT = accepted by the provider, waiting for confirmation, ERROR = provider call failed (admin decides).
 * Final rows are COMPLETED (stage PAID) or FAILED (money back to the balance).
 */
type Stage = 'REVIEW' | 'QUEUED' | 'SENDING' | 'SENT' | 'ERROR' | 'PAID' | 'FAILED';

const GATEWAY: Record<WithdrawalMethod, Gateway> = { PIX: Gateway.MERCADOPAGO, PAYPAL: Gateway.PAYPAL, STRIPE: Gateway.STRIPE };
const PIX_FAILED = ['rejected', 'error', 'canceled', 'cancelled', 'refunded'];

@Injectable()
export class WithdrawalsService {
  private readonly logger = new Logger(WithdrawalsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly wallet: WalletService,
    private readonly settings: SettingsService,
    private readonly fx: FxService,
    private readonly mp: MercadoPagoClient,
    private readonly paypal: PaypalClient,
    private readonly stripe: StripeClient,
    private readonly realtime: RealtimeGateway,
    @InjectQueue(PAYMENTS_QUEUE) private readonly queue: Queue,
  ) {}

  /** live = provider credentials set, simulated = test payouts, manual = the admin pays by hand. */
  payoutMode(method: WithdrawalMethod): 'live' | 'simulated' | 'manual' {
    const configured = method === 'PIX' ? Boolean(env.mpAccessToken) : method === 'PAYPAL' ? this.paypal.configured : this.stripe.configured;
    if (configured) return 'live';
    return env.paymentsSimulation ? 'simulated' : 'manual';
  }

  withdrawalMethods() {
    return (['PIX', 'PAYPAL', 'STRIPE'] as WithdrawalMethod[])
      .map((method) => ({ method, mode: this.payoutMode(method) }))
      .filter((m) => m.method !== 'STRIPE' || m.mode !== 'manual');
  }

  private destination(user: User, method: WithdrawalMethod): string {
    if (method === 'PIX') {
      const key = parsePixKey(user.pixKey);
      if (!key) throw new BadRequestException('Cadastre uma chave PIX válida no perfil');
      return key.value;
    }
    if (method === 'PAYPAL') {
      if (!user.payoutEmail) throw new BadRequestException('Cadastre seu e-mail PayPal no perfil');
      return user.payoutEmail;
    }
    if (!user.stripeAccountId || !user.stripePayoutsReady) throw new BadRequestException('Conecte sua conta bancária (Stripe) no perfil');
    return user.stripeAccountId;
  }

  async request(userId: string, amountUsd: number, method?: WithdrawalMethod) {
    const s = await this.settings.all();
    if (!Number.isFinite(amountUsd) || amountUsd < s.minWithdrawalUsd) {
      throw new BadRequestException(`O saque mínimo é de $ ${s.minWithdrawalUsd.toFixed(2)} USD`);
    }
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    if (!user.isVerified) throw new BadRequestException('Verifique seu nickname antes de sacar');
    const chosen: WithdrawalMethod = method ?? (user.countryCode === 'BR' ? 'PIX' : user.stripePayoutsReady ? 'STRIPE' : 'PAYPAL');
    const mode = this.payoutMode(chosen);
    if (chosen === 'STRIPE' && mode === 'manual') throw new BadRequestException('Saque por conta bancária indisponível no momento');
    const destination = this.destination(user, chosen);

    const pending = await this.prisma.transaction.count({
      where: { wallet: { userId }, type: TransactionType.WITHDRAWAL, status: TransactionStatus.PENDING },
    });
    if (pending > 0) throw new BadRequestException('Você já tem um saque em andamento');

    const cents = toCents(amountUsd);
    const auto = s.autoWithdrawals && amountUsd <= s.autoWithdrawalMaxUsd && mode !== 'manual';
    const stage: Stage = auto ? 'QUEUED' : 'REVIEW';
    const tx = await this.prisma.$transaction((db) =>
      this.wallet.lock(db, userId, cents, {
        type: TransactionType.WITHDRAWAL,
        gateway: mode === 'simulated' ? Gateway.SIMULATED : GATEWAY[chosen],
        meta: { destination, method: chosen, stage },
      }),
    );
    await this.wallet.notify(userId);
    if (auto) await this.enqueuePayout(tx.id);
    return { id: tx.id, amountUsd: fromCents(cents), status: tx.status, method: chosen, automatic: auto };
  }

  list(status?: TransactionStatus) {
    return this.prisma.transaction.findMany({
      where: { type: TransactionType.WITHDRAWAL, ...(status ? { status } : {}) },
      orderBy: { createdAt: 'asc' },
      take: 200,
      include: { wallet: { include: { user: { select: { id: true, fullName: true, email: true, nickname: true, countryCode: true } } } } },
    });
  }

  enqueuePayout(id: string, delay = 0) {
    return this.queue.add('payout', { id }, { jobId: `payout-${id}-${Date.now()}`, delay, removeOnComplete: true, removeOnFail: 50 });
  }

  private enqueueCheck(id: string, attempt: number) {
    const delay = attempt < 10 ? 30_000 : attempt < 40 ? 120_000 : 600_000;
    return this.queue.add('payout-check', { id, attempt }, { delay, removeOnComplete: true, removeOnFail: 50 });
  }

  /** Moves the withdrawal to `to` only if its current stage is one of `from` (atomic, prevents double payouts). */
  private async claim(id: string, from: Stage[], to: Stage) {
    const rows = await this.prisma.$queryRaw<{ id: string }[]>`
      UPDATE transactions
      SET meta = COALESCE(meta, '{}'::jsonb) || jsonb_build_object('stage', ${to}::text), updated_at = NOW()
      WHERE id = ${id}::uuid AND type = 'WITHDRAWAL' AND status = 'PENDING'
        AND COALESCE(meta->>'stage', 'REVIEW') = ANY(${from}::text[])
      RETURNING id`;
    return rows.length > 0;
  }

  private async patchMeta(id: string, patch: Record<string, unknown>, data: Prisma.TransactionUpdateInput = {}) {
    const tx = await this.prisma.transaction.findUniqueOrThrow({ where: { id } });
    await this.prisma.transaction.update({ where: { id }, data: { ...data, meta: { ...((tx.meta as object) ?? {}), ...patch } as Prisma.InputJsonValue } });
  }

  /** Background job: sends the money through the provider of the chosen method. */
  async payout(id: string) {
    if (!(await this.claim(id, ['QUEUED', 'REVIEW', 'ERROR'], 'SENDING'))) return;
    const tx = await this.prisma.transaction.findUniqueOrThrow({ where: { id }, include: { wallet: { include: { user: true } } } });
    const meta = (tx.meta ?? {}) as Record<string, any>;
    const method = meta.method as WithdrawalMethod;
    const cents = -toCents(tx.amountUsd);
    try {
      const mode = this.payoutMode(method);
      if (mode === 'simulated') return this.markPaid(id, `SIM-${id.slice(0, 8).toUpperCase()}`);
      if (mode === 'manual') throw new Error('Provedor sem credenciais: pague manualmente');
      const user = tx.wallet.user;
      if (method === 'STRIPE') {
        const transferId = await this.stripe.transfer({ cents, accountId: this.destination(user, 'STRIPE'), reference: id });
        return this.markPaid(id, transferId);
      }
      if (method === 'PAYPAL') {
        const batchId = await this.paypal.createPayout({ amountUsd: fromCents(cents), email: this.destination(user, 'PAYPAL'), reference: id });
        await this.patchMeta(id, { stage: 'SENT', sentAt: new Date().toISOString() }, { gatewayTxId: batchId });
        return this.enqueueCheck(id, 0);
      }
      // PIX in BRL at the market rate of the day
      const rate = (await this.fx.rates()).BRL;
      if (!rate) throw new Error('Cotação do real indisponível');
      const amountBrl = Math.floor((cents / 100) * rate * 100) / 100;
      const key = parsePixKey(user.pixKey);
      if (!key) throw new Error('Chave PIX inválida');
      const payout = await this.mp.createPixPayout({ amountBrl, key, reference: id });
      await this.patchMeta(
        id,
        { stage: 'SENT', sentAt: new Date().toISOString(), payoutTransactionId: payout.transactionId, rate },
        { gatewayTxId: payout.payoutId, localAmount: amountBrl.toFixed(2), localCurrency: 'BRL' },
      );
      return this.enqueueCheck(id, 0);
    } catch (e) {
      const message = (e as Error).message;
      this.logger.error(`Payout ${id} failed: ${message}`);
      await this.patchMeta(id, { stage: 'ERROR', error: message, errorAt: new Date().toISOString() });
    }
  }

  /** Background job: asks the provider whether a sent payout arrived. */
  async check(id: string, attempt = 0) {
    const tx = await this.prisma.transaction.findUnique({ where: { id } });
    const meta = (tx?.meta ?? {}) as Record<string, any>;
    if (!tx || tx.status !== TransactionStatus.PENDING || meta.stage !== 'SENT' || !tx.gatewayTxId) return;
    try {
      if (meta.method === 'PAYPAL') {
        const st = await this.paypal.payoutStatus(tx.gatewayTxId);
        if (st.status === 'SUCCESS') return this.markPaid(id, st.itemId ?? tx.gatewayTxId);
        if (PAYPAL_PAYOUT_FAILED.includes(st.status)) return this.markFailed(id, `PayPal: ${st.error ?? st.status}`);
        if (st.status === 'UNCLAIMED') await this.patchMeta(id, { providerStatus: 'UNCLAIMED' });
      } else if (meta.method === 'PIX') {
        const st = await this.mp.pixPayoutStatus(tx.gatewayTxId);
        if (st.status === 'success') return this.markPaid(id, meta.payoutTransactionId ?? tx.gatewayTxId);
        if (PIX_FAILED.includes(st.status)) return this.markFailed(id, `PIX: ${st.detail ?? st.status}`);
      }
    } catch (e) {
      this.logger.warn(`Payout check ${id} failed: ${(e as Error).message}`);
    }
    if (attempt < 60) await this.enqueueCheck(id, attempt + 1);
  }

  /** Periodic safety net: re-checks sent payouts and re-queues scheduled ones whose job was lost. */
  async sweep() {
    // a provider call interrupted by a restart: the admin checks the provider and retries (idempotent) or rejects
    await this.prisma.$executeRaw`
      UPDATE transactions
      SET meta = meta || jsonb_build_object('stage', 'ERROR', 'error', 'Envio interrompido: confira no provedor antes de tentar de novo'), updated_at = NOW()
      WHERE type = 'WITHDRAWAL' AND status = 'PENDING' AND meta->>'stage' = 'SENDING' AND updated_at < NOW() - INTERVAL '10 minutes'`;
    const rows = await this.prisma.$queryRaw<{ id: string; stage: string }[]>`
      SELECT id, meta->>'stage' AS stage FROM transactions
      WHERE type = 'WITHDRAWAL' AND status = 'PENDING' AND meta->>'stage' IN ('SENT', 'QUEUED')
        AND updated_at < NOW() - INTERVAL '2 minutes'
      LIMIT 200`;
    for (const r of rows) {
      if (r.stage === 'SENT') await this.check(r.id, 60);
      else await this.enqueuePayout(r.id);
    }
  }

  private async markPaid(id: string, reference: string) {
    const userId = await this.prisma.$transaction(async (db) => {
      const tx = await db.transaction.findUniqueOrThrow({ where: { id }, include: { wallet: true } });
      if (tx.status !== TransactionStatus.PENDING) return null;
      const changed = await db.transaction.updateMany({ where: { id, status: TransactionStatus.PENDING }, data: { status: TransactionStatus.COMPLETED } });
      if (changed.count === 0) return null;
      await this.wallet.settleLocked(db, tx.wallet.userId, -toCents(tx.amountUsd));
      await db.transaction.update({
        where: { id },
        data: { gatewayTxId: reference || tx.gatewayTxId, meta: { ...((tx.meta as object) ?? {}), stage: 'PAID', paidAt: new Date().toISOString() } },
      });
      return tx.wallet.userId;
    });
    if (userId) {
      await this.wallet.notify(userId);
      this.realtime.toUser(userId, 'withdrawal:paid', { id });
    }
  }

  private async markFailed(id: string, reason: string) {
    const userId = await this.prisma.$transaction(async (db) => {
      const tx = await db.transaction.findUniqueOrThrow({ where: { id }, include: { wallet: true } });
      const changed = await db.transaction.updateMany({ where: { id, status: TransactionStatus.PENDING }, data: { status: TransactionStatus.FAILED } });
      if (changed.count === 0) return null;
      await this.wallet.unlock(db, tx.wallet.userId, -toCents(tx.amountUsd));
      await db.transaction.update({ where: { id }, data: { meta: { ...((tx.meta as object) ?? {}), stage: 'FAILED', rejectReason: reason } } });
      return tx.wallet.userId;
    });
    if (userId) {
      await this.wallet.notify(userId);
      this.realtime.toUser(userId, 'withdrawal:failed', { id, reason });
    }
  }

  // ------------------------------------------------------------------ admin actions

  /** Admin paid by hand (outside the platform) and records the reference. */
  async approve(id: string, reference: string) {
    if (!(await this.claim(id, ['REVIEW', 'ERROR', 'QUEUED'], 'SENDING'))) throw new NotFoundException('Saque não encontrado ou já em processamento');
    await this.markPaid(id, reference || 'MANUAL');
    return { ok: true };
  }

  /** Admin approves a withdrawal waiting for review and lets the provider pay it automatically. */
  async payNow(id: string) {
    const tx = await this.prisma.transaction.findUnique({ where: { id } });
    const meta = (tx?.meta ?? {}) as Record<string, any>;
    if (!tx || tx.status !== TransactionStatus.PENDING) throw new NotFoundException('Saque não encontrado ou já processado');
    if (this.payoutMode(meta.method) === 'manual') throw new BadRequestException('Este método não tem pagamento automático configurado');
    if (!(await this.claim(id, ['REVIEW', 'ERROR'], 'QUEUED'))) throw new BadRequestException('O saque já está em processamento');
    await this.enqueuePayout(id);
    return { ok: true };
  }

  async reject(id: string, reason: string) {
    if (!(await this.claim(id, ['REVIEW', 'ERROR', 'QUEUED'], 'SENDING'))) throw new NotFoundException('Saque não encontrado ou já em processamento');
    await this.markFailed(id, reason);
    return { ok: true };
  }
}
