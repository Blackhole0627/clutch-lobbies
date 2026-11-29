import { InjectQueue } from '@nestjs/bullmq';
import { BadRequestException, ForbiddenException, Injectable, Logger } from '@nestjs/common';
import { EntryType, ParticipantStatus, Prisma, TournamentStatus, TransactionType } from '@prisma/client';
import { Queue } from 'bullmq';
import { fromCents, percentOf, toCents } from '../common/money';
import { PrismaService } from '../prisma/prisma.service';
import { ParsedMatch, ParsedMatchPlayer } from '../pubg/match-parser';
import { PubgService } from '../pubg/pubg.service';
import { RealtimeGateway } from '../realtime/realtime.gateway';
import { SettingsService } from '../settings/settings.service';
import { WalletService } from '../wallet/wallet.service';
import { computePrizes, validatePrizeTable } from './prizes';
import { TOURNAMENT_QUEUE, TournamentsService } from './tournaments.service';

const TX_OPTIONS = { timeout: 60_000, maxWait: 10_000 };

/**
 * Reads the official match result, publishes the ranking, refunds no-shows,
 * keeps the rake and pays the prizes after the dispute window.
 */
@Injectable()
export class ResultsService {
  private readonly logger = new Logger(ResultsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly pubg: PubgService,
    private readonly wallet: WalletService,
    private readonly settings: SettingsService,
    private readonly realtime: RealtimeGateway,
    private readonly tournaments: TournamentsService,
    @InjectQueue(TOURNAMENT_QUEUE) private readonly queue: Queue,
  ) {}

  /** Periodic job: looks for the finished match of every live room. */
  async resolveLiveRooms() {
    if (this.pubg.mode === 'mock') return;
    const delay = await this.settings.get('resultsDelayMin');
    const rooms = await this.prisma.tournament.findMany({
      where: { status: TournamentStatus.LIVE, liveAt: { lte: new Date(Date.now() - delay * 60_000) } },
    });
    for (const room of rooms) {
      try {
        const match = room.matchId
          ? await this.pubg.getMatch(await this.roomPlatform(room.id), room.matchId)
          : await this.detectMatch(room.id, room.liveAt!);
        if (match) await this.applyMatch(room.id, match);
      } catch (e) {
        this.logger.warn(`Results check failed for ${room.id}: ${(e as Error).message}`);
      }
    }
  }

  private async roomPlatform(tournamentId: string): Promise<string> {
    const rows = await this.prisma.tournamentParticipant.findMany({
      where: { tournamentId, status: ParticipantStatus.CHECKED_IN },
      include: { user: { select: { platform: true } } },
      take: 20,
    });
    const freq = new Map<string, number>();
    for (const r of rows) freq.set(r.user.platform, (freq.get(r.user.platform) ?? 0) + 1);
    return [...freq.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'steam';
  }

  /** Finds the custom match played by the room using the recent matches of some confirmed players. */
  private async detectMatch(tournamentId: string, liveAt: Date): Promise<ParsedMatch | null> {
    const platform = await this.roomPlatform(tournamentId);
    const sample = await this.prisma.tournamentParticipant.findMany({
      where: { tournamentId, status: ParticipantStatus.CHECKED_IN, user: { accountId: { not: null } } },
      include: { user: { select: { accountId: true } } },
      take: 10,
    });
    const players = await this.pubg.findPlayersByIds(platform, sample.map((s) => s.user.accountId!));
    const freq = new Map<string, number>();
    for (const p of players) for (const id of p.matchIds.slice(0, 5)) freq.set(id, (freq.get(id) ?? 0) + 1);
    const candidates = [...freq.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5);
    const roomAccounts = new Set(sample.map((s) => s.user.accountId));
    for (const [matchId] of candidates) {
      const match = await this.pubg.getMatch(platform, matchId);
      if (!match || match.matchType !== 'custom') continue;
      if (match.createdAt.getTime() < liveAt.getTime() - 10 * 60_000) continue;
      if (match.players.some((p) => roomAccounts.has(p.accountId))) return match;
    }
    return null;
  }

  /** Admin informs the match id manually (fallback when the automatic detection cannot find it). */
  async applyMatchId(tournamentId: string, matchId: string) {
    if (this.pubg.mode === 'mock') throw new BadRequestException('Configure a chave da API da PUBG para ler partidas reais');
    const match = await this.pubg.getMatch(await this.roomPlatform(tournamentId), matchId.trim());
    if (!match) throw new BadRequestException('Partida não encontrada na API da PUBG');
    return this.applyMatch(tournamentId, match);
  }

  /** Development only: random results for the confirmed players. */
  async simulate(tournamentId: string) {
    if (this.pubg.mode !== 'mock') throw new ForbiddenException('Disponível apenas sem a chave da API (modo de testes)');
    const rows = await this.prisma.tournamentParticipant.findMany({
      where: { tournamentId, status: ParticipantStatus.CHECKED_IN },
      include: { user: true },
    });
    const shuffled = [...rows].sort(() => Math.random() - 0.5);
    const players: ParsedMatchPlayer[] = shuffled.map((r, i) => ({
      accountId: r.user.accountId!,
      name: r.user.nickname,
      winPlace: i + 1,
      kills: Math.floor(Math.random() * 8),
    }));
    return this.applyMatch(tournamentId, {
      id: `simulated-${Date.now()}`,
      createdAt: new Date(),
      matchType: 'custom',
      gameMode: 'solo',
      mapName: 'simulated',
      telemetryUrl: null,
      players,
    });
  }

  async applyMatch(tournamentId: string, match: ParsedMatch) {
    const s = await this.settings.all();
    const outcome = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM tournaments WHERE id = ${tournamentId}::uuid FOR UPDATE`;
      const room = await tx.tournament.findUniqueOrThrow({ where: { id: tournamentId } });
      if (room.status !== TournamentStatus.LIVE) throw new BadRequestException('A sala não está ao vivo');
      const used = await tx.tournament.findFirst({ where: { matchId: match.id, id: { not: room.id } } });
      if (used) throw new BadRequestException('Esta partida já foi usada em outra sala');

      const confirmed = await tx.tournamentParticipant.findMany({
        where: { tournamentId, status: ParticipantStatus.CHECKED_IN },
        include: { user: { select: { accountId: true } } },
      });
      const byAccount = new Map(match.players.map((p) => [p.accountId, p]));
      const present = confirmed.filter((c) => c.user.accountId && byAccount.has(c.user.accountId));
      const ratio = confirmed.length ? (present.length / confirmed.length) * 100 : 0;
      if (ratio < s.ghostThresholdPct) return { ghost: true, ratio };

      const refunded = new Set<string>();
      for (const p of confirmed) {
        if (present.includes(p)) continue;
        if (p.entryType === EntryType.PAID && toCents(p.paidUsd) > 0) {
          await this.wallet.credit(tx, p.userId, toCents(p.paidUsd), {
            type: TransactionType.REFUND,
            tournamentId,
            meta: { reason: 'Não entrou na partida' },
          });
        } else if (p.entryType === EntryType.FREE) {
          await tx.user.update({ where: { id: p.userId }, data: { freeGamesLeft: { increment: 1 } } });
        }
        await tx.tournamentParticipant.update({ where: { id: p.id }, data: { status: ParticipantStatus.NO_SHOW } });
        refunded.add(p.userId);
      }

      const poolCents = present
        .filter((p) => p.entryType === EntryType.PAID)
        .reduce((sum, p) => sum + toCents(p.paidUsd), 0);
      let rakeCents = percentOf(poolCents, Number(room.rakePercentage));
      let prizePoolCents = poolCents - rakeCents;
      const table = validatePrizeTable(room.prizeTable);
      const prizes = computePrizes(
        table,
        present.map((p) => ({ participantId: p.id, rank: byAccount.get(p.user.accountId!)!.winPlace })),
        prizePoolCents,
      );
      // placements nobody took (or a table under 100%): the unpaid part is booked as rake
      const distributed = [...prizes.values()].reduce((a, b) => a + b, 0);
      rakeCents += prizePoolCents - distributed;
      prizePoolCents = distributed;
      for (const p of present) {
        const stats = byAccount.get(p.user.accountId!)!;
        await tx.tournamentParticipant.update({
          where: { id: p.id },
          data: {
            status: ParticipantStatus.PLAYED,
            finalRank: stats.winPlace,
            kills: stats.kills,
            prizeWonUsd: fromCents(prizes.get(p.id) ?? 0),
          },
        });
      }
      const disputeEndsAt = new Date(Date.now() + s.disputeMinutes * 60_000);
      await tx.tournament.update({
        where: { id: tournamentId },
        data: {
          matchId: match.id,
          status: TournamentStatus.DISPUTE_WINDOW,
          prizePoolUsd: fromCents(prizePoolCents),
          rakeUsd: fromCents(rakeCents),
          disputeEndsAt,
        },
      });
      return { ghost: false, ratio, refunded: [...refunded], disputeEndsAt };
    }, TX_OPTIONS);

    if (outcome.ghost) {
      await this.tournaments.cancel(
        tournamentId,
        `Sala cancelada: apenas ${outcome.ratio.toFixed(0)}% dos jogadores entraram (mínimo ${s.ghostThresholdPct}%)`,
      );
      return { ok: true, canceled: true };
    }
    for (const userId of outcome.refunded ?? []) await this.wallet.notify(userId);
    await this.queue
      .add('dispute-close', { id: tournamentId }, {
        jobId: `dispute-${tournamentId}`,
        delay: Math.max(0, outcome.disputeEndsAt!.getTime() - Date.now()),
        removeOnComplete: true,
        removeOnFail: 50,
      })
      .catch((e) => this.logger.error(`Could not schedule prize payout: ${e.message}`));
    await this.tournaments.broadcast(tournamentId);
    this.realtime.toTournament(tournamentId, 'tournament:results', { tournamentId });
    return { ok: true, canceled: false };
  }

  /** After the dispute window, credits every prize to the winners' wallets. */
  async payPrizes(tournamentId: string) {
    const winners = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM tournaments WHERE id = ${tournamentId}::uuid FOR UPDATE`;
      const room = await tx.tournament.findUnique({ where: { id: tournamentId } });
      if (!room || room.status !== TournamentStatus.DISPUTE_WINDOW) return [];
      const rows = await tx.tournamentParticipant.findMany({
        where: { tournamentId, status: ParticipantStatus.PLAYED, prizeWonUsd: { gt: new Prisma.Decimal(0) } },
      });
      for (const p of rows) {
        await this.wallet.credit(tx, p.userId, toCents(p.prizeWonUsd), {
          type: TransactionType.PRIZE_PAYOUT,
          tournamentId,
          meta: { rank: p.finalRank, kills: p.kills },
        });
      }
      await tx.tournament.update({
        where: { id: tournamentId },
        data: { status: TournamentStatus.COMPLETED, completedAt: new Date() },
      });
      return rows.map((r) => ({ userId: r.userId, prize: r.prizeWonUsd.toFixed(2), rank: r.finalRank }));
    }, TX_OPTIONS);
    for (const w of winners) {
      await this.wallet.notify(w.userId);
      this.realtime.toUser(w.userId, 'prize:paid', { tournamentId, prizeUsd: w.prize, rank: w.rank });
    }
    await this.tournaments.broadcast(tournamentId);
    return { ok: true, paid: winners.length };
  }

  /** Safety net for prize payouts whose delayed job was lost (e.g. a restart). */
  async payDuePrizes() {
    const due = await this.prisma.tournament.findMany({
      where: { status: TournamentStatus.DISPUTE_WINDOW, disputeEndsAt: { lte: new Date() } },
      select: { id: true },
    });
    for (const d of due) await this.payPrizes(d.id);
  }
}
