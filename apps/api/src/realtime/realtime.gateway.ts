import { Logger } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import {
  ConnectedSocket,
  MessageBody,
  OnGatewayConnection,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import { Server, Socket } from 'socket.io';
import { env } from '../common/env';

/**
 * Real-time channel: room counters for everyone, and private events
 * (check-in, room credentials, wallet updates) for each logged user.
 */
@WebSocketGateway({ cors: { origin: env.webOrigin, credentials: true } })
export class RealtimeGateway implements OnGatewayConnection {
  private readonly logger = new Logger(RealtimeGateway.name);

  @WebSocketServer()
  server: Server;

  constructor(private readonly jwt: JwtService) {}

  handleConnection(client: Socket) {
    client.join('lobby');
    const token = client.handshake.auth?.token as string | undefined;
    if (!token) return;
    try {
      const payload = this.jwt.verify(token);
      client.data.userId = payload.sub;
      client.join(`user:${payload.sub}`);
    } catch {
      this.logger.debug('Socket connected with an invalid token');
    }
  }

  @SubscribeMessage('watch')
  watch(@ConnectedSocket() client: Socket, @MessageBody() body: { tournamentId?: string }) {
    if (body?.tournamentId) client.join(`t:${body.tournamentId}`);
    return { ok: true };
  }

  @SubscribeMessage('unwatch')
  unwatch(@ConnectedSocket() client: Socket, @MessageBody() body: { tournamentId?: string }) {
    if (body?.tournamentId) client.leave(`t:${body.tournamentId}`);
    return { ok: true };
  }

  toUser(userId: string, event: string, data: unknown) {
    this.server?.to(`user:${userId}`).emit(event, data);
  }

  toUsers(userIds: string[], event: string, data: unknown) {
    if (!this.server || userIds.length === 0) return;
    this.server.to(userIds.map((id) => `user:${id}`)).emit(event, data);
  }

  toLobby(event: string, data: unknown) {
    this.server?.to('lobby').emit(event, data);
  }

  toTournament(tournamentId: string, event: string, data: unknown) {
    this.server?.to(`t:${tournamentId}`).emit(event, data);
  }
}
