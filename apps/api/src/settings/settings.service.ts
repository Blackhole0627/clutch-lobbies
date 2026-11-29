import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';

export const DEFAULT_SETTINGS = {
  entryFeeDefaultUsd: 2,
  rakeDefaultPct: 15,
  minDepositUsd: 10,
  minWithdrawalUsd: 10,
  /** true = withdrawals up to autoWithdrawalMaxUsd are paid automatically by the provider */
  autoWithdrawals: true,
  /** larger withdrawals wait for the admin (anti-fraud) */
  autoWithdrawalMaxUsd: 200,
  subscriptionPriceUsd: 9.99,
  subscriptionDays: 30,
  /** true = an active subscription replaces the entry fee */
  subscriptionCoversEntry: true,
  fxSpreadPct: 4,
  maxLiveRooms: 50,
  checkinMinutes: 5,
  lobbyMinutes: 5,
  disputeMinutes: 30,
  /** cancel and refund the room when fewer than this % of checked-in players appear in the match */
  ghostThresholdPct: 30,
  /** minutes after going live before the results worker starts looking for the match */
  resultsDelayMin: 10,
  /** start of the current season for the ranking (ISO date) */
  seasonStart: '2026-12-01',
  supportEmail: '',
};

export type Settings = typeof DEFAULT_SETTINGS;
export type SettingKey = keyof Settings;

@Injectable()
export class SettingsService {
  private cache: { value: Settings; at: number } | null = null;

  constructor(private readonly prisma: PrismaService) {}

  async all(): Promise<Settings> {
    if (this.cache && Date.now() - this.cache.at < 5000) return this.cache.value;
    const rows = await this.prisma.setting.findMany();
    const value = { ...DEFAULT_SETTINGS } as Record<string, unknown>;
    for (const row of rows) {
      if (row.key in DEFAULT_SETTINGS) value[row.key] = row.value;
    }
    this.cache = { value: value as Settings, at: Date.now() };
    return value as Settings;
  }

  async get<K extends SettingKey>(key: K): Promise<Settings[K]> {
    return (await this.all())[key];
  }

  async update(patch: Record<string, unknown>): Promise<Settings> {
    for (const [key, raw] of Object.entries(patch)) {
      if (!(key in DEFAULT_SETTINGS)) continue;
      const expected = typeof DEFAULT_SETTINGS[key as SettingKey];
      let value: string | number | boolean;
      if (expected === 'number') {
        value = Number(raw);
        if (!Number.isFinite(value) || value < 0) continue;
      } else if (expected === 'boolean') {
        value = raw === true || raw === 'true';
      } else {
        value = String(raw ?? '');
      }
      await this.prisma.setting.upsert({
        where: { key },
        create: { key, value: value as Prisma.InputJsonValue },
        update: { value: value as Prisma.InputJsonValue },
      });
    }
    this.cache = null;
    return this.all();
  }
}
