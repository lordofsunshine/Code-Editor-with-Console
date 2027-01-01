import Fastify from 'fastify';
import fastifyStatic from '@fastify/static';
import fastifyCookie from '@fastify/cookie';
import fastifySession from '@fastify/session';
import fastifyHelmet from '@fastify/helmet';
import { Signer } from '@fastify/cookie';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import fs from 'fs';
import { SqliteSessionStore } from './sessionStore.js';
import { Database } from './database.js';
import { authRoutes } from './routes/auth.js';
import { fileRoutes } from './routes/files.js';
import { projectRoutes } from './routes/projects.js';
import { warningRoutes } from './routes/warnings.js';
import { invitationRoutes } from './routes/invitations.js';
import { settingsRoutes } from './routes/settings.js';
import { searchRoutes } from './routes/search.js';
import { chatRoutes } from './routes/chat.js';
import { initCleanupTasks } from './cleanup.js';
import { initSocket } from './socket.js';
import { initStorage } from './utils/fileManager.js';
import { USERNAME_PATTERN } from './utils/request.js';
import chalk from 'chalk';
import crypto from 'crypto';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const fastify = Fastify({
  logger: process.env.NODE_ENV === 'production',
  trustProxy: process.env.TRUST_PROXY === 'true',
  bodyLimit: 50 * 1024 * 1024,
  requestIdLogLabel: 'reqId',
  disableRequestLogging: true,
  connectionTimeout: 30000,
  keepAliveTimeout: 5000
});

console.log(chalk.cyan('Initializing Code Editor...'));

const db = new Database();

console.log(chalk.green('Database initialized'));

await initStorage();

console.log(chalk.green('Storage initialized'));

initCleanupTasks(db);

console.log(chalk.green('Cleanup tasks registered'));

function loadSessionSecret() {
  if (process.env.SESSION_SECRET) {
    return process.env.SESSION_SECRET;
  }
  const dataDir = process.env.VERCEL ? join(process.env.TMPDIR || '/tmp', 'code-editor-data') : join(process.cwd(), 'data');
  const secretPath = join(dataDir, '.session-secret');
  try {
    if (!fs.existsSync(dataDir)) {
      fs.mkdirSync(dataDir, { recursive: true });
    }
    if (fs.existsSync(secretPath)) {
      const saved = fs.readFileSync(secretPath, 'utf8').trim();
      if (saved.length >= 32) {
        return saved;
      }
    }
    const generated = crypto.randomBytes(32).toString('hex');
    fs.writeFileSync(secretPath, generated, { mode: 0o600 });
    return generated;
  } catch (err) {
    return crypto.randomBytes(32).toString('hex');
  }
}

const sessionSecret = loadSessionSecret();
const sessionSigner = new Signer([sessionSecret], 'sha256');
const sessionStore = new SqliteSessionStore(db);

await fastify.register(fastifyHelmet, {
  contentSecurityPolicy: false,
  crossOriginEmbedderPolicy: false,
  crossOriginOpenerPolicy: false,
  crossOriginResourcePolicy: false,
  originAgentCluster: false,
  hsts: false
});

await fastify.register(fastifyCookie, {
  secret: sessionSecret
});

await fastify.register(fastifySession, {
  secret: sessionSigner,
  store: sessionStore,
  cookieName: 'sessionId',
  cookie: {
    secure: process.env.COOKIE_SECURE === 'true' || process.env.NODE_ENV === 'production',
    httpOnly: true,
    sameSite: 'strict',
    path: '/',
    maxAge: 1000 * 60 * 60 * 24 * 7
  },
  saveUninitialized: false,
  rolling: true
});

fastify.addHook('onRequest', (request, reply, done) => {
  if (request.session && !request.session.csrfToken) {
    request.session.csrfToken = crypto.randomBytes(32).toString('hex');
  }
  done();
});

fastify.addHook('preHandler', (request, reply, done) => {
  const exemptMethods = ['GET', 'HEAD', 'OPTIONS'];

  if (exemptMethods.includes(request.method)) {
    return done();
  }

  let normalizedPath = request.routeOptions?.url || request.url.split('?')[0];
  try {
    normalizedPath = decodeURIComponent(normalizedPath);
  } catch (err) {
    return reply.code(400).send({ error: 'Invalid request path' });
  }

  if (normalizedPath.startsWith('/api/') && request.session?.userId) {
    const clientToken = request.headers['x-csrf-token'];
    const sessionToken = request.session.csrfToken;

    if (!sessionToken || !clientToken || typeof clientToken !== 'string' || clientToken !== sessionToken) {
      return reply.code(403).send({ error: 'Invalid CSRF token' });
    }
  }

  done();
});

fastify.decorate('db', db);
fastify.decorate('io', null);

fastify.addHook('preHandler', (request, reply, done) => {
  reply.header('X-Content-Type-Options', 'nosniff');
  reply.header('X-XSS-Protection', '1; mode=block');
  reply.header('Referrer-Policy', 'no-referrer-when-downgrade');
  done();
});

await fastify.register(authRoutes, { prefix: '/api/auth' });
await fastify.register(fileRoutes, { prefix: '/api/files' });
await fastify.register(projectRoutes, { prefix: '/api/projects' });
await fastify.register(warningRoutes, { prefix: '/api/warnings' });
await fastify.register(invitationRoutes, { prefix: '/api/invitations' });
await fastify.register(settingsRoutes, { prefix: '/api/settings' });
await fastify.register(searchRoutes, { prefix: '/api/search' });
await fastify.register(chatRoutes, { prefix: '/api/chat' });

async function redirectToProject(request, reply, includePath) {
  try {
    if (!request.session.userId) {
      return reply.redirect('/auth');
    }

    const username = request.params.username;
    const projectName = request.params.projectName;
    const filePath = includePath ? request.params['*'] || '' : '';

    if (!username || typeof username !== 'string' || username.length < 3 || username.length > 100) {
      return reply.redirect('/error?code=404');
    }

    if (!projectName || typeof projectName !== 'string' || projectName.length < 1 || projectName.length > 100) {
      return reply.redirect('/error?code=404');
    }

    if (!USERNAME_PATTERN.test(username)) {
      return reply.redirect('/error?code=404');
    }

    if (filePath && (filePath.includes('..') || filePath.includes('\0') || filePath.length > 500)) {
      return reply.redirect('/error?code=400');
    }

    const project = db.getProjectByUsernameAndName(username, projectName);
    if (!project) {
      return reply.redirect('/error?code=404');
    }

    if (!db.hasProjectAccess(project.id, request.session.userId)) {
      return reply.redirect('/error?code=403');
    }

    db.updateProjectLastAccess(project.id);
    db.updateUserLastAccess(request.session.userId);

    const normalizedPath = filePath ? filePath.replace(/\/+/g, '/').replace(/^\//, '').replace(/\/$/, '') : '';
    
    const queryParams = new URLSearchParams();
    queryParams.set('projectId', project.id.toString());
    if (normalizedPath) {
      queryParams.set('filePath', normalizedPath);
    }

    reply.redirect(`/editor?${queryParams.toString()}`);
  } catch (err) {
    fastify.log.error(err);
    return reply.redirect('/error?code=500');
  }
}

fastify.get('/@:username/:projectName/*', (request, reply) => {
  return redirectToProject(request, reply, true);
});

fastify.get('/@:username/:projectName', (request, reply) => {
  return redirectToProject(request, reply, false);
});

await fastify.register(fastifyStatic, {
  root: join(__dirname, '..', 'public'),
  prefix: '/'
});

fastify.get('/editor', (request, reply) => {
  if (!request.session.userId) {
    return reply.redirect('/auth');
  }
  reply.sendFile('editor.html');
});

fastify.get('/auth', (request, reply) => {
  if (request.session.userId) {
    return reply.redirect('/editor');
  }
  reply.sendFile('auth.html');
});

fastify.get('/', (request, reply) => {
  reply.sendFile('index.html');
});

fastify.get('/error', (request, reply) => {
  reply.sendFile('other/error.html');
});

fastify.get('/terms', (request, reply) => {
  reply.sendFile('other/terms.html');
});

fastify.setNotFoundHandler((request, reply) => {
  if (request.headers.accept && request.headers.accept.includes('text/html')) {
    reply.redirect('/error?code=404');
  } else {
    reply.status(404).send({ error: 'Not found' });
  }
});

fastify.setErrorHandler((error, request, reply) => {
  if (error.validation) {
    reply.status(400).send({ error: 'Validation error' });
  } else if (error.statusCode === 429) {
    reply.status(429).send({ error: 'Too many requests' });
  } else if (error.statusCode === 403) {
    if (request.headers.accept && request.headers.accept.includes('text/html')) {
      reply.redirect('/error?code=403');
    } else {
      reply.status(403).send({ error: 'Forbidden' });
    }
  } else if (error.statusCode === 401) {
    if (request.headers.accept && request.headers.accept.includes('text/html')) {
      reply.redirect('/error?code=401');
    } else {
      reply.status(401).send({ error: 'Unauthorized' });
    }
  } else if (error.statusCode && error.statusCode >= 400 && error.statusCode < 500) {
    const statusCode = error.statusCode;
    const message = statusCode === 413 ? 'Payload too large' : (error.message || 'Request error');
    reply.status(statusCode).send({ error: message });
  } else {
    fastify.log.error(error);
    if (request.headers.accept && request.headers.accept.includes('text/html')) {
      reply.redirect('/error?code=500');
    } else {
      reply.status(500).send({ error: 'Internal server error' });
    }
  }
});

const start = async () => {
  try {
    const port = Number(process.env.PORT) || 3000;
    const host = process.env.HOST || '127.0.0.1';
    await fastify.listen({ port, host });
    
    const io = initSocket(fastify.server, db, {
      signer: sessionSigner,
      sessionStore
    });
    fastify.io = io;
    
    console.log('\n' + chalk.cyan.bold('='.repeat(50)));
    console.log(chalk.green.bold('  code-editor Started Successfully'));
    console.log(chalk.cyan.bold('='.repeat(50)));
    console.log(chalk.white('  Server:    ') + chalk.yellow.bold(`http://${host}:${port}`));
    console.log(chalk.white('  WebSocket: ') + chalk.green('Initialized'));
    console.log(chalk.white('  Cleanup:   ') + chalk.blue('Scheduled'));
    console.log(chalk.white('  Database:  ') + chalk.magenta('Connected'));
    console.log(chalk.cyan.bold('='.repeat(50)) + '\n');
  } catch (err) {
    console.log('\n' + chalk.red.bold('='.repeat(50)));
    console.log(chalk.red.bold('  Server Failed to Start'));
    console.log(chalk.red.bold('='.repeat(50)));
    console.error(chalk.red(err));
    console.log(chalk.red.bold('='.repeat(50)) + '\n');
    process.exit(1);
  }
};

if (!process.env.VERCEL) {
  start();
}

export { fastify, db };
