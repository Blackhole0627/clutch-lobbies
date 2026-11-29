import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  HttpCode,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import { SubscriptionStatus, TransactionType } from '@prisma/client';
import { Transform } from 'class-transformer';
import { IsEmail, IsIn, IsOptional, IsString, Matches, MaxLength } from 'class-validator';
import { AuthUser, CurrentUser, JwtAuthGuard } from '../common/auth';
import { toCents } from '../common/money';
import { SUPPORTED_CURRENCIES } from '../fx/fx-math';
import { PrismaService } from '../prisma/prisma.service';
import { PubgService } from '../pubg/pubg.service';
import { SettingsService } from '../settings/settings.service';
import { WalletService } from '../wallet/wallet.service';
import { publicUser } from '../auth/auth.service';
import { parsePixKey } from '../payments/pix-key';

class UpdateProfileDto {
  @IsOptional()
  @IsIn(SUPPORTED_CURRENCIES)
  preferredCurrency?: string;

  @IsOptional()
  @IsString()
  @MaxLength(140)
  pixKey?: string;

  @IsOptional()
  @Transform(({ value }) => (value ? String(value).trim().toLowerCase() : value))
  @IsEmail({}, { message: 'E-mail de pagamento inválido' })
  payoutEmail?: string;
}

class VerifyNicknameDto {
  @IsOptional()
  @Transform(({ value }) => (value ? String(value).trim() : value))
  @Matches(/^[A-Za-z0-9_\-]{2,30}$/, { message: 'Nickname inválido' })
  nickname?: string;

  @IsOptional()
  @IsIn(['steam', 'epic', 'psn', 'xbox'])
  platform?: 'steam' | 'epic' | 'psn' | 'xbox';
}

@Controller('users/me')
@UseGuards(JwtAuthGuard)
export class UsersController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly pubg: PubgService,
    private readonly settings: SettingsService,
    private readonly wallet: WalletService,
  ) {}

  @Get()
  async me(@CurrentUser() auth: AuthUser) {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: auth.id } });
    return { ...publicUser(user), wallet: await this.wallet.summary(auth.id) };
  }

  @Patch()
  async update(@CurrentUser() auth: AuthUser, @Body() dto: UpdateProfileDto) {
    const data = { ...dto };
    if (dto.pixKey !== undefined) {
      if (dto.pixKey.trim() === '') data.pixKey = undefined;
      else {
        const key = parsePixKey(dto.pixKey);
        if (!key) throw new BadRequestException('Chave PIX inválida. Use e-mail, CPF, CNPJ, chave aleatória ou celular com +55');
        data.pixKey = key.value;
      }
    }
    const user = await this.prisma.user.update({ where: { id: auth.id }, data: { ...data, ...(dto.pixKey?.trim() === '' ? { pixKey: null } : {}) } });
    return publicUser(user);
  }

  /**
   * Confirms the nickname on the official PUBG API and stores the immutable account id,
   * so changing the nickname in game cannot be used to cheat.
   */
  @Post('verify-nickname')
  @HttpCode(200)
  async verifyNickname(@CurrentUser() auth: AuthUser, @Body() dto: VerifyNicknameDto) {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: auth.id } });
    const nickname = dto.nickname ?? user.nickname;
    const platform = dto.platform ?? user.platform;

    const player = await this.pubg.findPlayerByName(platform, nickname);
    if (!player) throw new BadRequestException('Nickname não encontrado na PUBG para esta plataforma');

    if (user.accountId && user.accountId !== player.accountId) {
      throw new ConflictException('Sua conta já está vinculada a outra conta PUBG. Fale com o suporte');
    }
    const owner = await this.prisma.user.findUnique({ where: { accountId: player.accountId } });
    if (owner && owner.id !== user.id) {
      throw new ConflictException('Esta conta PUBG já está vinculada a outro usuário');
    }

    const updated = await this.prisma.user.update({
      where: { id: user.id },
      data: { accountId: player.accountId, nickname: player.name || nickname, platform, isVerified: true },
    });
    return { ...publicUser(updated), mock: this.pubg.mode === 'mock' };
  }

  /** Monthly subscription paid from the wallet balance. */
  @Post('subscribe')
  @HttpCode(200)
  async subscribe(@CurrentUser() auth: AuthUser) {
    const s = await this.settings.all();
    const price = toCents(s.subscriptionPriceUsd);
    const user = await this.prisma.$transaction(async (tx) => {
      const current = await tx.user.findUniqueOrThrow({ where: { id: auth.id } });
      await this.wallet.debit(tx, auth.id, price, { type: TransactionType.SUBSCRIPTION, meta: { days: s.subscriptionDays } });
      const base =
        current.subscriptionStatus === SubscriptionStatus.ACTIVE && current.subscriptionUntil && current.subscriptionUntil > new Date()
          ? current.subscriptionUntil
          : new Date();
      return tx.user.update({
        where: { id: auth.id },
        data: {
          subscriptionStatus: SubscriptionStatus.ACTIVE,
          subscriptionUntil: new Date(base.getTime() + s.subscriptionDays * 86_400_000),
        },
      });
    });
    await this.wallet.notify(auth.id);
    return publicUser(user);
  }
}
