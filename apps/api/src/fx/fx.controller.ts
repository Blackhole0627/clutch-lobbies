import { BadRequestException, Controller, Get, Query } from '@nestjs/common';
import { FxService } from './fx.service';

@Controller('fx')
export class FxController {
  constructor(private readonly fx: FxService) {}

  @Get()
  table() {
    return this.fx.publicTable();
  }

  @Get('convert')
  async convert(@Query('usd') usd: string, @Query('currency') currency: string) {
    const amount = Number(usd);
    if (!Number.isFinite(amount) || amount < 0) throw new BadRequestException('Valor inválido');
    try {
      return { usd: amount, currency, local: await this.fx.convert(amount, (currency ?? 'USD').toUpperCase()) };
    } catch (e) {
      throw new BadRequestException((e as Error).message);
    }
  }
}
