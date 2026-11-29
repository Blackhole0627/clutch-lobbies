export interface ParsedMatchPlayer {
  accountId: string;
  name: string;
  winPlace: number;
  kills: number;
}

export interface ParsedMatch {
  id: string;
  createdAt: Date;
  matchType: string;
  gameMode: string;
  mapName: string;
  telemetryUrl: string | null;
  players: ParsedMatchPlayer[];
}

interface JsonApiResource {
  type: string;
  id: string;
  attributes?: Record<string, any>;
}

/** Extracts placement and kills of every player from the official PUBG match JSON. */
export function parseMatch(json: { data: JsonApiResource; included?: JsonApiResource[] }): ParsedMatch {
  const attrs = json.data.attributes ?? {};
  const included = json.included ?? [];
  const players: ParsedMatchPlayer[] = included
    .filter((r) => r.type === 'participant')
    .map((r) => {
      const s = r.attributes?.stats ?? {};
      return {
        accountId: String(s.playerId ?? ''),
        name: String(s.name ?? ''),
        winPlace: Number(s.winPlace ?? 0),
        kills: Number(s.kills ?? 0),
      };
    })
    .filter((p) => p.accountId.startsWith('account.'));
  const asset = included.find((r) => r.type === 'asset');
  return {
    id: json.data.id,
    createdAt: new Date(attrs.createdAt),
    matchType: String(attrs.matchType ?? ''),
    gameMode: String(attrs.gameMode ?? ''),
    mapName: String(attrs.mapName ?? ''),
    telemetryUrl: asset?.attributes?.URL ?? null,
    players,
  };
}
