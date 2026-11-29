import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { GameMode, Perspective, Prisma, TransactionStatus, TransactionType, TournamentStatus } from '@prisma/client';
import { Type } from 'class-transformer';
import { IsArray, IsBoolean, IsEnum, IsInt, IsNumber, IsOptional, IsString, Length, Max, MaxLength, Min } from 'class-validator';
import { AdminGuard } from '../common/auth';
import { WithdrawalsService } from '../payments/withdrawals.service';
import { PrismaService } from '../prisma/prisma.service';
import { RoomProvider } from '../pubg/room-provider';
import { SettingsService } from '../settings/settings.service';
import { validatePrizeTable } from '../tournaments/prizes';
import { ResultsService } from '../tournaments/results.service';
import { TournamentsService } from '../tournaments/tournaments.service';

class TemplateDto {
  @IsString() @Length(2, 80) title: string;
  @IsEnum(GameMode) mode: GameMode;
  @IsEnum(Perspective) perspective: Perspective;
  @IsString() @Length(2, 40) mapName: string;
  @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) entryFeeUsd: number;
  @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) @Max(50) rakePercentage: number;
  @IsInt() @Min(2) @Max(100) maxPlayers: number;
  @IsInt() @Min(2) @Max(100) minPlayers: number;
  @IsArray() prizeTable: unknown[];
  @IsOptional() @IsInt() @Min(0) @Max(1440) startEveryMin?: number;
  @IsOptional() @IsBoolean() isActive?: boolean;
}

class CredentialsDto {
  @IsString() @Length(1, 60) roomName: string;
  @IsString() @Length(1, 40) password: string;
  @IsOptional() @IsString() @MaxLength(80) roomId?: string;
  @IsOptional() @IsBoolean() force?: boolean;
}

class UserPatchDto {
  @IsOptional() @IsBoolean() isBlocked?: boolean;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(100) freeGamesLeft?: number;
  @IsOptional() @IsEnum({ PLAYER: 'PLAYER', ADMIN: 'ADMIN' }) role?: 'PLAYER' | 'ADMIN';
}

@Controller('admin')
@UseGuards(AdminGuard)
export class AdminController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    private readonly tournaments: TournamentsService,
    private readonly results: ResultsService,
    private readonly withdrawals: WithdrawalsService,
    private readonly rooms: RoomProvider,
  ) {}

  // ---------------------------------------------------------------- overview

  @Get('overview')
  async overview() {
    const sumOf = async (type: TransactionType) =>
      (await this.prisma.transaction.aggregate({ where: { type, status: TransactionStatus.COMPLETED }, _sum: { amountUsd: true } }))._sum.amountUsd?.toFixed(2) ?? '0';
    const [users, verified, deposits, prizes, withdrawalsPaid, rake, pendingWithdrawals, counters] = await Promise.all([
      this.prisma.user.count(),
      this.prisma.user.count({ where: { isVerified: true } }),
      sumOf(TransactionType.DEPOSIT),
      sumOf(TransactionType.PRIZE_PAYOUT),
      sumOf(TransactionType.WITHDRAWAL),
      this.prisma.tournament.aggregate({ where: { status: TournamentStatus.COMPLETED }, _sum: { rakeUsd: true } }),
      this.prisma.transaction.count({ where: { type: TransactionType.WITHDRAWAL, status: TransactionStatus.PENDING } }),
      this.tournaments.counters(),
    ]);
    return {
      users,
      verified,
      depositsUsd: deposits,
      prizesUsd: prizes,
      withdrawalsUsd: withdrawalsPaid,
      rakeUsd: rake._sum.rakeUsd?.toFixed(2) ?? '0',
      pendingWithdrawals,
      rooms: counters,
      roomMode: this.rooms.automatic ? 'api' : 'manual',
    };
  }

  // ---------------------------------------------------------------- settings

  @Get('settings')
  getSettings() {
    return this.settings.all();
  }

  @Put('settings')
  putSettings(@Body() body: Record<string, unknown>) {
    return this.settings.update(body);
  }

  // ---------------------------------------------------------------- queues

  @Get('queues')
  listTemplates() {
    return this.prisma.queueTemplate.findMany({ orderBy: { createdAt: 'asc' } });
  }

  @Post('queues')
  async createTemplate(@Body() dto: TemplateDto) {
    const data = this.templateData(dto);
    const template = await this.prisma.queueTemplate.create({ data });
    return template;
  }

  @Patch('queues/:id')
  updateTemplate(@Param('id', ParseUUIDPipe) id: string, @Body() dto: TemplateDto) {
    return this.prisma.queueTemplate.update({ where: { id }, data: this.templateData(dto) });
  }

  private templateData(dto: TemplateDto) {
    if (dto.minPlayers > dto.maxPlayers) throw new BadRequestException('O mínimo de jogadores não pode ser maior que o máximo');
    let table;
    try {
      table = validatePrizeTable(dto.prizeTable);
    } catch (e) {
      throw new BadRequestException((e as Error).message);
    }
    return {
      title: dto.title,
      mode: dto.mode,
      perspective: dto.perspective,
      mapName: dto.mapName,
      entryFeeUsd: dto.entryFeeUsd.toFixed(2),
      rakePercentage: dto.rakePercentage.toFixed(2),
      maxPlayers: dto.maxPlayers,
      minPlayers: dto.minPlayers,
      prizeTable: table as unknown as Prisma.InputJsonValue,
      startEveryMin: dto.startEveryMin ?? 0,
      isActive: dto.isActive ?? true,
    };
  }

  // ---------------------------------------------------------------- rooms

  @Get('tournaments')
  async listRooms(@Query('status') status?: string) {
    const statuses = status
      ?.split(',')
      .map((s) => s.trim().toUpperCase())
      .filter((s): s is TournamentStatus => s in TournamentStatus);
    const list = await this.tournaments.listRooms(statuses?.length ? statuses : undefined);
    const extra = await this.prisma.tournament.findMany({
      where: { id: { in: list.map((r) => r.id) } },
      select: { id: true, roomName: true, roomPassword: true, matchId: true, rakeUsd: true },
    });
    return list.map((r) => ({ ...r, ...extra.find((e) => e.id === r.id), suggested: this.rooms.suggest({ ...r, tournamentId: r.id }) }));
  }

  @Get('tournaments/:id')
  async room(@Param('id', ParseUUIDPipe) id: string) {
    const detail = await this.tournaments.detail(id);
    const raw = await this.prisma.tournament.findUniqueOrThrow({ where: { id } });
    const participants = await this.prisma.tournamentParticipant.findMany({
      where: { tournamentId: id },
      orderBy: { joinedAt: 'asc' },
      include: { user: { select: { nickname: true, email: true, accountId: true } } },
    });
    return { ...detail, roomName: raw.roomName, roomPassword: raw.roomPassword, matchId: raw.matchId, rakeUsd: raw.rakeUsd.toFixed(2), allParticipants: participants };
  }

  @Post('tournaments/:id/credentials')
  @HttpCode(200)
  credentials(@Param('id', ParseUUIDPipe) id: string, @Body() dto: CredentialsDto) {
    return this.tournaments.goLive(id, { roomName: dto.roomName.trim(), password: dto.password.trim(), roomId: dto.roomId }, !!dto.force);
  }

  @Post('tournaments/:id/stream')
  @HttpCode(200)
  stream(@Param('id', ParseUUIDPipe) id: string, @Body('url') url: string) {
    return this.tournaments.setStream(id, url?.trim() || null);
  }

  @Post('tournaments/:id/match')
  @HttpCode(200)
  match(@Param('id', ParseUUIDPipe) id: string, @Body('matchId') matchId: string) {
    if (!matchId) throw new BadRequestException('Informe o ID da partida');
    return this.results.applyMatchId(id, matchId);
  }

  @Post('tournaments/:id/simulate-results')
  @HttpCode(200)
  simulate(@Param('id', ParseUUIDPipe) id: string) {
    return this.results.simulate(id);
  }

  @Post('tournaments/:id/release-prizes')
  @HttpCode(200)
  release(@Param('id', ParseUUIDPipe) id: string) {
    return this.results.payPrizes(id);
  }

  @Post('tournaments/:id/close-checkin')
  @HttpCode(200)
  async closeCheckin(@Param('id', ParseUUIDPipe) id: string) {
    await this.tournaments.closeCheckin(id);
    return { ok: true };
  }

  @Post('tournaments/:id/cancel')
  @HttpCode(200)
  cancel(@Param('id', ParseUUIDPipe) id: string, @Body('reason') reason?: string) {
    return this.tournaments.cancel(id, reason?.trim() || 'Cancelada pelo administrador');
  }

  // ---------------------------------------------------------------- users and money

  @Get('users')
  users(@Query('search') search?: string) {
    const q = search?.trim();
    return this.prisma.user.findMany({
      where: q
        ? { OR: [{ email: { contains: q, mode: 'insensitive' } }, { nickname: { contains: q, mode: 'insensitive' } }, { fullName: { contains: q, mode: 'insensitive' } }] }
        : undefined,
      orderBy: { createdAt: 'desc' },
      take: 100,
      select: {
        id: true,
        fullName: true,
        email: true,
        nickname: true,
        platform: true,
        countryCode: true,
        isVerified: true,
        isBlocked: true,
        role: true,
        freeGamesLeft: true,
        subscriptionStatus: true,
        subscriptionUntil: true,
        createdAt: true,
        wallet: { select: { balanceUsd: true, lockedBalanceUsd: true } },
      },
    });
  }

  @Patch('users/:id')
  updateUser(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UserPatchDto) {
    return this.prisma.user.update({ where: { id }, data: dto, select: { id: true, isBlocked: true, freeGamesLeft: true, role: true } });
  }

  @Get('transactions')
  transactions(@Query('type') type?: string, @Query('status') status?: string) {
    return this.prisma.transaction.findMany({
      where: {
        ...(type && type in TransactionType ? { type: type as TransactionType } : {}),
        ...(status && status in TransactionStatus ? { status: status as TransactionStatus } : {}),
      },
      orderBy: { createdAt: 'desc' },
      take: 200,
      include: { wallet: { select: { user: { select: { nickname: true, email: true } } } } },
    });
  }

  @Get('withdrawals')
  listWithdrawals(@Query('status') status?: string) {
    return this.withdrawals.list(status && status in TransactionStatus ? (status as TransactionStatus) : undefined);
  }

  @Post('withdrawals/:id/approve')
  @HttpCode(200)
  approve(@Param('id', ParseUUIDPipe) id: string, @Body('reference') reference?: string) {
    return this.withdrawals.approve(id, reference?.trim() ?? '');
  }

  /** Approves a withdrawal under review and lets the provider pay it automatically. */
  @Post('withdrawals/:id/pay')
  @HttpCode(200)
  payNow(@Param('id', ParseUUIDPipe) id: string) {
    return this.withdrawals.payNow(id);
  }

  @Post('withdrawals/:id/reject')
  @HttpCode(200)
  reject(@Param('id', ParseUUIDPipe) id: string, @Body('reason') reason?: string) {
    return this.withdrawals.reject(id, reason?.trim() || 'Recusado pelo administrador');
  }
}
