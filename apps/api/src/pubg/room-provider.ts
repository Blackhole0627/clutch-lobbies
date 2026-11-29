import { Injectable, NotImplementedException } from '@nestjs/common';
import { randomInt } from 'crypto';
import { env } from '../common/env';

export interface RoomRequest {
  tournamentId: string;
  title: string;
  mode: string;
  perspective: string;
  mapName: string;
  maxPlayers: number;
}

export interface RoomCredentials {
  roomId?: string;
  roomName: string;
  password: string;
}

export function randomRoomPassword(length = 6): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  return Array.from({ length }, () => chars[randomInt(chars.length)]).join('');
}

/**
 * All communication about custom rooms goes through this single class.
 * manual mode: the admin creates the room in game and submits the name/password in the panel.
 * api mode: the Krafton Tournament API creates and cancels rooms automatically.
 */
@Injectable()
export class RoomProvider {
  get automatic(): boolean {
    return env.roomProvider === 'api';
  }

  /** Suggested credentials for the admin in manual mode. */
  suggest(req: RoomRequest): RoomCredentials {
    return { roomName: `CLUTCH-${req.tournamentId.slice(0, 6).toUpperCase()}`, password: randomRoomPassword() };
  }

  async createRoom(req: RoomRequest): Promise<RoomCredentials> {
    if (!this.automatic) throw new NotImplementedException('Modo manual: o administrador informa a sala');
    // The Krafton Tournament API is only available with partner access.
    // When the client receives the access and documentation, the request goes here:
    // POST <tournament api>/rooms { map, mode, perspective, password } -> { roomId, roomName }
    throw new NotImplementedException('Tournament API da Krafton aguardando acesso de parceiro');
  }

  async cancelRoom(_roomId: string): Promise<void> {
    if (!this.automatic) return;
    throw new NotImplementedException('Tournament API da Krafton aguardando acesso de parceiro');
  }
}
