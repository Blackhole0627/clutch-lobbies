import { InjectQueue } from '@nestjs/bullmq';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import {
  EntryType,
  ParticipantStatus,
  Prisma,
  QueueTemplate,
  SubscriptionStatus,
  Tournament,
  TournamentParticipant,
  TournamentStatus,
  TransactionType,
} from '@prisma/client';
import { Queue } from 'bullmq';
import { fromCents, percentOf, toCents } from '../common/money';
import { PrismaService } from '../prisma/prisma.service';
import { RoomProvider } from '../pubg/room-provider';
import { RealtimeGateway } from '../realtime/realtime.gateway';
import { SettingsService } from '../settings/settings.service';
import { WalletService } from '../wallet/wallet.service';

export const TOURNAMENT_QUEUE = 'tournaments';
type Tx = Prisma.TransactionClient;

const ACTIVE_PARTICIPANT = [ParticipantStatus.QUEUED, ParticipantStatus.CHECKED_IN, ParticipantStatus.WAITLIST];
const ACTIVE_ROOM = [TournamentStatus.OPEN, TournamentStatus.CHECKIN, TournamentStatus.READY, TournamentStatus.LIVE];
const TX_OPTIONS = { timeout: 30_000, maxWait: 10_000 };
const BROADCAST_INTERVAL_MS = 1000;

/** Side effects collected inside a DB transaction and executed only after it commits. */
class AfterCommit {
  refundedUsers = new Set<string>();
  checkinStarted: string[] = [];
  updated = new Set<string>();
}

@Injectable()
export class TournamentsService {
  private readonly logger = new Logger(TournamentsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly wallet: WalletService,
    private readonly settings: SettingsService,
    private readonly realtime: RealtimeGateway,
    private readonly rooms: RoomProvider,
    @InjectQueue(TOURNAMENT_QUEUE) private readonly queue: Queue,
  ) {}

  // ---------------------------------------------------------------- helpers

  private async lockTemplate(tx: Tx, templateId: string) {
    await tx.$queryRaw`SELECT id FROM queue_templates WHERE id = ${templateId}::uuid FOR UPDATE`;
  }

  private async lockRoom(tx: Tx, id: string) {
    await tx.$queryRaw`SELECT id FROM tournaments WHERE id = ${id}::uuid FOR UPDATE`;
  }

  private createRoomFromTemplate(tx: Tx, template: QueueTemplate) {
    return tx.tournament.create({
      data: {
        templateId: template.id,
        title: template.title,
        mode: template.mode,
        perspective: template.perspective,
        mapName: template.mapName,
        entryFeeUsd: template.entryFeeUsd,
        rakePercentage: template.rakePercentage,
        prizeTable: template.prizeTable as Prisma.InputJsonValue,
        maxPlayers: template.maxPlayers,
        minPlayers: template.minPlayers,
        startsAt: template.startEveryMin > 0 ? new Date(Date.now() + template.startEveryMin * 60_000) : null,
      },
    });
  }

  private async ensureOpenRoom(tx: Tx, template: QueueTemplate, excludeId?: string): Promise<Tournament> {
    const open = await tx.tournament.findFirst({
      where: { templateId: template.id, status: TournamentStatus.OPEN, ...(excludeId ? { id: { not: excludeId } } : {}) },
      orderBy: { createdAt: 'asc' },
    });
    return open ?? this.createRoomFromTemplate(tx, template);
  }

  private seatCount(tx: Tx, tournamentId: string) {
    return tx.tournamentParticipant.count({
      where: { tournamentId, status: { in: [ParticipantStatus.QUEUED, ParticipantStatus.CHECKED_IN] } },
    });
  }

  /** Gives the entry back: money for paid entries, the free game for free entries. */
  async refundParticipant(tx: Tx, p: TournamentParticipant, newStatus: ParticipantStatus, reason: string, after: AfterCommit) {
    if (p.entryType === EntryType.PAID && toCents(p.paidUsd) > 0) {
      await this.wallet.credit(tx, p.userId, toCents(p.paidUsd), {
        type: TransactionType.REFUND,
        tournamentId: p.tournamentId,
        meta: { reason },
      });
    } else if (p.entryType === EntryType.FREE) {
      await tx.user.update({ where: { id: p.userId }, data: { freeGamesLeft: { increment: 1 } } });
    }
    await tx.tournamentParticipant.update({ where: { id: p.id }, data: { status: newStatus } });
    after.refundedUsers.add(p.userId);
  }

  private async beginCheckin(tx: Tx, room: Tournament, after: AfterCommit) {
    const minutes = await this.settings.get('checkinMinutes');
    await tx.tournament.update({
      where: { id: room.id },
      data: { status: TournamentStatus.CHECKIN, checkinEndsAt: new Date(Date.now() + minutes * 60_000) },
    });
    if (room.templateId) {
      const template = await tx.queueTemplate.findUniqueOrThrow({ where: { id: room.templateId } });
      const next = await this.ensureOpenRoom(tx, template, room.id);
      after.updated.add(next.id);
    }
    after.checkinStarted.push(room.id);
    after.updated.add(room.id);
  }

  private async runAfterCommit(after: AfterCommit) {
    for (const userId of after.refundedUsers) await this.wallet.notify(userId).catch(() => undefined);
    for (const id of after.checkinStarted) await this.onCheckinStarted(id);
    for (const id of after.updated) await this.broadcast(id);
  }

  private async onCheckinStarted(roomId: string) {
    const room = await this.prisma.tournament.findUniqueOrThrow({ where: { id: roomId } });
    if (!room.checkinEndsAt) return;
    await this.queue
      .add('checkin-close', { id: room.id }, { jobId: `checkin-${room.id}`, delay: Math.max(0, room.checkinEndsAt.getTime() - Date.now()), removeOnComplete: true, removeOnFail: 50 })
      .catch((e) => this.logger.error(`Could not schedule check-in close: ${e.message}`));
    const queued = await this.prisma.tournamentParticipant.findMany({
      where: { tournamentId: room.id, status: ParticipantStatus.QUEUED },
      select: { userId: true },
    });
    this.realtime.toUsers(queued.map((q) => q.userId), 'checkin:start', {
      tournamentId: room.id,
      title: room.title,
      checkinEndsAt: room.checkinEndsAt,
    });
    // players of the next room of the same queue can join the waiting list of this room
    if (room.templateId) {
      const next = await this.prisma.tournament.findFirst({
        where: { templateId: room.templateId, status: TournamentStatus.OPEN },
        include: { participants: { where: { status: ParticipantStatus.QUEUED }, select: { userId: true } } },
      });
      if (next) {
        this.realtime.toUsers(next.participants.map((p) => p.userId), 'waitlist:available', {
          tournamentId: room.id,
          title: room.title,
          checkinEndsAt: room.checkinEndsAt,
        });
      }
    }
  }

  /**
   * Room changes are batched: at most one lobby message per second with every room that changed,
   * instead of one message to every connected player on each join (which does not scale to thousands of players).
   */
  async broadcast(roomId: string) {
    this.dirtyRooms.add(roomId);
    if (this.flushTimer) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      this.flushBroadcasts().catch((e) => this.logger.error(`Broadcast failed: ${e.message}`));
    }, BROADCAST_INTERVAL_MS);
  }

  private dirtyRooms = new Set<string>();
  private flushTimer: ReturnType<typeof setTimeout> | null = null;

  private async flushBroadcasts() {
    const ids = [...this.dirtyRooms];
    this.dirtyRooms.clear();
    const summaries = [];
    for (let i = 0; i < ids.length; i += 10) {
      const chunk = await Promise.all(ids.slice(i, i + 10).map((id) => this.roomSummary(id).catch(() => null)));
      summaries.push(...chunk.filter((s): s is NonNullable<typeof s> => s !== null));
    }
    for (const s of summaries) this.realtime.toTournament(s.id, 'tournament:update', s);
    if (summaries.length) this.realtime.toLobby('lobby:update', summaries);
  }

  // ---------------------------------------------------------------- player actions

  async join(userId: string, templateId: string) {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    if (user.isBlocked) throw new ForbiddenException('Conta bloqueada');
    if (!user.isVerified || !user.accountId) throw new BadRequestException('Verifique seu nickname da PUBG antes de entrar');
    const template = await this.prisma.queueTemplate.findUnique({ where: { id: templateId } });
    if (!template || !template.isActive) throw new NotFoundException('Fila não encontrada');
    const s = await this.settings.all();
    const after = new AfterCommit();

    const result = await this.prisma.$transaction(async (tx) => {
      await this.lockTemplate(tx, template.id);
      const already = await tx.tournamentParticipant.findFirst({
        where: { userId, status: { in: ACTIVE_PARTICIPANT }, tournament: { templateId: template.id, status: { in: ACTIVE_ROOM } } },
      });
      if (already) throw new ConflictException('Você já está nesta fila');

      const room = await this.ensureOpenRoom(tx, template);
      const fresh = await tx.user.findUniqueOrThrow({ where: { id: userId } });
      let entryType: EntryType;
      let paid = 0;
      const subscriptionActive =
        fresh.subscriptionStatus === SubscriptionStatus.ACTIVE && !!fresh.subscriptionUntil && fresh.subscriptionUntil > new Date();

      if (fresh.freeGamesLeft > 0) {
        const used = await tx.user.updateMany({ where: { id: userId, freeGamesLeft: { gt: 0 } }, data: { freeGamesLeft: { decrement: 1 } } });
        if (used.count === 0) throw new ConflictException('Tente novamente');
        entryType = EntryType.FREE;
      } else if (subscriptionActive && s.subscriptionCoversEntry) {
        entryType = EntryType.SUBSCRIPTION;
      } else {
        paid = toCents(room.entryFeeUsd);
        await this.wallet.debit(tx, userId, paid, { type: TransactionType.ENTRY_FEE, tournamentId: room.id });
        entryType = EntryType.PAID;
      }

      const participant = await tx.tournamentParticipant.create({
        data: { tournamentId: room.id, userId, entryType, paidUsd: fromCents(paid) },
      });
      if ((await this.seatCount(tx, room.id)) >= room.maxPlayers) await this.beginCheckin(tx, room, after);
      after.updated.add(room.id);
      return { tournamentId: room.id, participantId: participant.id, entryType, paidUsd: fromCents(paid) };
    }, TX_OPTIONS);

    if (result.entryType === EntryType.PAID) await this.wallet.notify(userId);
    await this.runAfterCommit(after);
    return result;
  }

  /** Leaving is allowed only while the room is still filling. The entry is returned. */
  async leave(userId: string, tournamentId: string) {
    const after = new AfterCommit();
    await this.prisma.$transaction(async (tx) => {
      await this.lockRoom(tx, tournamentId);
      const room = await tx.tournament.findUniqueOrThrow({ where: { id: tournamentId } });
      if (room.status !== TournamentStatus.OPEN) throw new BadRequestException('Não é possível sair depois que o check-in começou');
      const p = await tx.tournamentParticipant.findUnique({ where: { tournamentId_userId: { tournamentId, userId } } });
      if (!p || p.status !== ParticipantStatus.QUEUED && p.status !== ParticipantStatus.WAITLIST) throw new NotFoundException('Você não está nesta sala');
      await this.refundParticipant(tx, p, ParticipantStatus.REFUNDED, 'Saiu da sala antes do check-in', after);
      after.updated.add(tournamentId);
    }, TX_OPTIONS);
    await this.runAfterCommit(after);
    return { ok: true };
  }

  async checkin(userId: string, tournamentId: string) {
    const full = await this.prisma.$transaction(async (tx) => {
      await this.lockRoom(tx, tournamentId);
      const room = await tx.tournament.findUniqueOrThrow({ where: { id: tournamentId } });
      if (room.status !== TournamentStatus.CHECKIN || !room.checkinEndsAt || room.checkinEndsAt < new Date()) {
        throw new BadRequestException('O check-in desta sala não está aberto');
      }
      const p = await tx.tournamentParticipant.findUnique({ where: { tournamentId_userId: { tournamentId, userId } } });
      if (!p || (p.status !== ParticipantStatus.QUEUED && p.status !== ParticipantStatus.CHECKED_IN)) {
        throw new NotFoundException('Você não está nesta sala');
      }
      await tx.tournamentParticipant.update({ where: { id: p.id }, data: { status: ParticipantStatus.CHECKED_IN, checkedIn: true } });
      const checked = await tx.tournamentParticipant.count({ where: { tournamentId, status: ParticipantStatus.CHECKED_IN } });
      return checked >= room.maxPlayers;
    }, TX_OPTIONS);
    if (full) await this.closeCheckin(tournamentId);
    else await this.broadcast(tournamentId);
    return { ok: true };
  }

  /** A player waiting in the next room joins the waiting list of a room in check-in. */
  async joinWaitlist(userId: string, tournamentId: string) {
    const room = await this.prisma.tournament.findUnique({ where: { id: tournamentId } });
    if (!room || room.status !== TournamentStatus.CHECKIN || !room.templateId) throw new BadRequestException('Lista de espera indisponível');
    const mine = await this.prisma.tournamentParticipant.findFirst({
      where: { userId, status: ParticipantStatus.QUEUED, tournament: { templateId: room.templateId, status: TournamentStatus.OPEN } },
    });
    if (!mine) throw new BadRequestException('Entre na próxima sala desta fila para usar a lista de espera');
    await this.prisma.tournamentParticipant.update({ where: { id: mine.id }, data: { status: ParticipantStatus.WAITLIST } });
    return { ok: true, waitingIn: mine.tournamentId };
  }

  // ---------------------------------------------------------------- automatic transitions

  /** End of check-in: refunds who did not confirm, fills seats from the waiting list, and decides the room. */
  async closeCheckin(tournamentId: string) {
    const after = new AfterCommit();
    await this.prisma.$transaction(async (tx) => {
      const preview = await tx.tournament.findUnique({ where: { id: tournamentId } });
      if (!preview) return;
      if (preview.templateId) await this.lockTemplate(tx, preview.templateId);
      await this.lockRoom(tx, tournamentId);
      const room = await tx.tournament.findUniqueOrThrow({ where: { id: tournamentId } });
      if (room.status !== TournamentStatus.CHECKIN) return;

      const missing = await tx.tournamentParticipant.findMany({ where: { tournamentId, status: ParticipantStatus.QUEUED } });
      for (const p of missing) await this.refundParticipant(tx, p, ParticipantStatus.REMOVED, 'Não confirmou o check-in', after);

      let seated = await tx.tournamentParticipant.count({ where: { tournamentId, status: ParticipantStatus.CHECKED_IN } });
      const next = room.templateId
        ? await tx.tournament.findFirst({ where: { templateId: room.templateId, status: TournamentStatus.OPEN, id: { not: room.id } }, orderBy: { createdAt: 'asc' } })
        : null;

      if (next && seated < room.maxPlayers) {
        const standby = await tx.tournamentParticipant.findMany({
          where: { tournamentId: next.id, status: ParticipantStatus.WAITLIST },
          orderBy: { joinedAt: 'asc' },
          take: room.maxPlayers - seated,
        });
        for (const p of standby) {
          await tx.tournamentParticipant.update({
            where: { id: p.id },
            data: { tournamentId: room.id, status: ParticipantStatus.CHECKED_IN, checkedIn: true },
          });
        }
        seated += standby.length;
        after.updated.add(next.id);
      }
      if (next) {
        await tx.tournamentParticipant.updateMany({ where: { tournamentId: next.id, status: ParticipantStatus.WAITLIST }, data: { status: ParticipantStatus.QUEUED } });
      }

      if (seated >= room.minPlayers) {
        await tx.tournament.update({ where: { id: room.id }, data: { status: TournamentStatus.READY } });
      } else if (next) {
        // not enough confirmations: the confirmed players keep their entry and move to the next room
        const confirmed = await tx.tournamentParticipant.findMany({ where: { tournamentId: room.id, status: ParticipantStatus.CHECKED_IN } });
        for (const p of confirmed) {
          const clash = await tx.tournamentParticipant.findUnique({ where: { tournamentId_userId: { tournamentId: next.id, userId: p.userId } } });
          if (clash) {
            await this.refundParticipant(tx, p, ParticipantStatus.REFUNDED, 'Check-in insuficiente', after);
          } else {
            await tx.tournamentParticipant.update({
              where: { id: p.id },
              data: { tournamentId: next.id, status: ParticipantStatus.QUEUED, checkedIn: false },
            });
          }
        }
        await tx.tournament.update({
          where: { id: room.id },
          data: { status: TournamentStatus.CANCELED, cancelReason: 'Check-in insuficiente: jogadores movidos para a próxima sala' },
        });
        if ((await this.seatCount(tx, next.id)) >= next.maxPlayers) await this.beginCheckin(tx, next, after);
        after.updated.add(next.id);
      } else {
        const confirmed = await tx.tournamentParticipant.findMany({ where: { tournamentId: room.id, status: ParticipantStatus.CHECKED_IN } });
        for (const p of confirmed) await this.refundParticipant(tx, p, ParticipantStatus.REFUNDED, 'Check-in insuficiente', after);
        await tx.tournament.update({ where: { id: room.id }, data: { status: TournamentStatus.CANCELED, cancelReason: 'Check-in insuficiente' } });
      }
      after.updated.add(room.id);
    }, TX_OPTIONS);
    await this.runAfterCommit(after);
    await this.promoteReadyRooms();
  }

  /** Rooms with a scheduled time start with whoever is in, if the minimum is reached. */
  async startScheduledRooms() {
    const due = await this.prisma.tournament.findMany({
      where: { status: TournamentStatus.OPEN, startsAt: { lte: new Date() } },
      select: { id: true, templateId: true },
    });
    for (const d of due) {
      const after = new AfterCommit();
      await this.prisma.$transaction(async (tx) => {
        if (d.templateId) await this.lockTemplate(tx, d.templateId);
        const room = await tx.tournament.findUniqueOrThrow({ where: { id: d.id } });
        if (room.status !== TournamentStatus.OPEN) return;
        if ((await this.seatCount(tx, room.id)) >= room.minPlayers) await this.beginCheckin(tx, room, after);
      }, TX_OPTIONS);
      await this.runAfterCommit(after);
    }
  }

  /** With the Krafton API enabled, READY rooms are created automatically while there are free live slots. */
  async promoteReadyRooms() {
    if (!this.rooms.automatic) return;
    const maxLive = await this.settings.get('maxLiveRooms');
    let live = await this.prisma.tournament.count({ where: { status: TournamentStatus.LIVE } });
    const ready = await this.prisma.tournament.findMany({ where: { status: TournamentStatus.READY }, orderBy: { createdAt: 'asc' } });
    for (const room of ready) {
      if (live >= maxLive) break;
      try {
        const creds = await this.rooms.createRoom({
          tournamentId: room.id,
          title: room.title,
          mode: room.mode,
          perspective: room.perspective,
          mapName: room.mapName,
          maxPlayers: room.maxPlayers,
        });
        await this.goLive(room.id, creds, false);
        live++;
      } catch (e) {
        this.logger.error(`Automatic room creation failed for ${room.id}: ${(e as Error).message}`);
        break;
      }
    }
  }

  /** Releases the room name and password to the confirmed players only. */
  async goLive(tournamentId: string, creds: { roomName: string; password: string; roomId?: string }, force: boolean) {
    const s = await this.settings.all();
    const room = await this.prisma.$transaction(async (tx) => {
      await this.lockRoom(tx, tournamentId);
      const current = await tx.tournament.findUniqueOrThrow({ where: { id: tournamentId } });
      if (current.status !== TournamentStatus.READY) throw new BadRequestException('A sala não está pronta para começar');
      const live = await tx.tournament.count({ where: { status: TournamentStatus.LIVE } });
      if (!force && live >= s.maxLiveRooms) throw new BadRequestException(`Limite de ${s.maxLiveRooms} salas ao vivo atingido`);
      const now = new Date();
      return tx.tournament.update({
        where: { id: tournamentId },
        data: {
          status: TournamentStatus.LIVE,
          roomName: creds.roomName,
          roomPassword: creds.password,
          kraftonRoomId: creds.roomId ?? null,
          liveAt: now,
          lobbyEndsAt: new Date(now.getTime() + s.lobbyMinutes * 60_000),
        },
      });
    }, TX_OPTIONS);
    const players = await this.prisma.tournamentParticipant.findMany({
      where: { tournamentId, status: ParticipantStatus.CHECKED_IN },
      select: { userId: true },
    });
    this.realtime.toUsers(players.map((p) => p.userId), 'room:credentials', {
      tournamentId,
      title: room.title,
      roomName: room.roomName,
      password: room.roomPassword,
      lobbyEndsAt: room.lobbyEndsAt,
    });
    await this.broadcast(tournamentId);
    return { ok: true };
  }

  /** Cancels a room and returns every entry that was not returned yet. */
  async cancel(tournamentId: string, reason: string) {
    const after = new AfterCommit();
    const room = await this.prisma.$transaction(async (tx) => {
      await this.lockRoom(tx, tournamentId);
      const current = await tx.tournament.findUniqueOrThrow({ where: { id: tournamentId } });
      if (current.status === TournamentStatus.COMPLETED || current.status === TournamentStatus.CANCELED) {
        throw new BadRequestException('Esta sala já foi encerrada');
      }
      const toRefund = await tx.tournamentParticipant.findMany({
        where: { tournamentId, status: { in: [ParticipantStatus.QUEUED, ParticipantStatus.CHECKED_IN, ParticipantStatus.WAITLIST, ParticipantStatus.PLAYED] } },
      });
      for (const p of toRefund) await this.refundParticipant(tx, p, ParticipantStatus.REFUNDED, reason, after);
      await tx.tournamentParticipant.updateMany({ where: { tournamentId }, data: { prizeWonUsd: 0 } });
      after.updated.add(tournamentId);
      return tx.tournament.update({
        where: { id: tournamentId },
        data: { status: TournamentStatus.CANCELED, cancelReason: reason, prizePoolUsd: 0, rakeUsd: 0 },
      });
    }, TX_OPTIONS);
    if (room.kraftonRoomId) await this.rooms.cancelRoom(room.kraftonRoomId).catch((e) => this.logger.warn(e.message));
    await this.runAfterCommit(after);
    this.realtime.toTournament(tournamentId, 'tournament:canceled', { tournamentId, reason });
    return { ok: true };
  }

  async setStream(tournamentId: string, url: string | null) {
    if (url && !/^https:\/\/(www\.)?(youtube\.com|youtu\.be|twitch\.tv)\//i.test(url)) {
      throw new BadRequestException('Use um link do YouTube ou da Twitch');
    }
    await this.prisma.tournament.update({ where: { id: tournamentId }, data: { streamUrl: url || null } });
    await this.broadcast(tournamentId);
    return { ok: true };
  }

  // ---------------------------------------------------------------- read models

  async roomSummary(id: string) {
    const room = await this.prisma.tournament.findUniqueOrThrow({ where: { id } });
    const groups = await this.prisma.tournamentParticipant.groupBy({
      by: ['status'],
      where: { tournamentId: id },
      _count: true,
    });
    const paid = await this.prisma.tournamentParticipant.aggregate({
      where: { tournamentId: id, entryType: EntryType.PAID, status: { in: [ParticipantStatus.QUEUED, ParticipantStatus.CHECKED_IN, ParticipantStatus.PLAYED] } },
      _sum: { paidUsd: true },
    });
    const count = (s: ParticipantStatus) => groups.find((g) => g.status === s)?._count ?? 0;
    const poolCents = toCents(paid._sum.paidUsd);
    const estimated = poolCents - percentOf(poolCents, Number(room.rakePercentage));
    return {
      id: room.id,
      templateId: room.templateId,
      title: room.title,
      mode: room.mode,
      perspective: room.perspective,
      mapName: room.mapName,
      entryFeeUsd: room.entryFeeUsd.toFixed(2),
      maxPlayers: room.maxPlayers,
      minPlayers: room.minPlayers,
      status: room.status,
      players: count(ParticipantStatus.QUEUED) + count(ParticipantStatus.CHECKED_IN) + count(ParticipantStatus.PLAYED),
      checkedIn: count(ParticipantStatus.CHECKED_IN),
      prizePoolUsd:
        room.status === TournamentStatus.DISPUTE_WINDOW || room.status === TournamentStatus.COMPLETED
          ? room.prizePoolUsd.toFixed(2)
          : fromCents(estimated),
      prizeTable: room.prizeTable,
      startsAt: room.startsAt,
      checkinEndsAt: room.checkinEndsAt,
      liveAt: room.liveAt,
      lobbyEndsAt: room.lobbyEndsAt,
      disputeEndsAt: room.disputeEndsAt,
      completedAt: room.completedAt,
      streamUrl: room.streamUrl,
      cancelReason: room.cancelReason,
      createdAt: room.createdAt,
    };
  }

  async counters() {
    const [filling, checkin, ready, live, maxLive] = await Promise.all([
      this.prisma.tournament.count({ where: { status: TournamentStatus.OPEN } }),
      this.prisma.tournament.count({ where: { status: TournamentStatus.CHECKIN } }),
      this.prisma.tournament.count({ where: { status: TournamentStatus.READY } }),
      this.prisma.tournament.count({ where: { status: TournamentStatus.LIVE } }),
      this.settings.get('maxLiveRooms'),
    ]);
    return { filling, checkin, ready, live, maxLive };
  }

  async listRooms(statuses?: TournamentStatus[]) {
    const where = statuses?.length
      ? { status: { in: statuses } }
      : { status: { in: [...ACTIVE_ROOM, TournamentStatus.DISPUTE_WINDOW] } };
    const rooms = await this.prisma.tournament.findMany({ where, orderBy: { createdAt: 'asc' }, take: 200, select: { id: true } });
    return Promise.all(rooms.map((r) => this.roomSummary(r.id)));
  }

  async recentResults(take = 10) {
    const rooms = await this.prisma.tournament.findMany({
      where: { status: TournamentStatus.COMPLETED },
      orderBy: { completedAt: 'desc' },
      take,
      select: { id: true },
    });
    return Promise.all(rooms.map((r) => this.roomSummary(r.id)));
  }

  async queues() {
    const templates = await this.prisma.queueTemplate.findMany({ where: { isActive: true }, orderBy: { createdAt: 'asc' } });
    return Promise.all(
      templates.map(async (t) => {
        const open = await this.prisma.tournament.findFirst({
          where: { templateId: t.id, status: TournamentStatus.OPEN },
          orderBy: { createdAt: 'asc' },
          select: { id: true },
        });
        return {
          id: t.id,
          title: t.title,
          mode: t.mode,
          perspective: t.perspective,
          mapName: t.mapName,
          entryFeeUsd: t.entryFeeUsd.toFixed(2),
          maxPlayers: t.maxPlayers,
          minPlayers: t.minPlayers,
          prizeTable: t.prizeTable,
          openRoom: open ? await this.roomSummary(open.id) : null,
        };
      }),
    );
  }

  async detail(id: string, userId?: string) {
    const summary = await this.roomSummary(id).catch(() => {
      throw new NotFoundException('Sala não encontrada');
    });
    const me = userId
      ? await this.prisma.tournamentParticipant.findUnique({ where: { tournamentId_userId: { tournamentId: id, userId } } })
      : null;
    const showResults = summary.status === TournamentStatus.DISPUTE_WINDOW || summary.status === TournamentStatus.COMPLETED;
    const participants = await this.prisma.tournamentParticipant.findMany({
      where: {
        tournamentId: id,
        status: showResults
          ? ParticipantStatus.PLAYED
          : { in: [ParticipantStatus.QUEUED, ParticipantStatus.CHECKED_IN] },
      },
      orderBy: showResults ? [{ finalRank: 'asc' }, { kills: 'desc' }] : { joinedAt: 'asc' },
      include: { user: { select: { nickname: true } } },
    });
    return {
      ...summary,
      me: me
        ? {
            status: me.status,
            entryType: me.entryType,
            checkedIn: me.checkedIn,
            finalRank: me.finalRank,
            kills: me.kills,
            prizeWonUsd: me.prizeWonUsd.toFixed(2),
          }
        : null,
      participants: participants.map((p) => ({
        nickname: p.user.nickname,
        checkedIn: p.checkedIn,
        finalRank: p.finalRank,
        kills: p.kills,
        prizeWonUsd: p.prizeWonUsd.toFixed(2),
      })),
    };
  }

  async credentials(userId: string, id: string) {
    const room = await this.prisma.tournament.findUnique({ where: { id } });
    if (!room || room.status !== TournamentStatus.LIVE) throw new NotFoundException('A sala ainda não foi liberada');
    const me = await this.prisma.tournamentParticipant.findUnique({ where: { tournamentId_userId: { tournamentId: id, userId } } });
    if (!me || me.status !== ParticipantStatus.CHECKED_IN) throw new ForbiddenException('Apenas jogadores confirmados recebem a senha');
    return { tournamentId: id, roomName: room.roomName, password: room.roomPassword, lobbyEndsAt: room.lobbyEndsAt };
  }

  async mine(userId: string) {
    const rows = await this.prisma.tournamentParticipant.findMany({
      where: { userId },
      orderBy: { joinedAt: 'desc' },
      take: 30,
      include: { tournament: true },
    });
    return rows.map((p) => ({
      tournamentId: p.tournamentId,
      title: p.tournament.title,
      roomStatus: p.tournament.status,
      status: p.status,
      entryType: p.entryType,
      paidUsd: p.paidUsd.toFixed(2),
      finalRank: p.finalRank,
      kills: p.kills,
      prizeWonUsd: p.prizeWonUsd.toFixed(2),
      checkinEndsAt: p.tournament.checkinEndsAt,
      joinedAt: p.joinedAt,
    }));
  }
}
