-- CreateEnum
CREATE TYPE "Role" AS ENUM ('PLAYER', 'ADMIN');

-- CreateEnum
CREATE TYPE "GamePlatform" AS ENUM ('steam', 'epic', 'psn', 'xbox');

-- CreateEnum
CREATE TYPE "SubscriptionStatus" AS ENUM ('NONE', 'ACTIVE', 'EXPIRED');

-- CreateEnum
CREATE TYPE "TransactionType" AS ENUM ('DEPOSIT', 'ENTRY_FEE', 'PRIZE_PAYOUT', 'WITHDRAWAL', 'REFUND', 'SUBSCRIPTION');

-- CreateEnum
CREATE TYPE "TransactionStatus" AS ENUM ('PENDING', 'COMPLETED', 'FAILED');

-- CreateEnum
CREATE TYPE "Gateway" AS ENUM ('INTERNAL', 'MERCADOPAGO', 'PAYPAL', 'STRIPE', 'SIMULATED');

-- CreateEnum
CREATE TYPE "GameMode" AS ENUM ('SOLO', 'DUO', 'SQUAD');

-- CreateEnum
CREATE TYPE "Perspective" AS ENUM ('FPP', 'TPP');

-- CreateEnum
CREATE TYPE "TournamentStatus" AS ENUM ('OPEN', 'CHECKIN', 'READY', 'LIVE', 'DISPUTE_WINDOW', 'COMPLETED', 'CANCELED');

-- CreateEnum
CREATE TYPE "EntryType" AS ENUM ('PAID', 'FREE', 'SUBSCRIPTION');

-- CreateEnum
CREATE TYPE "ParticipantStatus" AS ENUM ('QUEUED', 'CHECKED_IN', 'WAITLIST', 'REMOVED', 'NO_SHOW', 'PLAYED', 'REFUNDED');

-- CreateTable
CREATE TABLE "users" (
    "id" UUID NOT NULL,
    "full_name" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "password_hash" TEXT NOT NULL,
    "dob" DATE NOT NULL,
    "country_code" VARCHAR(2) NOT NULL,
    "preferred_currency" VARCHAR(3) NOT NULL DEFAULT 'USD',
    "nickname" TEXT NOT NULL,
    "account_id" TEXT,
    "platform" "GamePlatform" NOT NULL,
    "free_games_left" INTEGER NOT NULL DEFAULT 3,
    "subscription_status" "SubscriptionStatus" NOT NULL DEFAULT 'NONE',
    "subscription_until" TIMESTAMP(3),
    "is_verified" BOOLEAN NOT NULL DEFAULT false,
    "role" "Role" NOT NULL DEFAULT 'PLAYER',
    "pix_key" TEXT,
    "payout_email" TEXT,
    "is_blocked" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "wallets" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "balance_usd" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "locked_balance_usd" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "wallets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "transactions" (
    "id" UUID NOT NULL,
    "wallet_id" UUID NOT NULL,
    "type" "TransactionType" NOT NULL,
    "amount_usd" DECIMAL(12,2) NOT NULL,
    "local_amount" DECIMAL(14,2),
    "local_currency" VARCHAR(3),
    "gateway" "Gateway" NOT NULL DEFAULT 'INTERNAL',
    "gateway_tx_id" TEXT,
    "status" "TransactionStatus" NOT NULL DEFAULT 'PENDING',
    "tournament_id" UUID,
    "meta" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "transactions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "queue_templates" (
    "id" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "mode" "GameMode" NOT NULL,
    "perspective" "Perspective" NOT NULL,
    "map_name" TEXT NOT NULL,
    "entry_fee_usd" DECIMAL(10,2) NOT NULL,
    "rake_percentage" DECIMAL(5,2) NOT NULL,
    "max_players" INTEGER NOT NULL DEFAULT 100,
    "min_players" INTEGER NOT NULL DEFAULT 60,
    "prize_table" JSONB NOT NULL,
    "start_every_min" INTEGER NOT NULL DEFAULT 0,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "queue_templates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tournaments" (
    "id" UUID NOT NULL,
    "template_id" UUID,
    "title" TEXT NOT NULL,
    "mode" "GameMode" NOT NULL,
    "perspective" "Perspective" NOT NULL,
    "map_name" TEXT NOT NULL,
    "entry_fee_usd" DECIMAL(10,2) NOT NULL,
    "rake_percentage" DECIMAL(5,2) NOT NULL,
    "prize_pool_usd" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "rake_usd" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "prize_table" JSONB NOT NULL,
    "max_players" INTEGER NOT NULL,
    "min_players" INTEGER NOT NULL,
    "krafton_room_id" TEXT,
    "room_name" TEXT,
    "room_password" TEXT,
    "match_id" TEXT,
    "stream_url" TEXT,
    "status" "TournamentStatus" NOT NULL DEFAULT 'OPEN',
    "starts_at" TIMESTAMP(3),
    "checkin_ends_at" TIMESTAMP(3),
    "live_at" TIMESTAMP(3),
    "lobby_ends_at" TIMESTAMP(3),
    "dispute_ends_at" TIMESTAMP(3),
    "completed_at" TIMESTAMP(3),
    "cancel_reason" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "tournaments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tournament_participants" (
    "id" UUID NOT NULL,
    "tournament_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "entry_type" "EntryType" NOT NULL,
    "paid_usd" DECIMAL(10,2) NOT NULL DEFAULT 0,
    "status" "ParticipantStatus" NOT NULL DEFAULT 'QUEUED',
    "checked_in" BOOLEAN NOT NULL DEFAULT false,
    "final_rank" INTEGER,
    "kills" INTEGER,
    "prize_won_usd" DECIMAL(10,2) NOT NULL DEFAULT 0,
    "joined_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "tournament_participants_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "fx_rates" (
    "currency" VARCHAR(3) NOT NULL,
    "rate" DECIMAL(18,6) NOT NULL,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "fx_rates_pkey" PRIMARY KEY ("currency")
);

-- CreateTable
CREATE TABLE "settings" (
    "key" TEXT NOT NULL,
    "value" JSONB NOT NULL,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "settings_pkey" PRIMARY KEY ("key")
);

-- CreateIndex
CREATE UNIQUE INDEX "users_email_key" ON "users"("email");

-- CreateIndex
CREATE UNIQUE INDEX "users_account_id_key" ON "users"("account_id");

-- CreateIndex
CREATE UNIQUE INDEX "wallets_user_id_key" ON "wallets"("user_id");

-- CreateIndex
CREATE INDEX "transactions_wallet_id_created_at_idx" ON "transactions"("wallet_id", "created_at");

-- CreateIndex
CREATE INDEX "transactions_gateway_gateway_tx_id_idx" ON "transactions"("gateway", "gateway_tx_id");

-- CreateIndex
CREATE INDEX "tournaments_status_idx" ON "tournaments"("status");

-- CreateIndex
CREATE INDEX "tournaments_template_id_status_idx" ON "tournaments"("template_id", "status");

-- CreateIndex
CREATE INDEX "tournament_participants_user_id_idx" ON "tournament_participants"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "tournament_participants_tournament_id_user_id_key" ON "tournament_participants"("tournament_id", "user_id");

-- AddForeignKey
ALTER TABLE "wallets" ADD CONSTRAINT "wallets_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_wallet_id_fkey" FOREIGN KEY ("wallet_id") REFERENCES "wallets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tournaments" ADD CONSTRAINT "tournaments_template_id_fkey" FOREIGN KEY ("template_id") REFERENCES "queue_templates"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tournament_participants" ADD CONSTRAINT "tournament_participants_tournament_id_fkey" FOREIGN KEY ("tournament_id") REFERENCES "tournaments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tournament_participants" ADD CONSTRAINT "tournament_participants_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
