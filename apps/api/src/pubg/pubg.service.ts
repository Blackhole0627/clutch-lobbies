import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { createHash } from 'crypto';
import { Job, Queue, QueueEvents } from 'bullmq';
import { env, redisConnection } from '../common/env';
import { ParsedMatch, parseMatch } from './match-parser';

export const PUBG_QUEUE = 'pubg-api';
const BASE_URL = 'https://api.pubg.com';

/** Maps our platform field to the PUBG API shard. */
export function shardFor(platform: string): string {
  switch (platform) {
    case 'psn':
      return 'psn';
    case 'xbox':
      return 'xbox';
    case 'epic':
      return process.env.PUBG_SHARD_EPIC ?? 'steam';
    default:
      return 'steam';
  }
}

export interface PubgPlayer {
  accountId: string;
  name: string;
  matchIds: string[];
}

async function pubgFetch(path: string): Promise<{ status: number; body: any }> {
  const res = await fetch(`${BASE_URL}${path}`, {
    headers: { Authorization: `Bearer ${env.pubgApiKey}`, Accept: 'application/vnd.api+json' },
  });
  if (res.status === 404) return { status: 404, body: null };
  if (!res.ok) throw new Error(`PUBG API HTTP ${res.status}`);
  return { status: res.status, body: await res.json() };
}

/**
 * Worker for rate-limited PUBG endpoints (players).
 * The limiter keeps the calls inside the API key limit (default 10 per minute).
 */
@Processor(PUBG_QUEUE, { limiter: { max: Number(process.env.PUBG_RATE_LIMIT_PER_MIN ?? 10), duration: 60_000 } })
export class PubgProcessor extends WorkerHost {
  async process(job: Job<{ path: string }>) {
    return pubgFetch(job.data.path);
  }
}

@Injectable()
export class PubgService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PubgService.name);
  private events?: QueueEvents;

  constructor(@InjectQueue(PUBG_QUEUE) private readonly queue: Queue) {}

  async onModuleInit() {
    if (env.pubgMode === 'live') {
      this.events = new QueueEvents(PUBG_QUEUE, { connection: redisConnection() });
    } else {
      this.logger.warn('PUBG_API_KEY not set: running PUBG integration in MOCK mode');
    }
  }

  async onModuleDestroy() {
    await this.events?.close();
  }

  get mode() {
    return env.pubgMode;
  }

  private async limited(path: string): Promise<{ status: number; body: any }> {
    const job = await this.queue.add('get', { path }, { attempts: 3, backoff: { type: 'exponential', delay: 5000 }, removeOnComplete: 200, removeOnFail: 200 });
    return job.waitUntilFinished(this.events!, 120_000);
  }

  /** Looks up a player by in-game name. Returns null when the name does not exist. */
  async findPlayerByName(platform: string, name: string): Promise<PubgPlayer | null> {
    if (env.pubgMode === 'mock') {
      if (name.toLowerCase().startsWith('invalid')) return null;
      const hash = createHash('sha1').update(name.toLowerCase()).digest('hex').slice(0, 24);
      return { accountId: `account.mock${hash}`, name, matchIds: [] };
    }
    const { status, body } = await this.limited(
      `/shards/${shardFor(platform)}/players?filter[playerNames]=${encodeURIComponent(name)}`,
    );
    if (status === 404 || !body?.data?.length) return null;
    return this.toPlayer(body.data[0]);
  }

  /** Looks up up to 10 players by account id (used to find a room's match). */
  async findPlayersByIds(platform: string, accountIds: string[]): Promise<PubgPlayer[]> {
    if (env.pubgMode === 'mock' || accountIds.length === 0) return [];
    const ids = accountIds.slice(0, 10).map(encodeURIComponent).join(',');
    const { status, body } = await this.limited(`/shards/${shardFor(platform)}/players?filter[playerIds]=${ids}`);
    if (status === 404 || !body?.data) return [];
    return body.data.map((d: any) => this.toPlayer(d));
  }

  /** The matches endpoint is not rate limited by PUBG, so it is called directly. */
  async getMatch(platform: string, matchId: string): Promise<ParsedMatch | null> {
    if (env.pubgMode === 'mock') return null;
    const { status, body } = await pubgFetch(`/shards/${shardFor(platform)}/matches/${encodeURIComponent(matchId)}`);
    if (status === 404) return null;
    return parseMatch(body);
  }

  private toPlayer(d: any): PubgPlayer {
    return {
      accountId: d.id,
      name: d.attributes?.name ?? '',
      matchIds: (d.relationships?.matches?.data ?? []).map((m: any) => m.id),
    };
  }
}
