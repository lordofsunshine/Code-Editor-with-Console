const METADATA_KEY = '__fastifySessionMetadata';

function getExpiresAt(session) {
  const expires = session?.cookie?.expires;
  if (!expires) {
    return null;
  }
  const timestamp = new Date(expires).getTime();
  return Number.isNaN(timestamp) ? null : timestamp;
}

export class SqliteSessionStore {
  constructor(db) {
    this.db = db;
  }

  set(sessionId, session, callback) {
    try {
      this.db.saveSession(sessionId, JSON.stringify(session), getExpiresAt(session));
      callback(null);
    } catch (err) {
      callback(err);
    }
  }

  get(sessionId, callback) {
    try {
      callback(null, this.db.getSession(sessionId) || null);
    } catch (err) {
      callback(err);
    }
  }

  compareAndSet(sessionId, expectedGeneration, session, callback) {
    const current = this.db.getSession(sessionId);
    const currentGeneration = current?.[METADATA_KEY]?.generation ?? sessionId;
    if (!current || currentGeneration !== expectedGeneration) {
      const error = new Error('The session does not exist or has changed');
      error.code = 'ENOENT';
      callback(error);
      return;
    }
    this.set(sessionId, session, callback);
  }

  destroy(sessionId, callback) {
    try {
      this.db.deleteSession(sessionId);
      callback(null);
    } catch (err) {
      callback(err);
    }
  }
}
