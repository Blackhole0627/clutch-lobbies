export const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000";

const TOKEN_KEY = "clutch.token";

export function getToken(): string | null {
  if (typeof window === "undefined") return null;
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function setToken(token: string | null) {
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token);
    else localStorage.removeItem(TOKEN_KEY);
  } catch {
    // storage unavailable (private mode): the session lasts until the tab closes
  }
}

export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message);
  }
}

export async function api<T = any>(path: string, options: { method?: string; body?: unknown } = {}): Promise<T> {
  const token = getToken();
  const res = await fetch(`${API_URL}${path}`, {
    method: options.method ?? (options.body !== undefined ? "POST" : "GET"),
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    cache: "no-store",
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = Array.isArray(data?.message) ? data.message[0] : data?.message;
    if (res.status === 401 && token) setToken(null);
    throw new ApiError(msg || "Algo deu errado, tente novamente", res.status);
  }
  return data as T;
}

export interface User {
  id: string;
  fullName: string;
  email: string;
  dob: string;
  countryCode: string;
  preferredCurrency: string;
  nickname: string;
  accountId: string | null;
  platform: "steam" | "epic" | "psn" | "xbox";
  freeGamesLeft: number;
  subscriptionStatus: "NONE" | "ACTIVE" | "EXPIRED";
  subscriptionUntil: string | null;
  isVerified: boolean;
  role: "PLAYER" | "ADMIN";
  pixKey: string | null;
  payoutEmail: string | null;
  stripeConnected: boolean;
  stripePayoutsReady: boolean;
  wallet?: { balanceUsd: string; lockedBalanceUsd: string };
}

export type RoomStatus = "OPEN" | "CHECKIN" | "READY" | "LIVE" | "DISPUTE_WINDOW" | "COMPLETED" | "CANCELED";

export interface PrizeRow {
  from: number;
  to: number;
  percent: number;
}

export interface Room {
  id: string;
  templateId: string | null;
  title: string;
  mode: "SOLO" | "DUO" | "SQUAD";
  perspective: "FPP" | "TPP";
  mapName: string;
  entryFeeUsd: string;
  maxPlayers: number;
  minPlayers: number;
  status: RoomStatus;
  players: number;
  checkedIn: number;
  prizePoolUsd: string;
  prizeTable: PrizeRow[];
  startsAt: string | null;
  checkinEndsAt: string | null;
  liveAt: string | null;
  lobbyEndsAt: string | null;
  disputeEndsAt: string | null;
  completedAt: string | null;
  streamUrl: string | null;
  cancelReason: string | null;
  createdAt: string;
}

export interface Queue {
  id: string;
  title: string;
  mode: Room["mode"];
  perspective: Room["perspective"];
  mapName: string;
  entryFeeUsd: string;
  maxPlayers: number;
  minPlayers: number;
  prizeTable: PrizeRow[];
  openRoom: Room | null;
}
