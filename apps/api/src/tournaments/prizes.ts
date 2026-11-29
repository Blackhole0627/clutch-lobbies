export interface PrizeRow {
  from: number;
  to: number;
  /** percent of the prize pool paid to EACH placement inside the range */
  percent: number;
}

export interface Placement {
  participantId: string;
  rank: number;
}

/** Validates the admin prize table: ranges inside 1..100, no overlap, total at most 100%. */
export function validatePrizeTable(table: unknown): PrizeRow[] {
  if (!Array.isArray(table) || table.length === 0) throw new Error('Tabela de prêmios vazia');
  const rows = table.map((r: any) => ({ from: Number(r.from), to: Number(r.to), percent: Number(r.percent) }));
  const used = new Set<number>();
  let total = 0;
  for (const r of rows) {
    if (!Number.isInteger(r.from) || !Number.isInteger(r.to) || r.from < 1 || r.to < r.from || r.to > 100) {
      throw new Error('Faixa de colocação inválida na tabela de prêmios');
    }
    if (!Number.isFinite(r.percent) || r.percent <= 0) throw new Error('Percentual inválido na tabela de prêmios');
    for (let p = r.from; p <= r.to; p++) {
      if (used.has(p)) throw new Error(`Colocação ${p} repetida na tabela de prêmios`);
      used.add(p);
    }
    total += r.percent * (r.to - r.from + 1);
  }
  if (total > 100.0001) throw new Error(`A tabela de prêmios soma ${total.toFixed(2)}%, o máximo é 100%`);
  return rows;
}

export function percentForRank(table: PrizeRow[], rank: number): number {
  return table.find((r) => rank >= r.from && rank <= r.to)?.percent ?? 0;
}

/**
 * Splits the prize pool by placement. Players with the same placement (duo / squad teams)
 * share that placement's prize equally. Cents lost to rounding go to the best placement, so a
 * table that adds up to 100% pays out the whole pool. Money of placements nobody took is not paid
 * (the caller books it as rake).
 */
export function computePrizes(table: PrizeRow[], placements: Placement[], poolCents: number): Map<string, number> {
  const result = new Map<string, number>();
  const byRank = new Map<number, string[]>();
  for (const p of placements) {
    if (!byRank.has(p.rank)) byRank.set(p.rank, []);
    byRank.get(p.rank)!.push(p.participantId);
    result.set(p.participantId, 0);
  }
  let basisPoints = 0;
  let paid = 0;
  let best: string | null = null;
  for (const [rank, ids] of [...byRank].sort((a, b) => a[0] - b[0])) {
    const pct = percentForRank(table, rank);
    if (pct <= 0) continue;
    const bp = Math.round(pct * 100);
    basisPoints += bp;
    const rankCents = Math.floor((poolCents * bp) / 10000);
    const each = Math.floor(rankCents / ids.length);
    for (const id of ids) result.set(id, each);
    paid += each * ids.length;
    best ??= ids[0];
  }
  const leftover = Math.floor((poolCents * basisPoints) / 10000) - paid;
  if (best && leftover > 0) result.set(best, result.get(best)! + leftover);
  return result;
}
