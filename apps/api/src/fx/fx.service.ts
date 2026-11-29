import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { PrismaService } from '../prisma/prisma.service';
import { SettingsService } from '../settings/settings.service';
import { SUPPORTED_CURRENCIES, localPrice } from './fx-math';

@Injectable()
export class FxService implements OnModuleInit {
  private readonly logger = new Logger(FxService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
  ) {}

  async onModuleInit() {
    const latest = await this.prisma.fxRate.findFirst({ orderBy: { updatedAt: 'desc' } });
    if (latest && Date.now() - latest.updatedAt.getTime() < 24 * 3600_000) return;
    try {
      await this.refresh();
    } catch (e) {
      this.logger.warn(`FX refresh failed: ${(e as Error).message}`);
      if (!latest) await this.saveFallback();
    }
  }

  /** Approximate rates used only if the provider is unreachable on the very first start. */
  private async saveFallback() {
    const fallback: Record<string, number> = { USD: 1, BRL: 5.4, ARS: 1350, CLP: 950, COP: 4000, PEN: 3.6, MXN: 18.5 };
    for (const [currency, rate] of Object.entries(fallback)) {
      await this.prisma.fxRate.upsert({ where: { currency }, create: { currency, rate }, update: {} });
    }
  }

  /** Daily update of the official USD rates. */
  @Cron('0 6 * * *', { timeZone: 'UTC' })
  async refresh() {
    const res = await fetch('https://open.er-api.com/v6/latest/USD');
    if (!res.ok) throw new Error(`FX provider HTTP ${res.status}`);
    const data = (await res.json()) as { result: string; rates: Record<string, number> };
    if (data.result !== 'success') throw new Error('FX provider returned an error');
    for (const currency of SUPPORTED_CURRENCIES) {
      const rate = currency === 'USD' ? 1 : data.rates[currency];
      if (!rate) continue;
      await this.prisma.fxRate.upsert({
        where: { currency },
        create: { currency, rate },
        update: { rate },
      });
    }
    this.logger.log('FX rates updated');
  }

  async rates(): Promise<Record<string, number>> {
    const rows = await this.prisma.fxRate.findMany();
    const map: Record<string, number> = { USD: 1 };
    for (const r of rows) map[r.currency] = Number(r.rate);
    return map;
  }

  /** Public table used by the frontend currency switcher. */
  async publicTable() {
    const [rates, spread, entryFee] = await Promise.all([
      this.rates(),
      this.settings.get('fxSpreadPct'),
      this.settings.get('entryFeeDefaultUsd'),
    ]);
    const updated = await this.prisma.fxRate.findFirst({ orderBy: { updatedAt: 'desc' } });
    return {
      spreadPct: spread,
      updatedAt: updated?.updatedAt ?? null,
      currencies: SUPPORTED_CURRENCIES.filter((c) => rates[c]).map((currency) => ({
        currency,
        rate: rates[currency],
        entryFeeLocal: localPrice(entryFee, rates[currency], currency, spread),
      })),
    };
  }

  async convert(usd: number, currency: string): Promise<number> {
    const rates = await this.rates();
    const rate = rates[currency];
    if (!rate) throw new Error(`Moeda não suportada: ${currency}`);
    return localPrice(usd, rate, currency, await this.settings.get('fxSpreadPct'));
  }
}
