import { Server } from 'socket.io';
import jwt from 'jsonwebtoken';
import { parse } from 'cookie';
import { env } from '../config/env.js';
import { User } from '../models/index.js';
import { atLeast } from '../utils/http.js';

let io;
export function initSocket(server) {
  io = new Server(server, { cors: { origin: env.origins, credentials: true } });
  io.use(async (socket, next) => {
    try {
      const token = parse(socket.handshake.headers.cookie || '').access_token || socket.handshake.auth?.token;
      const d = jwt.verify(token, env.jwtSecret);
      const user = await User.findByPk(d.id);
      if (!user?.isActive || user.tokenVersion !== d.tv) throw new Error('bad');
      socket.data.user = user; next();
    } catch { next(new Error('unauthorized')); }
  });
  io.on('connection', (socket) => {
    const u = socket.data.user;
    socket.join(`user:${u.id}`);
    if (atLeast(u, 'admin')) socket.join('admins'); // only admins receive business alerts
  });
  return io;
}
export const emitToAdmins = (event, payload) => io?.to('admins').emit(event, payload);
