"use client";

import { io, Socket } from "socket.io-client";
import { API_URL, getToken, Room } from "./api";

/**
 * Listens to the batched lobby updates (rooms that changed in the last second).
 * `apply` patches the page state from the message and returns true when a full reload is needed
 * (e.g. a room changed status); reloads are spread over a few seconds so thousands of open
 * tabs do not hit the API at the same moment.
 */
export function subscribeLobby(apply: (rooms: Room[]) => boolean, reload: () => void) {
  const s = getSocket();
  let timer: ReturnType<typeof setTimeout> | null = null;
  const onUpdate = (rooms: Room[]) => {
    if (apply(rooms) && !timer) {
      timer = setTimeout(() => {
        timer = null;
        reload();
      }, 1000 + Math.random() * 3000);
    }
  };
  s.on("lobby:update", onUpdate);
  return () => {
    s.off("lobby:update", onUpdate);
    if (timer) clearTimeout(timer);
  };
}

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
