import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { Job, Queue } from 'bullmq';
import { env } from '../common/env';
import { PAYMENTS_QUEUE, WithdrawalsService } from './withdrawals.service';

/** Background worker for automatic withdrawals. */
@Processor(PAYMENTS_QUEUE, { concurrency: 2 })
export class PaymentsProcessor extends WorkerHost {
  private readonly logger = new Logger(PaymentsProcessor.name);

  constructor(private readonly withdrawals: WithdrawalsService) {
    super();
  }

  async process(job: Job<{ id?: string; attempt?: number }>) {
    switch (job.name) {
      case 'payout':
        return this.withdrawals.payout(job.data.id!);
      case 'payout-check':
        return this.withdrawals.check(job.data.id!, job.data.attempt ?? 0);
      case 'payout-sweep':
        return this.withdrawals.sweep();
      default:
        this.logger.warn(`Unknown job ${job.name}`);
    }
  }
}

@Injectable()
export class PaymentsScheduler implements OnApplicationBootstrap {
  constructor(@InjectQueue(PAYMENTS_QUEUE) private readonly queue: Queue) {}

  async onApplicationBootstrap() {
    if (!env.jobsEnabled) return;
    await this.queue.upsertJobScheduler('payout-sweep-every-5m', { every: 300_000 }, { name: 'payout-sweep', opts: { removeOnComplete: true, removeOnFail: 20 } });
  }
}
