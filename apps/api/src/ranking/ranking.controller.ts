import { Controller, Get, Query } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { SettingsService } from '../settings/settings.service';

interface RankingRow {
  user_id: string;
  nickname: string;
  kills: bigint | null;
  wins: bigint;
  matches: bigint;
  prizes: Prisma.Decimal | null;
}

/** Season ranking: kills, wins, matches and prizes of completed rooms since the season start. */
@Controller('ranking')
export class RankingController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
  ) {}

  @Get()
  async season(@Query('limit') limit?: string) {
    const seasonStart = new Date(await this.settings.get('seasonStart'));
    const take = Math.min(Math.max(Number(limit ?? 100), 1), 500);
    const rows = await this.prisma.$queryRaw<RankingRow[]>`
      SELECT u.id AS user_id, u.nickname,
             SUM(p.kills) AS kills,
             COUNT(*) FILTER (WHERE p.final_rank = 1) AS wins,
             COUNT(*) AS matches,
             SUM(p.prize_won_usd) AS prizes
      FROM tournament_participants p
      JOIN tournaments t ON t.id = p.tournament_id
      JOIN users u ON u.id = p.user_id
      WHERE p.status = 'PLAYED' AND t.status = 'COMPLETED' AND t.completed_at >= ${seasonStart}
      GROUP BY u.id, u.nickname
      ORDER BY prizes DESC NULLS LAST, wins DESC, kills DESC NULLS LAST
      LIMIT ${take}`;
    return {
      seasonStart,
      rows: rows.map((r, i) => ({
        position: i + 1,
        nickname: r.nickname,
        kills: Number(r.kills ?? 0),
        wins: Number(r.wins),
        matches: Number(r.matches),
        prizesUsd: (r.prizes ?? new Prisma.Decimal(0)).toFixed(2),
      })),
    };
  }
}
