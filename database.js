const fs = require("node:fs");
const path = require("node:path");
const session = require("express-session");
const BetterSqlite3 = require("better-sqlite3");

const PROJECT_DIR = __dirname;
const SESSION_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

function getDatabasePath() {
    const configuredPath = process.env.DATABASE_PATH;
    return configuredPath
        ? path.resolve(PROJECT_DIR, configuredPath)
        : path.join(PROJECT_DIR, "data", "house-of-zubby.sqlite");
}

function openDatabase() {
    const databasePath = getDatabasePath();
    fs.mkdirSync(path.dirname(databasePath), { recursive: true });

    const database = new BetterSqlite3(databasePath);
    database.pragma("journal_mode = WAL");
    database.pragma("foreign_keys = ON");
    database.pragma("busy_timeout = 5000");

    const schemaPath = path.join(PROJECT_DIR, "data", "schema.sql");
    database.exec(fs.readFileSync(schemaPath, "utf8"));

    return database;
}

function getExpiryTime(sessionData) {
    const cookieExpiry = sessionData && sessionData.cookie && sessionData.cookie.expires;
    if (cookieExpiry) {
        const parsedExpiry = new Date(cookieExpiry).getTime();
        if (Number.isFinite(parsedExpiry)) return parsedExpiry;
    }

    const maxAge = Number(
        sessionData && sessionData.cookie && sessionData.cookie.originalMaxAge
    );
    return Date.now() + (maxAge > 0 ? maxAge : SESSION_MAX_AGE_MS);
}

// express-session store backed by the same SQLite database as customer accounts.
class SQLiteSessionStore extends session.Store {
    constructor(database) {
        super();
        this.database = database;
        this.readSession = database.prepare(
            "SELECT sess_json FROM sessions WHERE sid = ? AND expires_at > ?"
        );
        this.writeSession = database.prepare(
            "INSERT INTO sessions (sid, sess_json, expires_at) VALUES (?, ?, ?) " +
            "ON CONFLICT(sid) DO UPDATE SET " +
            "sess_json = excluded.sess_json, expires_at = excluded.expires_at"
        );
        this.removeSession = database.prepare("DELETE FROM sessions WHERE sid = ?");
        this.removeExpired = database.prepare("DELETE FROM sessions WHERE expires_at <= ?");

        this.cleanupTimer = setInterval(() => {
            try {
                this.removeExpired.run(Date.now());
            } catch (error) {
                console.error("Could not clean expired sessions:", error.message);
            }
        }, 60 * 60 * 1000);
        this.cleanupTimer.unref();
    }

    get(sessionId, callback) {
        try {
            const row = this.readSession.get(sessionId, Date.now());
            callback(null, row ? JSON.parse(row.sess_json) : null);
        } catch (error) {
            callback(error);
        }
    }

    set(sessionId, sessionData, callback) {
        try {
            const expiresAt = getExpiryTime(sessionData);
            if (expiresAt <= Date.now()) {
                this.removeSession.run(sessionId);
            } else {
                this.writeSession.run(
                    sessionId,
                    JSON.stringify(sessionData),
                    expiresAt
                );
            }
            if (callback) callback(null);
        } catch (error) {
            if (callback) callback(error);
        }
    }

    touch(sessionId, sessionData, callback) {
        this.set(sessionId, sessionData, callback);
    }

    destroy(sessionId, callback) {
        try {
            this.removeSession.run(sessionId);
            if (callback) callback(null);
        } catch (error) {
            if (callback) callback(error);
        }
    }

    close() {
        clearInterval(this.cleanupTimer);
    }
}

module.exports = {
    SQLiteSessionStore,
    getDatabasePath,
    openDatabase
};
