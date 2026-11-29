"use client";

import { io, Socket } from "socket.io-client";
import { API_URL, getToken } from "./api";

let socket: Socket | null = null;
let socketToken: string | null = null;

/** One shared connection per tab. Reconnects with the new token after login or logout. */
export function getSocket(): Socket {
  const token = getToken();
  if (socket && socketToken === token) return socket;
  socket?.disconnect();
  socketToken = token;
  socket = io(API_URL, { auth: token ? { token } : {}, transports: ["websocket", "polling"] });
  return socket;
}
