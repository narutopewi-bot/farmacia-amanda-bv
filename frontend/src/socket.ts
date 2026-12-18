import { io } from 'socket.io-client';
import { getAuthToken } from './utils/authSession';

// Connect to current origin (Vite proxy forwards /socket.io to backend 5000)
export const socket = io(window.location.origin, {
  transports: ['websocket', 'polling'],
  autoConnect: true,
  reconnection: true,
  reconnectionDelay: 1000,
  auth: (cb) => {
    cb({ token: getAuthToken() });
  }
});

export function refreshSocketAuth() {
  if (socket.connected) {
    socket.disconnect();
  }
  socket.connect();
}
