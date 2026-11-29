import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { TournamentStatus } from '@prisma/client';
import { Job, Queue } from 'bullmq';
import { env } from '../common/env';
import { PrismaService } from '../prisma/prisma.service';
import { ResultsService } from './results.service';
import { TOURNAMENT_QUEUE, TournamentsService } from './tournaments.service';

/** Background worker: check-in deadlines, prize payouts and the periodic sweep. */
@Processor(TOURNAMENT_QUEUE, { concurrency: 4 })
export class TournamentsProcessor extends WorkerHost {
  private readonly logger = new Logger(TournamentsProcessor.name);

  constructor(
    private readonly tournaments: TournamentsService,
    private readonly results: ResultsService,
    private readonly prisma: PrismaService,
  ) {
    super();
  }

  async process(job: Job<{ id?: string }>) {
    switch (job.name) {
      case 'checkin-close':
        return this.tournaments.closeCheckin(job.data.id!);
      case 'dispute-close':
        return this.results.payPrizes(job.data.id!);
      case 'sweep':
        return this.sweep();
      case 'results':
        return this.results.resolveLiveRooms();
      default:
        this.logger.warn(`Unknown job ${job.name}`);
    }
  }

  private async sweep() {
    // check-ins whose delayed job was lost
    const late = await this.prisma.tournament.findMany({
      where: { status: TournamentStatus.CHECKIN, checkinEndsAt: { lte: new Date(Date.now() - 15_000) } },
      select: { id: true },
    });
    for (const r of late) await this.tournaments.closeCheckin(r.id);
    await this.tournaments.startScheduledRooms();
    await this.tournaments.promoteReadyRooms();
    await this.results.payDuePrizes();
  }
}

@Injectable()
export class TournamentsScheduler implements OnApplicationBootstrap {
  constructor(@InjectQueue(TOURNAMENT_QUEUE) private readonly queue: Queue) {}

  async onApplicationBootstrap() {
    if (!env.jobsEnabled) return;
    await this.queue.upsertJobScheduler('sweep-every-20s', { every: 20_000 }, { name: 'sweep', opts: { removeOnComplete: true, removeOnFail: 20 } });
    await this.queue.upsertJobScheduler('results-every-2m', { every: 120_000 }, { name: 'results', opts: { removeOnComplete: true, removeOnFail: 20 } });
  }
}
