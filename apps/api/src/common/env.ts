/** Central access to environment configuration with safe development defaults. */
export const env = {
  get port(): number {
    return Number(process.env.PORT ?? 4000);
  },
  get webOrigin(): string[] {
    return (process.env.WEB_ORIGIN ?? 'http://localhost:3000').split(',').map((s) => s.trim());
  },
  get jwtSecret(): string {
    const secret = process.env.JWT_SECRET;
    if (!secret && process.env.NODE_ENV === 'production') {
      throw new Error('JWT_SECRET is required in production');
    }
    return secret ?? 'dev-only-secret-change-me';
  },
  get redisUrl(): string {
    return process.env.REDIS_URL ?? 'redis://127.0.0.1:6379';
  },
  /** live = real PUBG API, mock = fake responses for local development without an API key */
  get pubgMode(): 'live' | 'mock' {
    return process.env.PUBG_API_KEY ? 'live' : 'mock';
  },
  get pubgApiKey(): string {
    return process.env.PUBG_API_KEY ?? '';
  },
  get pubgRateLimitPerMin(): number {
    return Number(process.env.PUBG_RATE_LIMIT_PER_MIN ?? 10);
  },
  /** manual = admin pastes room credentials, api = Krafton Tournament API (needs partner access) */
  get roomProvider(): 'manual' | 'api' {
    return process.env.KRAFTON_ROOM_MODE === 'api' ? 'api' : 'manual';
  },
  /** mercadopago = real PIX payments, simulated = fake QR codes for development */
  get paymentsMode(): 'mercadopago' | 'simulated' {
    return process.env.MP_ACCESS_TOKEN ? 'mercadopago' : 'simulated';
  },
  get mpAccessToken(): string {
    return process.env.MP_ACCESS_TOKEN ?? '';
  },
  get mpWebhookSecret(): string {
    return process.env.MP_WEBHOOK_SECRET ?? '';
  },
  get publicApiUrl(): string {
    return process.env.PUBLIC_API_URL ?? `http://localhost:${this.port}`;
  },
  get jobsEnabled(): boolean {
    return process.env.JOBS_ENABLED !== 'false';
  },
};

/** Converts a redis:// or rediss:// URL into BullMQ / ioredis connection options. */
export function redisConnection(url = env.redisUrl) {
  const u = new URL(url);
  return {
    host: u.hostname,
    port: Number(u.port || 6379),
    username: u.username ? decodeURIComponent(u.username) : undefined,
    password: u.password ? decodeURIComponent(u.password) : undefined,
    tls: u.protocol === 'rediss:' ? {} : undefined,
    maxRetriesPerRequest: null as null,
  };
}
