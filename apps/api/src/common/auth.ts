import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
  createParamDecorator,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';

export interface AuthUser {
  id: string;
  role: 'PLAYER' | 'ADMIN';
}

@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(private readonly jwt: JwtService) {}

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest();
    const header: string | undefined = req.headers['authorization'];
    if (!header?.startsWith('Bearer ')) throw new UnauthorizedException('Faça login para continuar');
    try {
      const payload = this.jwt.verify(header.slice(7));
      req.user = { id: payload.sub, role: payload.role } as AuthUser;
      return true;
    } catch {
      throw new UnauthorizedException('Sessão expirada, faça login novamente');
    }
  }
}

@Injectable()
export class AdminGuard extends JwtAuthGuard {
  canActivate(context: ExecutionContext): boolean {
    super.canActivate(context);
    const user: AuthUser = context.switchToHttp().getRequest().user;
    if (user.role !== 'ADMIN') throw new ForbiddenException('Acesso restrito ao administrador');
    return true;
  }
}

export const CurrentUser = createParamDecorator((_data: unknown, ctx: ExecutionContext): AuthUser => {
  return ctx.switchToHttp().getRequest().user;
});
