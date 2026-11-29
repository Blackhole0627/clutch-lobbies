import { BadRequestException, Injectable } from '@nestjs/common';
import { Gateway, Prisma, TransactionStatus, TransactionType } from '@prisma/client';
import { fromCents, toCents } from '../common/money';
import { PrismaService } from '../prisma/prisma.service';
import { RealtimeGateway } from '../realtime/realtime.gateway';

type Tx = Prisma.TransactionClient;

export interface LedgerEntry {
  type: TransactionType;
  gateway?: Gateway;
  gatewayTxId?: string;
  tournamentId?: string;
  localAmount?: number;
  localCurrency?: string;
  meta?: Prisma.InputJsonValue;
}

/**
 * Every balance change goes through this service and writes a ledger row in the same
 * database transaction, so the balance always matches the sum of the ledger.
 */
@Injectable()
export class WalletService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly realtime: RealtimeGateway,
  ) {}

  async credit(tx: Tx, userId: string, cents: number, entry: LedgerEntry) {
    if (cents <= 0) throw new BadRequestException('Valor inválido');
    const wallet = await tx.wallet.update({
      where: { userId },
      data: { balanceUsd: { increment: fromCents(cents) } },
    });
    return tx.transaction.create({
      data: { walletId: wallet.id, amountUsd: fromCents(cents), status: TransactionStatus.COMPLETED, ...this.entryData(entry) },
    });
  }

  /** Debits only when the balance is enough (atomic conditional update). */
  async debit(tx: Tx, userId: string, cents: number, entry: LedgerEntry) {
    if (cents <= 0) throw new BadRequestException('Valor inválido');
    const updated = await tx.wallet.updateMany({
      where: { userId, balanceUsd: { gte: fromCents(cents) } },
      data: { balanceUsd: { decrement: fromCents(cents) } },
    });
    if (updated.count === 0) throw new BadRequestException('Saldo insuficiente na carteira');
    const wallet = await tx.wallet.findUniqueOrThrow({ where: { userId } });
    return tx.transaction.create({
      data: { walletId: wallet.id, amountUsd: fromCents(-cents), status: TransactionStatus.COMPLETED, ...this.entryData(entry) },
    });
  }

  /** Moves money from the available balance to the locked balance (pending withdrawal). */
  async lock(tx: Tx, userId: string, cents: number, entry: LedgerEntry) {
    const updated = await tx.wallet.updateMany({
      where: { userId, balanceUsd: { gte: fromCents(cents) } },
      data: { balanceUsd: { decrement: fromCents(cents) }, lockedBalanceUsd: { increment: fromCents(cents) } },
    });
    if (updated.count === 0) throw new BadRequestException('Saldo insuficiente na carteira');
    const wallet = await tx.wallet.findUniqueOrThrow({ where: { userId } });
    return tx.transaction.create({
      data: { walletId: wallet.id, amountUsd: fromCents(-cents), status: TransactionStatus.PENDING, ...this.entryData(entry) },
    });
  }

  /** Withdrawal paid: the locked money leaves the platform. */
  async settleLocked(tx: Tx, userId: string, cents: number) {
    const updated = await tx.wallet.updateMany({
      where: { userId, lockedBalanceUsd: { gte: fromCents(cents) } },
      data: { lockedBalanceUsd: { decrement: fromCents(cents) } },
    });
    if (updated.count === 0) throw new BadRequestException('Saldo bloqueado inconsistente');
  }

  /** Withdrawal rejected: the locked money returns to the available balance. */
  async unlock(tx: Tx, userId: string, cents: number) {
    const updated = await tx.wallet.updateMany({
      where: { userId, lockedBalanceUsd: { gte: fromCents(cents) } },
      data: { lockedBalanceUsd: { decrement: fromCents(cents) }, balanceUsd: { increment: fromCents(cents) } },
    });
    if (updated.count === 0) throw new BadRequestException('Saldo bloqueado inconsistente');
  }

  async summary(userId: string) {
    const wallet = await this.prisma.wallet.findUniqueOrThrow({ where: { userId } });
    return {
      balanceUsd: fromCents(toCents(wallet.balanceUsd)),
      lockedBalanceUsd: fromCents(toCents(wallet.lockedBalanceUsd)),
    };
  }

  async history(userId: string, take = 50, cursor?: string) {
    const wallet = await this.prisma.wallet.findUniqueOrThrow({ where: { userId } });
    return this.prisma.transaction.findMany({
      where: { walletId: wallet.id },
      orderBy: { createdAt: 'desc' },
      take: Math.min(take, 100),
      ...(cursor ? { skip: 1, cursor: { id: cursor } } : {}),
      select: {
        id: true,
        type: true,
        amountUsd: true,
        localAmount: true,
        localCurrency: true,
        gateway: true,
        status: true,
        tournamentId: true,
        createdAt: true,
      },
    });
  }

  /** Pushes the new balance to the user's open tabs. */
  async notify(userId: string) {
    this.realtime.toUser(userId, 'wallet:update', await this.summary(userId));
  }

  private entryData(entry: LedgerEntry) {
    return {
      type: entry.type,
      gateway: entry.gateway ?? Gateway.INTERNAL,
      gatewayTxId: entry.gatewayTxId,
      tournamentId: entry.tournamentId,
      localAmount: entry.localAmount !== undefined ? entry.localAmount.toFixed(2) : undefined,
      localCurrency: entry.localCurrency,
      meta: entry.meta,
    };
  }
}
