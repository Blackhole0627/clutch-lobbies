import { BadRequestException, ConflictException, Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { User } from '@prisma/client';
import * as bcrypt from 'bcryptjs';
import { isAdult } from '../common/age';
import { PrismaService } from '../prisma/prisma.service';
import { LoginDto, RegisterDto } from './auth.dto';

const COUNTRY_CURRENCY: Record<string, string> = {
  BR: 'BRL',
  AR: 'ARS',
  CL: 'CLP',
  CO: 'COP',
  PE: 'PEN',
  MX: 'MXN',
  UY: 'UYU',
  PY: 'PYG',
  BO: 'BOB',
};

export function publicUser(user: User) {
  return {
    id: user.id,
    fullName: user.fullName,
    email: user.email,
    dob: user.dob,
    countryCode: user.countryCode,
    preferredCurrency: user.preferredCurrency,
    nickname: user.nickname,
    accountId: user.accountId,
    platform: user.platform,
    freeGamesLeft: user.freeGamesLeft,
    subscriptionStatus:
      user.subscriptionStatus === 'ACTIVE' && user.subscriptionUntil && user.subscriptionUntil < new Date()
        ? 'EXPIRED'
        : user.subscriptionStatus,
    subscriptionUntil: user.subscriptionUntil,
    isVerified: user.isVerified,
    role: user.role,
    pixKey: user.pixKey,
    payoutEmail: user.payoutEmail,
    stripeConnected: Boolean(user.stripeAccountId),
    stripePayoutsReady: user.stripePayoutsReady,
    createdAt: user.createdAt,
  };
}

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
  ) {}

  async register(dto: RegisterDto) {
    const dob = new Date(dto.dob);
    if (!isAdult(dob)) throw new BadRequestException('A plataforma é exclusiva para maiores de 18 anos');
    const exists = await this.prisma.user.findUnique({ where: { email: dto.email } });
    if (exists) throw new ConflictException('Este e-mail já está cadastrado');

    const user = await this.prisma.user.create({
      data: {
        fullName: dto.fullName.trim(),
        email: dto.email,
        passwordHash: await bcrypt.hash(dto.password, 10),
        dob,
        countryCode: dto.countryCode,
        preferredCurrency: COUNTRY_CURRENCY[dto.countryCode] ?? 'USD',
        platform: dto.platform,
        nickname: dto.nickname,
        wallet: { create: {} },
      },
    });
    return this.session(user);
  }

  async login(dto: LoginDto) {
    const user = await this.prisma.user.findUnique({ where: { email: dto.email } });
    if (!user || !(await bcrypt.compare(dto.password, user.passwordHash))) {
      throw new UnauthorizedException('E-mail ou senha incorretos');
    }
    if (user.isBlocked) throw new UnauthorizedException('Conta bloqueada, fale com o suporte');
    return this.session(user);
  }

  private session(user: User) {
    const token = this.jwt.sign({ sub: user.id, role: user.role });
    return { token, user: publicUser(user) };
  }
}
