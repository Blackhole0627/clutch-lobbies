import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { AuthUser, CurrentUser, JwtAuthGuard } from '../common/auth';
import { WalletService } from './wallet.service';

@Controller('wallet')
@UseGuards(JwtAuthGuard)
export class WalletController {
  constructor(private readonly wallet: WalletService) {}

  @Get()
  summary(@CurrentUser() user: AuthUser) {
    return this.wallet.summary(user.id);
  }

  @Get('transactions')
  history(@CurrentUser() user: AuthUser, @Query('cursor') cursor?: string, @Query('take') take?: string) {
    return this.wallet.history(user.id, Number(take ?? 50), cursor);
  }
}
