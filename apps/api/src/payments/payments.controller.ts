import { Body, Controller, Get, Headers, HttpCode, Logger, Param, ParseUUIDPipe, Post, Query, Req, UseGuards } from '@nestjs/common';
import type { RawBodyRequest } from '@nestjs/common';
import { IsIn, IsNumber, IsOptional, Min } from 'class-validator';
import type { Request } from 'express';
import { AuthUser, CurrentUser, JwtAuthGuard } from '../common/auth';
import { env } from '../common/env';
import { PrismaService } from '../prisma/prisma.service';
import { MercadoPagoClient } from './mercadopago.client';
import { DepositMethod, PaymentsService } from './payments.service';
import { WithdrawalMethod, WithdrawalsService } from './withdrawals.service';

class DepositDto {
  @IsNumber({ maxDecimalPlaces: 2 }, { message: 'Valor inválido' })
  @Min(0.01)
  amountUsd: number;

  @IsOptional()
  @IsIn(['PIX', 'CARD', 'PAYPAL'])
  method?: DepositMethod;
}

class WithdrawDto {
  @IsNumber({ maxDecimalPlaces: 2 }, { message: 'Valor inválido' })
  @Min(0.01)
  amountUsd: number;

  @IsOptional()
  @IsIn(['PIX', 'PAYPAL', 'STRIPE'])
  method?: WithdrawalMethod;
}

@Controller('payments')
export class PaymentsController {
  private readonly logger = new Logger(PaymentsController.name);

  constructor(
    private readonly payments: PaymentsService,
    private readonly withdrawals: WithdrawalsService,
    private readonly mp: MercadoPagoClient,
    private readonly prisma: PrismaService,
  ) {}

  @Get('config')
  config() {
    return {
      mode: this.payments.mode,
      simulation: env.paymentsSimulation,
      deposit: this.payments.depositMethods(),
      withdraw: this.withdrawals.withdrawalMethods(),
      methods: this.payments.depositMethods().map((m) => m.method),
    };
  }

  @Post('deposits')
  @UseGuards(JwtAuthGuard)
  deposit(@CurrentUser() user: AuthUser, @Body() dto: DepositDto) {
    return this.payments.createDeposit(user.id, dto.amountUsd, dto.method ?? 'PIX');
  }

  @Get('deposits/:id')
  @UseGuards(JwtAuthGuard)
  getDeposit(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.payments.getDeposit(user.id, id);
  }

  /** The player is back from the Stripe / PayPal page. */
  @Post('deposits/:id/confirm')
  @UseGuards(JwtAuthGuard)
  @HttpCode(200)
  confirm(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.payments.confirmDeposit(user.id, id);
  }

  @Post('deposits/:id/simulate-approve')
  @UseGuards(JwtAuthGuard)
  @HttpCode(200)
  simulate(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.payments.simulateApprove(user.id, id);
  }

  @Post('withdrawals')
  @UseGuards(JwtAuthGuard)
  withdraw(@CurrentUser() user: AuthUser, @Body() dto: WithdrawDto) {
    return this.withdrawals.request(user.id, dto.amountUsd, dto.method);
  }

  @Post('stripe/connect')
  @UseGuards(JwtAuthGuard)
  @HttpCode(200)
  connectStripe(@CurrentUser() user: AuthUser) {
    return this.payments.connectStripe(user.id);
  }

  @Get('stripe/status')
  @UseGuards(JwtAuthGuard)
  stripeStatus(@CurrentUser() user: AuthUser) {
    return this.payments.stripeStatus(user.id);
  }

  /** Stripe events (card payments, connected accounts). The signature is checked on the raw body. */
  @Post('stripe/webhook')
  @HttpCode(200)
  stripeWebhook(@Req() req: RawBodyRequest<Request>, @Headers('stripe-signature') signature?: string) {
    return this.payments.handleStripeWebhook(req.rawBody?.toString('utf8') ?? '', signature);
  }

  /** Mercado Pago notification. Always answers 200 quickly; the payment is re-checked on the API. */
  @Post('mercadopago/webhook')
  @HttpCode(200)
  async webhook(
    @Body() body: any,
    @Query() query: Record<string, string>,
    @Headers('x-signature') signature?: string,
    @Headers('x-request-id') requestId?: string,
  ) {
    const type = body?.type ?? query.type ?? query.topic;
    const dataId = String(body?.data?.id ?? query['data.id'] ?? query.id ?? '');
    if (type !== 'payment' || !dataId) return { ok: true };
    if (!this.mp.verifySignature(signature, requestId, dataId)) {
      this.logger.warn('Invalid Mercado Pago signature');
      return { ok: false };
    }
    await this.payments.syncMercadoPago(dataId).catch((e) => this.logger.error(`Webhook sync failed: ${e.message}`));
    return { ok: true };
  }

  /** Mercado Pago Payouts notification: the status is always re-read on the API, never trusted from the body. */
  @Post('mercadopago/payout-webhook')
  @HttpCode(200)
  async payoutWebhook(@Body() body: any, @Query() query: Record<string, string>) {
    const payoutId = String(body?.id ?? body?.data?.id ?? body?.payout_id ?? query.id ?? '');
    if (!payoutId) return { ok: true };
    const tx = await this.prisma.transaction.findFirst({ where: { gatewayTxId: payoutId, type: 'WITHDRAWAL' }, select: { id: true } });
    if (tx) await this.withdrawals.check(tx.id, 60).catch((e) => this.logger.error(`Payout webhook failed: ${e.message}`));
    return { ok: true };
  }
}
