import { Server } from 'socket.io';
import { WRITE_ROLES, parsePositiveInteger } from './utils/request.js';

const SESSION_PREFIX = '@fastify/session:v1.';
const SESSION_METADATA_KEY = '__fastifySessionMetadata';
const MAX_CONTENT_SIZE = 10 * 1024 * 1024;

function parseCookies(header) {
  const cookies = {};
  if (!header || typeof header !== 'string') {
    return cookies;
  }
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index === -1) {
      continue;
    }
    const name = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    if (name) {
      try {
        cookies[name] = decodeURIComponent(value);
      } catch (err) {
        cookies[name] = value;
      }
    }
  }
  return cookies;
}

function decodeSessionValue(value) {
  if (typeof value !== 'string' || !value.startsWith(SESSION_PREFIX)) {
    return null;
  }
  try {
    const decoded = JSON.parse(Buffer.from(value.slice(SESSION_PREFIX.length), 'base64url').toString('utf8'));
    if (Array.isArray(decoded) && decoded.length === 2 && typeof decoded[0] === 'string' && typeof decoded[1] === 'string') {
      return { sessionStoreId: decoded[0], sessionId: decoded[1] };
    }
  } catch (err) {
    return null;
  }
  return null;
}

function validateChanges(changes) {
  if (!Array.isArray(changes) || changes.length === 0 || changes.length > 200) {
    return null;
  }
  const result = [];
  let totalTextLength = 0;
  for (const change of changes) {
    if (!change || typeof change !== 'object') {
      return null;
    }
    const { rangeOffset, rangeLength, text } = change;
    if (!Number.isInteger(rangeOffset) || rangeOffset < 0 || rangeOffset > MAX_CONTENT_SIZE) {
      return null;
    }
    if (!Number.isInteger(rangeLength) || rangeLength < 0 || rangeLength > MAX_CONTENT_SIZE) {
      return null;
    }
    if (typeof text !== 'string' || text.length > MAX_CONTENT_SIZE) {
      return null;
    }
    totalTextLength += text.length;
    if (totalTextLength > MAX_CONTENT_SIZE) {
      return null;
    }
    result.push({ rangeOffset, rangeLength, text });
  }
  return result;
}

export function initSocket(server, db, { signer, sessionStore }) {
  const io = new Server(server, {
    transports: ['websocket', 'polling'],
    allowEIO3: false,
    pingTimeout: 60000,
    pingInterval: 25000
  });

  const getProjectId = (projectId) => parsePositiveInteger(projectId);
  const getProjectFileIds = (projectId, fileId) => {
    const normalizedProjectId = parsePositiveInteger(projectId);
    const normalizedFileId = parsePositiveInteger(fileId);
    return normalizedProjectId && normalizedFileId
      ? { projectId: normalizedProjectId, fileId: normalizedFileId }
      : null;
  };
  const canWrite = (projectId, userId) => WRITE_ROLES.has(db.getUserRole(projectId, userId));

  io.use((socket, next) => {
    try {
      const cookies = parseCookies(socket.handshake.headers?.cookie);
      const rawCookie = cookies.sessionId;
      if (!rawCookie || !signer) {
        return next(new Error('Authentication error'));
      }
      const unsigned = signer.unsign(rawCookie);
      if (!unsigned || unsigned.valid === false || typeof unsigned.value !== 'string') {
        return next(new Error('Authentication error'));
      }
      const decoded = decodeSessionValue(unsigned.value);
      if (!decoded || typeof sessionStore?.get !== 'function') {
        return next(new Error('Authentication error'));
      }
      sessionStore.get(decoded.sessionStoreId, (err, session) => {
        if (err || !session) {
          return next(new Error('Authentication error'));
        }
        const generation = session[SESSION_METADATA_KEY]?.generation ?? decoded.sessionStoreId;
        if (generation !== decoded.sessionId) {
          return next(new Error('Authentication error'));
        }
        const expires = session.cookie?.expires;
        if (expires && new Date(expires).getTime() <= Date.now()) {
          return next(new Error('Authentication error'));
        }
        const userId = parsePositiveInteger(session.userId);
        if (!userId) {
          return next(new Error('Authentication error'));
        }
        const user = db.getUserById(userId);
        if (!user) {
          return next(new Error('Authentication error'));
        }
        socket.userId = user.id;
        socket.username = user.username;
        socket.data.activeRooms = new Set();
        next();
      });
    } catch (error) {
      return next(new Error('Authentication error'));
    }
  });

  const projectRooms = new Map();

  const addProjectUser = (projectId, userId) => {
    if (!projectRooms.has(projectId)) {
      projectRooms.set(projectId, new Map());
    }
    const users = projectRooms.get(projectId);
    users.set(userId, (users.get(userId) || 0) + 1);
  };

  const removeProjectUser = (projectId, userId) => {
    const users = projectRooms.get(projectId);
    if (!users) {
      return;
    }
    const count = users.get(userId) || 0;
    if (count <= 1) {
      users.delete(userId);
    } else {
      users.set(userId, count - 1);
    }
    if (users.size === 0) {
      projectRooms.delete(projectId);
    }
  };

  const emitCollaboratorsUpdate = (projectId) => {
    const users = projectRooms.get(projectId);
    const collaborators = users ? Array.from(users.keys()) : [];
    io.to(`project:${projectId}`).emit('collaborators-update', {
      collaborators,
      projectId
    });
  };

  const leaveSocketFromProject = (socket, projectId) => {
    if (!socket.data.activeRooms?.has(projectId)) {
      return;
    }
    socket.leave(`project:${projectId}`);
    socket.data.activeRooms.delete(projectId);
    removeProjectUser(projectId, socket.userId);
    emitCollaboratorsUpdate(projectId);
  };

  io.removeUserFromProject = (projectId, userId) => {
    const normalizedProjectId = parsePositiveInteger(projectId);
    if (!normalizedProjectId) {
      return;
    }
    for (const socket of io.sockets.sockets.values()) {
      if (socket.userId === userId) {
        leaveSocketFromProject(socket, normalizedProjectId);
      }
    }
  };

  io.on('connection', (socket) => {
    socket.on('join-project', (projectId) => {
      const normalizedProjectId = getProjectId(projectId);
      if (!normalizedProjectId) {
        socket.emit('error', { message: 'Invalid project ID' });
        return;
      }

      if (!db.hasProjectAccess(normalizedProjectId, socket.userId)) {
        socket.emit('error', { message: 'Access denied' });
        return;
      }

      socket.join(`project:${normalizedProjectId}`);

      if (!socket.data.activeRooms.has(normalizedProjectId)) {
        socket.data.activeRooms.add(normalizedProjectId);
        addProjectUser(normalizedProjectId, socket.userId);
      }

      emitCollaboratorsUpdate(normalizedProjectId);
      socket.emit('joined-project', { projectId: normalizedProjectId });
    });

    socket.on('leave-project', (projectId) => {
      const normalizedProjectId = getProjectId(projectId);
      if (!normalizedProjectId) {
        return;
      }
      leaveSocketFromProject(socket, normalizedProjectId);
    });

    socket.on('file-change', (payload) => {
      if (!payload || typeof payload !== 'object') {
        socket.emit('error', { message: 'Invalid data' });
        return;
      }
      const { projectId, fileId, changes, cursorPosition, isTyping } = payload;
      const ids = getProjectFileIds(projectId, fileId);
      if (!ids) {
        socket.emit('error', { message: 'Invalid data' });
        return;
      }

      if (!db.hasProjectAccess(ids.projectId, socket.userId)) {
        socket.emit('error', { message: 'Access denied' });
        return;
      }

      if (!canWrite(ids.projectId, socket.userId)) {
        socket.emit('error', { message: 'Access denied' });
        return;
      }

      const validatedChanges = validateChanges(changes);
      if (!validatedChanges) {
        socket.emit('error', { message: 'Invalid content' });
        return;
      }

      socket.to(`project:${ids.projectId}`).emit('file-updated', {
        fileId: ids.fileId,
        changes: validatedChanges,
        userId: socket.userId,
        username: socket.username,
        cursorPosition: cursorPosition && typeof cursorPosition === 'object' ? cursorPosition : null,
        isTyping: !!isTyping
      });
    });

    socket.on('file-created', (payload) => {
      if (!payload || typeof payload !== 'object') {
        socket.emit('error', { message: 'Invalid data' });
        return;
      }
      const { projectId, file } = payload;
      const normalizedProjectId = getProjectId(projectId);
      if (!normalizedProjectId) {
        socket.emit('error', { message: 'Invalid data' });
        return;
      }

      if (!db.hasProjectAccess(normalizedProjectId, socket.userId)) {
        socket.emit('error', { message: 'Access denied' });
        return;
      }

      if (!canWrite(normalizedProjectId, socket.userId)) {
        socket.emit('error', { message: 'Access denied' });
        return;
      }

      if (!file || typeof file !== 'object' || typeof file.name !== 'string' || file.name.length > 255 || typeof file.path !== 'string' || file.path.length > 500) {
        socket.emit('error', { message: 'Invalid file data' });
        return;
      }

      socket.to(`project:${normalizedProjectId}`).emit('file-added', {
        file,
        userId: socket.userId,
        username: socket.username
      });
    });

    socket.on('file-deleted', (payload) => {
      if (!payload || typeof payload !== 'object') {
        socket.emit('error', { message: 'Invalid data' });
        return;
      }
      const { projectId, fileId } = payload;
      const ids = getProjectFileIds(projectId, fileId);
      if (!ids) {
        socket.emit('error', { message: 'Invalid data' });
        return;
      }

      if (!db.hasProjectAccess(ids.projectId, socket.userId)) {
        socket.emit('error', { message: 'Access denied' });
        return;
      }

      if (!canWrite(ids.projectId, socket.userId)) {
        socket.emit('error', { message: 'Access denied' });
        return;
      }

      socket.to(`project:${ids.projectId}`).emit('file-removed', {
        fileId: ids.fileId,
        userId: socket.userId,
        username: socket.username
      });
    });

    socket.on('cursor-move', (payload) => {
      if (!payload || typeof payload !== 'object') {
        return;
      }
      const { projectId, fileId, position } = payload;
      const ids = getProjectFileIds(projectId, fileId);
      if (!ids) {
        return;
      }

      if (!db.hasProjectAccess(ids.projectId, socket.userId)) {
        return;
      }

      socket.to(`project:${ids.projectId}`).emit('cursor-position', {
        fileId: ids.fileId,
        userId: socket.userId,
        username: socket.username,
        position
      });
    });

    socket.on('disconnect', () => {
      for (const projectId of Array.from(socket.data.activeRooms || [])) {
        leaveSocketFromProject(socket, projectId);
      }
    });
  });

  return io;
}
