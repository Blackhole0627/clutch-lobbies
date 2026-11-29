import { Body, Controller, Get, Headers, HttpCode, Logger, Param, ParseUUIDPipe, Post, Query, UseGuards } from '@nestjs/common';
import { IsNumber, Min } from 'class-validator';
import { AuthUser, CurrentUser, JwtAuthGuard } from '../common/auth';
import { MercadoPagoClient } from './mercadopago.client';
import { PaymentsService } from './payments.service';
import { WithdrawalsService } from './withdrawals.service';

class AmountDto {
  @IsNumber({ maxDecimalPlaces: 2 }, { message: 'Valor inválido' })
  @Min(0.01)
  amountUsd: number;
}

@Controller('payments')
export class PaymentsController {
  private readonly logger = new Logger(PaymentsController.name);

  constructor(
    private readonly payments: PaymentsService,
    private readonly withdrawals: WithdrawalsService,
    private readonly mp: MercadoPagoClient,
  ) {}

  @Get('config')
  config() {
    return { mode: this.payments.mode, methods: ['PIX'] };
  }

  @Post('deposits')
  @UseGuards(JwtAuthGuard)
  deposit(@CurrentUser() user: AuthUser, @Body() dto: AmountDto) {
    return this.payments.createDeposit(user.id, dto.amountUsd);
  }

  @Get('deposits/:id')
  @UseGuards(JwtAuthGuard)
  getDeposit(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.payments.getDeposit(user.id, id);
  }

  @Post('deposits/:id/simulate-approve')
  @UseGuards(JwtAuthGuard)
  @HttpCode(200)
  simulate(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.payments.simulateApprove(user.id, id);
  }

  @Post('withdrawals')
  @UseGuards(JwtAuthGuard)
  withdraw(@CurrentUser() user: AuthUser, @Body() dto: AmountDto) {
    return this.withdrawals.request(user.id, dto.amountUsd);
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
}
