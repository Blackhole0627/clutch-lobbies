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

/** 1x1 transparent PNG used as the QR placeholder in simulated mode. */
const PLACEHOLDER_QR =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

@Injectable()
export class PaymentsService {
  private readonly logger = new Logger(PaymentsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly wallet: WalletService,
    private readonly fx: FxService,
    private readonly settings: SettingsService,
    private readonly mp: MercadoPagoClient,
    private readonly realtime: RealtimeGateway,
  ) {}

  get mode() {
    return env.paymentsMode;
  }

  /** Creates a PIX charge in BRL that credits exactly `amountUsd` to the wallet once paid. */
  async createDeposit(userId: string, amountUsd: number) {
    const minDeposit = await this.settings.get('minDepositUsd');
    if (!Number.isFinite(amountUsd) || amountUsd < minDeposit) {
      throw new BadRequestException(`O depósito mínimo é de $ ${minDeposit.toFixed(2)} USD`);
    }
    if (amountUsd > 5000) throw new BadRequestException('Valor máximo por depósito: $ 5000 USD');
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId }, include: { wallet: true } });
    const amountBrl = await this.fx.convert(amountUsd, 'BRL').catch(() => {
      throw new BadRequestException('Cotação do real indisponível no momento, tente novamente');
    });
    const gateway = this.mode === 'mercadopago' ? Gateway.MERCADOPAGO : Gateway.SIMULATED;

    const tx = await this.prisma.transaction.create({
      data: {
        walletId: user.wallet!.id,
        type: TransactionType.DEPOSIT,
        amountUsd: fromCents(toCents(amountUsd)),
        localAmount: amountBrl.toFixed(2),
        localCurrency: 'BRL',
        gateway,
        status: TransactionStatus.PENDING,
      },
    });

    let charge;
    if (gateway === Gateway.MERCADOPAGO) {
      try {
        charge = await this.mp.createPixCharge({
          amountBrl,
          description: `Depósito Clutch Lobbies $ ${amountUsd.toFixed(2)} USD`,
          payerEmail: user.email,
          externalReference: tx.id,
        });
      } catch (e) {
        await this.prisma.transaction.update({
          where: { id: tx.id },
          data: { status: TransactionStatus.FAILED, meta: { error: (e as Error).message } },
        });
        this.logger.error(`PIX charge failed: ${(e as Error).message}`);
        throw new BadRequestException('Não foi possível gerar o PIX agora, tente novamente');
      }
    } else {
      charge = {
        paymentId: `sim-${tx.id}`,
        status: 'pending',
        qrCode: `SIMULADO-PIX-${tx.id}`,
        qrCodeBase64: PLACEHOLDER_QR,
        ticketUrl: null,
        expiresAt: new Date(Date.now() + 30 * 60_000).toISOString(),
      };
    }

    const meta = {
      qrCode: charge.qrCode,
      qrCodeBase64: charge.qrCodeBase64,
      ticketUrl: charge.ticketUrl,
      expiresAt: charge.expiresAt,
    };
    await this.prisma.transaction.update({ where: { id: tx.id }, data: { gatewayTxId: charge.paymentId, meta } });
    return { id: tx.id, amountUsd: fromCents(toCents(amountUsd)), amountBrl, status: 'PENDING', simulated: gateway === Gateway.SIMULATED, ...meta };
  }

  async getDeposit(userId: string, id: string) {
    const tx = await this.prisma.transaction.findUnique({ where: { id }, include: { wallet: true } });
    if (!tx || tx.wallet.userId !== userId || tx.type !== TransactionType.DEPOSIT) throw new NotFoundException('Depósito não encontrado');
    if (tx.status === TransactionStatus.PENDING && tx.gateway === Gateway.MERCADOPAGO && tx.gatewayTxId) {
      await this.syncMercadoPago(tx.gatewayTxId).catch(() => undefined);
      return this.getDepositRaw(id);
    }
    return this.formatDeposit(tx);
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

  /** Development only: confirms a simulated PIX deposit. */
  async simulateApprove(userId: string, id: string) {
    if (this.mode !== 'simulated') throw new ForbiddenException('Disponível apenas no modo simulado');
    const tx = await this.prisma.transaction.findUnique({ where: { id }, include: { wallet: true } });
    if (!tx || tx.wallet.userId !== userId || tx.gateway !== Gateway.SIMULATED) throw new NotFoundException('Depósito não encontrado');
    await this.complete(id);
    return this.getDepositRaw(id);
  }

  private async complete(id: string) {
    const userId = await this.prisma.$transaction(async (db) => {
      const changed = await db.transaction.updateMany({
        where: { id, status: TransactionStatus.PENDING },
        data: { status: TransactionStatus.COMPLETED },
      });
      if (changed.count === 0) return null;
      const tx = await db.transaction.findUniqueOrThrow({ where: { id }, include: { wallet: true } });
      await db.wallet.update({ where: { id: tx.walletId }, data: { balanceUsd: { increment: tx.amountUsd } } });
      return tx.wallet.userId;
    });
    if (userId) {
      await this.wallet.notify(userId);
      this.realtime.toUser(userId, 'deposit:approved', { id });
    }
  }
}
