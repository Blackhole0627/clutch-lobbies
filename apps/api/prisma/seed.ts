import { GameMode, Perspective, PrismaClient, Role } from '@prisma/client';
import * as bcrypt from 'bcryptjs';

try {
  process.loadEnvFile();
} catch {
  // use the real environment
}

const prisma = new PrismaClient();

const DEFAULT_PRIZE_TABLE = [
  { from: 1, to: 1, percent: 25 },
  { from: 2, to: 2, percent: 15 },
  { from: 3, to: 3, percent: 10 },
  { from: 4, to: 5, percent: 6 },
  { from: 6, to: 10, percent: 3.6 },
  { from: 11, to: 20, percent: 2 },
];

async function main() {
  const email = (process.env.ADMIN_EMAIL ?? 'admin@clutchlobbies.com').toLowerCase();
  const password = process.env.ADMIN_PASSWORD;
  if (!password) throw new Error('Set ADMIN_PASSWORD to create the admin account');

  await prisma.user.upsert({
    where: { email },
    update: {},
    create: {
      fullName: 'Administrador',
      email,
      passwordHash: await bcrypt.hash(password, 10),
      dob: new Date('1990-01-01'),
      countryCode: 'BR',
      preferredCurrency: 'BRL',
      nickname: 'admin',
      platform: 'steam',
      role: Role.ADMIN,
      freeGamesLeft: 0,
      wallet: { create: {} },
    },
  });

  if ((await prisma.queueTemplate.count()) === 0) {
    const base = { entryFeeUsd: '2.00', rakePercentage: '15.00', maxPlayers: 100, minPlayers: 60, prizeTable: DEFAULT_PRIZE_TABLE };
    await prisma.queueTemplate.createMany({
      data: [
        { ...base, title: 'Solo FPP · Erangel', mode: GameMode.SOLO, perspective: Perspective.FPP, mapName: 'Erangel' },
        { ...base, title: 'Duo TPP · Miramar', mode: GameMode.DUO, perspective: Perspective.TPP, mapName: 'Miramar' },
        { ...base, title: 'Squad FPP · Erangel', mode: GameMode.SQUAD, perspective: Perspective.FPP, mapName: 'Erangel' },
      ],
    });
  }

  console.log(`Seed done. Admin: ${email}`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
