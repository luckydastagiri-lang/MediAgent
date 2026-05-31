import path from 'path';
import fs from 'fs';

const DB_PATH = path.resolve(process.cwd(), 'mediagent.db');
const JSON_DB_PATH = path.resolve(process.cwd(), 'mediagent_db.json');

export interface DbMessage {
  id: string;
  sessionId: string;
  role: string;
  content: string;
  createdAt: string;
  imageUrl?: string;
  triageData?: string; // Stringified JSON
  audioUrl?: string;
  modalityUsed?: string;
}

export interface DbSession {
  id: string;
  title: string;
  createdAt: string;
  lastActive: string;
  riskLevel?: string;
}

// Fallback JSON structure helper
interface JsonDatabase {
  sessions: Record<string, DbSession>;
  messages: Record<string, DbMessage[]>;
}

function loadJsonDb(): JsonDatabase {
  try {
    if (fs.existsSync(JSON_DB_PATH)) {
      const content = fs.readFileSync(JSON_DB_PATH, 'utf-8');
      return JSON.parse(content);
    }
  } catch (e) {
    console.warn('JSON DB reading failure, resetting:', e);
  }
  return { sessions: {}, messages: {} };
}

function saveJsonDb(data: JsonDatabase) {
  try {
    fs.writeFileSync(JSON_DB_PATH, JSON.stringify(data, null, 2), 'utf-8');
  } catch (e) {
    console.error('JSON DB writing failure:', e);
  }
}

let sqlite3: any = null;
let db: any = null;
let useFallback = false;

/**
 * Initializes tables in the local SQLite file or prepares self-healing JSON fallback folder paths.
 */
export const initDb = async (): Promise<void> => {
  try {
    const sqlite3Module = await import('sqlite3');
    sqlite3 = sqlite3Module.default || sqlite3Module;
    
    return new Promise((resolve) => {
      db = new sqlite3.Database(DB_PATH, (err: any) => {
        if (err) {
          console.warn('SQLite binary available but failed to connect. Falling back to JSON database:', err.message);
          useFallback = true;
          resolve();
        } else {
          db.serialize(() => {
            db.run(
              `CREATE TABLE IF NOT EXISTS sessions (
                id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                createdAt TEXT NOT NULL,
                lastActive TEXT NOT NULL,
                riskLevel TEXT
              )`,
              (err1: any) => {
                if (err1) {
                  console.warn('SQLite sessions table setup error. Falling back to JSON database:', err1.message);
                  useFallback = true;
                }
              }
            );

            db.run(
              `CREATE TABLE IF NOT EXISTS messages (
                id TEXT PRIMARY KEY,
                sessionId TEXT NOT NULL,
                role TEXT NOT NULL,
                content TEXT NOT NULL,
                createdAt TEXT NOT NULL,
                imageUrl TEXT,
                triageData TEXT,
                audioUrl TEXT,
                modalityUsed TEXT,
                FOREIGN KEY(sessionId) REFERENCES sessions(id) ON DELETE CASCADE
              )`,
              (err2: any) => {
                if (err2 || useFallback) {
                  useFallback = true;
                }
                console.log(useFallback ? 'Running on self-healing JSON File Database Backup' : 'Opened SQLite database successfully');
                resolve();
              }
            );
          });
        }
      });
    });
  } catch (err: any) {
    console.warn('Failed to load sqlite3 native binary. Activating high-performance portable JSON File Database Fallback:', err.message);
    useFallback = true;
  }
};

/**
 * Gets all sessions, ordered by lastActive desc.
 */
export const getSessions = (): Promise<DbSession[]> => {
  if (useFallback) {
    return new Promise((resolve) => {
      const dbData = loadJsonDb();
      const list = Object.values(dbData.sessions).sort(
        (a: any, b: any) => new Date(b.lastActive).getTime() - new Date(a.lastActive).getTime()
      );
      resolve(list);
    });
  }

  return new Promise((resolve, reject) => {
    db.all(
      `SELECT * FROM sessions ORDER BY lastActive DESC`,
      [],
      (err: any, rows: DbSession[]) => {
        if (err) return reject(err);
        resolve(rows);
      }
    );
  });
};

/**
 * Creates a new session.
 */
export const createSession = (id: string, title: string): Promise<void> => {
  const now = new Date().toISOString();
  if (useFallback) {
    return new Promise((resolve) => {
      const dbData = loadJsonDb();
      dbData.sessions[id] = {
        id,
        title,
        createdAt: now,
        lastActive: now,
        riskLevel: undefined
      };
      saveJsonDb(dbData);
      resolve();
    });
  }

  return new Promise((resolve, reject) => {
    db.run(
      `INSERT INTO sessions (id, title, createdAt, lastActive, riskLevel)
       VALUES (?, ?, ?, ?, ?)`,
      [id, title, now, now, null],
      (err: any) => {
        if (err) return reject(err);
        resolve();
      }
    );
  });
};

/**
 * Deletes a session and its cascading messages.
 */
export const deleteSession = (sessionId: string): Promise<void> => {
  if (useFallback) {
    return new Promise((resolve) => {
      const dbData = loadJsonDb();
      delete dbData.sessions[sessionId];
      delete dbData.messages[sessionId];
      saveJsonDb(dbData);
      resolve();
    });
  }

  return new Promise((resolve, reject) => {
    db.serialize(() => {
      db.run(`DELETE FROM messages WHERE sessionId = ?`, [sessionId], (err: any) => {
        if (err) return reject(err);
      });
      db.run(`DELETE FROM sessions WHERE id = ?`, [sessionId], (err: any) => {
        if (err) return reject(err);
        resolve();
      });
    });
  });
};

/**
 * Updates a session's lastActive timestamp and optional riskLevel.
 */
export const updateSessionMeta = (sessionId: string, riskLevel?: string | null): Promise<void> => {
  const now = new Date().toISOString();
  if (useFallback) {
    return new Promise((resolve) => {
      const dbData = loadJsonDb();
      if (dbData.sessions[sessionId]) {
        dbData.sessions[sessionId].lastActive = now;
        if (riskLevel !== undefined) {
          dbData.sessions[sessionId].riskLevel = riskLevel || undefined;
        }
        saveJsonDb(dbData);
      }
      resolve();
    });
  }

  return new Promise((resolve, reject) => {
    if (riskLevel !== undefined) {
      db.run(
        `UPDATE sessions SET lastActive = ?, riskLevel = ? WHERE id = ?`,
        [now, riskLevel, sessionId],
        (err: any) => {
          if (err) return reject(err);
          resolve();
        }
      );
    } else {
      db.run(
        `UPDATE sessions SET lastActive = ? WHERE id = ?`,
        [now, sessionId],
        (err: any) => {
          if (err) return reject(err);
          resolve();
        }
      );
    }
  });
};

/**
 * Saves a new triage message.
 */
export const saveMessage = (
  id: string,
  sessionId: string,
  role: 'user' | 'assistant',
  content: string,
  imageUrl?: string | null,
  triageData?: any | null,
  audioUrl?: string | null,
  modalityUsed?: string | null
): Promise<void> => {
  const now = new Date().toISOString();
  const triageDataStr = triageData ? JSON.stringify(triageData) : null;

  if (useFallback) {
    return new Promise((resolve) => {
      const dbData = loadJsonDb();
      if (!dbData.messages[sessionId]) {
        dbData.messages[sessionId] = [];
      }
      dbData.messages[sessionId].push({
        id,
        sessionId,
        role,
        content,
        createdAt: now,
        imageUrl: imageUrl || undefined,
        triageData: triageDataStr || undefined,
        audioUrl: audioUrl || undefined,
        modalityUsed: modalityUsed || 'text'
      });
      saveJsonDb(dbData);
      resolve();
    });
  }

  return new Promise((resolve, reject) => {
    db.run(
      `INSERT INTO messages (id, sessionId, role, content, createdAt, imageUrl, triageData, audioUrl, modalityUsed)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, sessionId, role, content, now, imageUrl || null, triageDataStr, audioUrl || null, modalityUsed || 'text'],
      (err: any) => {
        if (err) return reject(err);
        resolve();
      }
    );
  });
};

/**
 * Retrieves all messages for a session, ordered by createdAt asc.
 */
export const getSessionMessages = (sessionId: string): Promise<DbMessage[]> => {
  if (useFallback) {
    return new Promise((resolve) => {
      const dbData = loadJsonDb();
      const list = dbData.messages[sessionId] || [];
      const sorted = [...list].sort(
        (a: any, b: any) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
      );
      resolve(sorted);
    });
  }

  return new Promise((resolve, reject) => {
    db.all(
      `SELECT * FROM messages WHERE sessionId = ? ORDER BY createdAt ASC`,
      [sessionId],
      (err: any, rows: DbMessage[]) => {
        if (err) return reject(err);
        resolve(rows);
      }
    );
  });
};
