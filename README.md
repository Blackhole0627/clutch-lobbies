# Clutch Lobbies

Automated PUBG: Battlegrounds tournament platform: player accounts with PUBG nickname verification, USD wallet with local currency display, deposits by PIX, card and PayPal, automatic withdrawals (PIX, PayPal, bank account), paid queues with check-in and waiting list, room release to confirmed players, results from the official PUBG API, automatic prize payouts and season ranking.

## Stack

| Part | Technology |
| --- | --- |
| Frontend (`apps/web`) | Next.js 15, React 19, TypeScript, Tailwind CSS 4 |
| Backend (`apps/api`) | NestJS 11, TypeScript, Prisma 6 |
| Database | PostgreSQL (wallets, immutable ledger, rooms) |
| Queues / cache | Redis + BullMQ (check-in timers, prize payouts, PUBG API rate limit) |
| Real time | Socket.io (room counters, check-in alerts, room name and password delivery) |

## Local development

Requirements: Node.js 20+, PostgreSQL 14+, Redis 6+.

```bash
npm install

# backend
cp apps/api/.env.example apps/api/.env      # fill DATABASE_URL, REDIS_URL, JWT_SECRET, ADMIN_PASSWORD
cd apps/api
npx prisma migrate deploy
npm run seed                                # creates the admin account and three default queues
npm run start:dev                           # http://localhost:4000

# frontend (another terminal)
echo "NEXT_PUBLIC_API_URL=http://localhost:4000" > apps/web/.env.local
npm run dev:web                             # http://localhost:3000
```

Tests: `npm test` (unit tests for money, prizes, exchange rates, age check and match parsing).

## Integration modes

Every outside integration runs in a safe development mode until its credentials are set. Test payments only exist when `PAYMENTS_SIMULATION` is on (default in development, never by default in production):

| Variable | Empty | Filled |
| --- | --- | --- |
| `PUBG_API_KEY` | mock: nickname check is simulated, admin can simulate results | live PUBG API (players, matches) |
| `MP_ACCESS_TOKEN` | test PIX with a "pay" button | real PIX deposits (Payments API) and PIX withdrawals (Payouts API, needs `MP_PAYOUT_PRIVATE_KEY` in production) |
| `STRIPE_SECRET_KEY` | test card deposits and bank withdrawals | Stripe Checkout (card) and Stripe Connect transfers to the player bank account; webhook `/payments/stripe/webhook` |
| `PAYPAL_CLIENT_ID` / `PAYPAL_CLIENT_SECRET` | test PayPal deposits and withdrawals | PayPal Orders (deposit) and PayPal Payouts (withdrawal to the PayPal e-mail) |
| `KRAFTON_ROOM_MODE` | `manual`: admin creates the custom match and submits name/password in the panel | `api`: Krafton Tournament API (requires partner access) |

## Withdrawals

Withdrawals up to the admin limit (`autoWithdrawalMaxUsd`, default $200) are paid automatically by a background job through the chosen provider; larger ones wait for the admin, who can pay them automatically or mark them as paid by hand. A failed payout returns the money to the player wallet. Every payout uses an idempotency key, so a retry never pays twice.

## Load test

Tested locally with 50 simultaneous rooms of 100 players (5,000 players with live socket connections): every join, check-in, room release, result and prize payout succeeded, and every wallet balance matched its ledger.

## How a room works

1. Players join a queue (free game, active subscription or $2 from the wallet).
2. When the room fills (or reaches the minimum at the scheduled time), a 5 minute check-in starts and the next room opens.
3. Players who do not confirm are refunded; players waiting in the next room can take freed seats (waiting list).
4. With enough confirmations the room is ready; the room name and password go only to confirmed players.
5. After the match, the result is read from the PUBG API: no-shows are refunded, the room is cancelled if fewer than 30% joined, the rake is kept and prizes follow the admin prize table.
6. After a 30 minute dispute window, prizes are credited to the wallets.

All rules (entry fee, rake, check-in time, dispute window, live room limit, subscription price, etc.) are editable in the admin panel.

## Deployment

- Frontend: Vercel, project root `apps/web`, env `NEXT_PUBLIC_API_URL`.
- Backend: any Node host (AWS, DigitalOcean, Railway, Render): `npm run build -w apps/api`, `npx prisma migrate deploy`, `npm start -w apps/api`.
- Managed PostgreSQL and Redis. Set `PUBLIC_API_URL` (used for the Mercado Pago webhook) and `WEB_ORIGIN` (CORS).
