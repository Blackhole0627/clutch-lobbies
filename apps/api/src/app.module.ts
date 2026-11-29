import { BullModule } from '@nestjs/bullmq';
import { Controller, Get, Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { ScheduleModule } from '@nestjs/schedule';
import { AdminController } from './admin/admin.controller';
import { AuthController } from './auth/auth.controller';
import { AuthService } from './auth/auth.service';
import { AdminGuard, JwtAuthGuard } from './common/auth';
import { env, redisConnection } from './common/env';
import { FxController } from './fx/fx.controller';
import { FxService } from './fx/fx.service';
import { MercadoPagoClient } from './payments/mercadopago.client';
import { PaymentsController } from './payments/payments.controller';
import { PaymentsProcessor, PaymentsScheduler } from './payments/payments.processor';
import { PaymentsService } from './payments/payments.service';
import { PaypalClient } from './payments/paypal.client';
import { StripeClient } from './payments/stripe.client';
import { PAYMENTS_QUEUE, WithdrawalsService } from './payments/withdrawals.service';
import { PrismaModule } from './prisma/prisma.service';
import { PUBG_QUEUE, PubgProcessor, PubgService } from './pubg/pubg.service';
import { RoomProvider } from './pubg/room-provider';
import { RankingController } from './ranking/ranking.controller';
import { RealtimeGateway } from './realtime/realtime.gateway';
import { SettingsService } from './settings/settings.service';
import { ResultsService } from './tournaments/results.service';
import { TournamentsController } from './tournaments/tournaments.controller';
import { TournamentsProcessor, TournamentsScheduler } from './tournaments/tournaments.processor';
import { TOURNAMENT_QUEUE, TournamentsService } from './tournaments/tournaments.service';
import { UsersController } from './users/users.controller';
import { WalletController } from './wallet/wallet.controller';
import { WalletService } from './wallet/wallet.service';

@Controller('health')
class HealthController {
  @Get()
  health() {
    return {
      ok: true,
      pubg: env.pubgMode,
      payments: env.paymentsMode,
      simulation: env.paymentsSimulation,
      rooms: env.roomProvider,
      time: new Date().toISOString(),
    };
  }
}

const workers = env.jobsEnabled ? [PubgProcessor, TournamentsProcessor, PaymentsProcessor] : [];

@Module({
  imports: [
    PrismaModule,
    ScheduleModule.forRoot(),
    JwtModule.register({ global: true, secret: env.jwtSecret, signOptions: { expiresIn: '7d' } }),
    BullModule.forRoot({ connection: redisConnection() }),
    BullModule.registerQueue({ name: PUBG_QUEUE }, { name: TOURNAMENT_QUEUE }, { name: PAYMENTS_QUEUE }),
  ],
  controllers: [
    HealthController,
    AuthController,
    UsersController,
    WalletController,
    FxController,
    PaymentsController,
    TournamentsController,
    RankingController,
    AdminController,
  ],
  providers: [
    JwtAuthGuard,
    AdminGuard,
    SettingsService,
    FxService,
    RealtimeGateway,
    WalletService,
    AuthService,
    PubgService,
    RoomProvider,
    MercadoPagoClient,
    StripeClient,
    PaypalClient,
    PaymentsService,
    WithdrawalsService,
    TournamentsService,
    ResultsService,
    TournamentsScheduler,
    PaymentsScheduler,
    ...workers,
  ],
})
export class AppModule {}
