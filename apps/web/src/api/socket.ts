import { io, Socket } from 'socket.io-client';
import { getToken } from './client';

let socket: Socket | null = null;

export function connectSocket(): Socket {
  if (socket) return socket;
  socket = io({ path: import.meta.env.VITE_SOCKET_PATH ?? '/socket.io', auth: { token: getToken() }, transports: ['websocket', 'polling'] });
  return socket;
}
export function disconnectSocket() { socket?.disconnect(); socket = null; }
export const getSocket = () => socket;
