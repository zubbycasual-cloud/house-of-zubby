
const { Pool } = require("pg");
const fs = require("node:fs/promises");
const path = require("node:path");

// Read the connection string from environment variables.
if (!process.env.DATABASE_URL) {
    throw new Error("DATABASE_URL is missing from your environment variables.");
}

// Let pg honor the TLS options in DATABASE_URL. Do not disable certificate
// verification for hosted database connections.
const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: { rejectUnauthorized: true },
    max: 5,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 10000
});

async function setupPostgresDatabase() {
    const schemaPath = path.join(__dirname, "data", "postgres-schema.sql");
    const schema = await fs.readFile(schemaPath, "utf8");
    await pool.query(schema);
}

// Report unexpected database connection errors.
pool.on("error", (error) => {
    console.error("Unexpected PostgreSQL connection error:", error.message);
});

pool.setupPostgresDatabase = setupPostgresDatabase;

module.exports = pool;
