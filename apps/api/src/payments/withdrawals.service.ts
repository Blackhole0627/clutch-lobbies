import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Gateway, Prisma, TransactionStatus, TransactionType } from '@prisma/client';
import { fromCents, toCents } from '../common/money';
import { PrismaService } from '../prisma/prisma.service';
import { SettingsService } from '../settings/settings.service';
import { WalletService } from '../wallet/wallet.service';

/**
 * Withdrawals: the player requests, the amount is locked, the admin pays (PIX / PayPal)
 * and confirms in the panel. Automatic payouts plug in here when the provider approves the account.
 */
@Injectable()
export class WithdrawalsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly wallet: WalletService,
    private readonly settings: SettingsService,
  ) {}

  async request(userId: string, amountUsd: number) {
    const min = await this.settings.get('minWithdrawalUsd');
    if (!Number.isFinite(amountUsd) || amountUsd < min) {
      throw new BadRequestException(`O saque mínimo é de $ ${min.toFixed(2)} USD`);
    }
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    if (!user.isVerified) throw new BadRequestException('Verifique seu nickname antes de sacar');
    const destination = user.countryCode === 'BR' ? user.pixKey : user.payoutEmail ?? user.pixKey;
    if (!destination) {
      throw new BadRequestException(
        user.countryCode === 'BR' ? 'Cadastre sua chave PIX no perfil' : 'Cadastre seu e-mail PayPal no perfil',
      );
    }
    const pending = await this.prisma.transaction.count({
      where: { wallet: { userId }, type: TransactionType.WITHDRAWAL, status: TransactionStatus.PENDING },
    });
    if (pending > 0) throw new BadRequestException('Você já tem um saque em análise');

    const cents = toCents(amountUsd);
    const tx = await this.prisma.$transaction((db) =>
      this.wallet.lock(db, userId, cents, {
        type: TransactionType.WITHDRAWAL,
        gateway: user.countryCode === 'BR' ? Gateway.MERCADOPAGO : Gateway.PAYPAL,
        meta: { destination, method: user.countryCode === 'BR' ? 'PIX' : 'PAYPAL' },
      }),
    );
    await this.wallet.notify(userId);
    return { id: tx.id, amountUsd: fromCents(cents), status: tx.status };
  }

  list(status?: TransactionStatus) {
    return this.prisma.transaction.findMany({
      where: { type: TransactionType.WITHDRAWAL, ...(status ? { status } : {}) },
      orderBy: { createdAt: 'asc' },
      take: 200,
      include: { wallet: { include: { user: { select: { id: true, fullName: true, email: true, nickname: true, countryCode: true } } } } },
    });
  }

  async approve(id: string, reference: string) {
    const userId = await this.prisma.$transaction(async (db) => {
      const tx = await this.findPending(db, id);
      await this.wallet.settleLocked(db, tx.wallet.userId, -toCents(tx.amountUsd));
      await db.transaction.update({
        where: { id },
        data: {
          status: TransactionStatus.COMPLETED,
          gatewayTxId: reference || null,
          meta: { ...((tx.meta as object) ?? {}), paidAt: new Date().toISOString() },
        },
      });
      return tx.wallet.userId;
    });
    await this.wallet.notify(userId);
    return { ok: true };
  }

  async reject(id: string, reason: string) {
    const userId = await this.prisma.$transaction(async (db) => {
      const tx = await this.findPending(db, id);
      await this.wallet.unlock(db, tx.wallet.userId, -toCents(tx.amountUsd));
      await db.transaction.update({
        where: { id },
        data: { status: TransactionStatus.FAILED, meta: { ...((tx.meta as object) ?? {}), rejectReason: reason } },
      });
      return tx.wallet.userId;
    });
    await this.wallet.notify(userId);
    return { ok: true };
  }

  private async findPending(db: Prisma.TransactionClient, id: string) {
    const changed = await db.transaction.updateMany({
      where: { id, type: TransactionType.WITHDRAWAL, status: TransactionStatus.PENDING },
      data: { updatedAt: new Date() },
    });
    if (changed.count === 0) throw new NotFoundException('Saque não encontrado ou já processado');
    return db.transaction.findUniqueOrThrow({ where: { id }, include: { wallet: true } });
  }
}
