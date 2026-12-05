
const session = require("express-session");
const pool = require("./postgres");

const SESSION_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

// Calculate when a session should expire.
function getExpiryTime(sessionData) {
    const cookieExpiry = sessionData?.cookie?.expires;

    if (cookieExpiry) {
        const parsedExpiry = new Date(cookieExpiry).getTime();
        if (Number.isFinite(parsedExpiry)) return parsedExpiry;
    }

    const maxAge = Number(sessionData?.cookie?.originalMaxAge);

    return Date.now() +
        (maxAge > 0 ? maxAge : SESSION_MAX_AGE_MS);
}

// PostgreSQL-backed Express session store.
class PostgresSessionStore extends session.Store {
    constructor() {
        super();

        // Remove expired sessions every hour.
        this.cleanupTimer = setInterval(async () => {
            try {
                await pool.query(
                    "DELETE FROM sessions WHERE expires_at <= $1",
                    [Date.now()]
                );
            } catch (error) {
                console.error(
                    "Could not clean expired sessions:",
                    error.message
                );
            }
        }, 60 * 60 * 1000);

        this.cleanupTimer.unref();
    }

    // Retrieve a session.
    get(sessionId, callback) {
        pool.query(
            "SELECT sess_json FROM sessions WHERE sid = $1 AND expires_at > $2",
            [sessionId, Date.now()]
        )
        .then(result => {
            const sessionData = result.rows[0]
                ? JSON.parse(result.rows[0].sess_json)
                : null;

            callback(null, sessionData);
        })
        .catch(callback);
    }

    // Save or update a session.
    set(sessionId, sessionData, callback) {
        const expiresAt = getExpiryTime(sessionData);

        const operation = expiresAt <= Date.now()
            ? pool.query(
                "DELETE FROM sessions WHERE sid = $1",
                [sessionId]
            )
            : pool.query(
                `INSERT INTO sessions (sid, sess_json, expires_at)
                 VALUES ($1, $2, $3)
                 ON CONFLICT (sid)
                 DO UPDATE SET
                    sess_json = EXCLUDED.sess_json,
                    expires_at = EXCLUDED.expires_at`,
                [sessionId, JSON.stringify(sessionData), expiresAt]
            );

        operation
            .then(() => callback?.(null))
            .catch(error => callback?.(error));
    }

    // Extend an existing session.
    touch(sessionId, sessionData, callback) {
        this.set(sessionId, sessionData, callback);
    }

    // Delete a session during logout.
    destroy(sessionId, callback) {
        pool.query(
            "DELETE FROM sessions WHERE sid = $1",
            [sessionId]
        )
        .then(() => callback?.(null))
        .catch(error => callback?.(error));
    }

    // Stop the cleanup timer.
    close() {
        clearInterval(this.cleanupTimer);
    }
}

module.exports = PostgresSessionStore;
