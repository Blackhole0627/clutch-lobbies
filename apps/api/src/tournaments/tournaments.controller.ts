import { Controller, Get, Headers, HttpCode, Param, ParseUUIDPipe, Post, Query, UseGuards } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { TournamentStatus } from '@prisma/client';
import { AuthUser, CurrentUser, JwtAuthGuard } from '../common/auth';
import { TournamentsService } from './tournaments.service';

@Controller()
export class TournamentsController {
  constructor(
    private readonly tournaments: TournamentsService,
    private readonly jwt: JwtService,
  ) {}

  /** Optional login: public pages show more when the visitor is logged in. */
  private optionalUser(authorization?: string): string | undefined {
    if (!authorization?.startsWith('Bearer ')) return undefined;
    try {
      return this.jwt.verify(authorization.slice(7)).sub;
    } catch {
      return undefined;
    }
  }

  @Get('queues')
  queues() {
    return this.tournaments.queues();
  }

  @Get('tournaments/counters')
  counters() {
    return this.tournaments.counters();
  }

  @Get('tournaments')
  list(@Query('status') status?: string) {
    const statuses = status
      ?.split(',')
      .map((s) => s.trim().toUpperCase())
      .filter((s): s is TournamentStatus => s in TournamentStatus);
    return this.tournaments.listRooms(statuses);
  }

  @Get('tournaments/recent')
  recent() {
    return this.tournaments.recentResults(10);
  }

  @Get('tournaments/mine')
  @UseGuards(JwtAuthGuard)
  mine(@CurrentUser() user: AuthUser) {
    return this.tournaments.mine(user.id);
  }

  @Get('tournaments/:id')
  detail(@Param('id', ParseUUIDPipe) id: string, @Headers('authorization') authorization?: string) {
    return this.tournaments.detail(id, this.optionalUser(authorization));
  }

  @Get('tournaments/:id/credentials')
  @UseGuards(JwtAuthGuard)
  credentials(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.tournaments.credentials(user.id, id);
  }

  @Post('queues/:id/join')
  @UseGuards(JwtAuthGuard)
  join(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.tournaments.join(user.id, id);
  }

  @Post('tournaments/:id/leave')
  @UseGuards(JwtAuthGuard)
  @HttpCode(200)
  leave(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.tournaments.leave(user.id, id);
  }

  @Post('tournaments/:id/checkin')
  @UseGuards(JwtAuthGuard)
  @HttpCode(200)
  checkin(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.tournaments.checkin(user.id, id);
  }

  @Post('tournaments/:id/waitlist')
  @UseGuards(JwtAuthGuard)
  @HttpCode(200)
  waitlist(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.tournaments.joinWaitlist(user.id, id);
  }
}
