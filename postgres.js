
const { Pool } = require("pg");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const path = require("node:path");

// Load the Supabase CA certificate.
const caCertificate = fs.readFileSync(
    path.join(__dirname, "data", "supabase-ca.crt"),
    "utf8"
);

// Check that the database connection string exists.
if (!process.env.DATABASE_URL) {
    throw new Error(
        "DATABASE_URL is missing from your environment variables."
    );
}

// Create a secure PostgreSQL connection pool.
const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: {
        ca: caCertificate,
        rejectUnauthorized: true
    },
    max: 5,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 10000
});

// Initialize the PostgreSQL database schema.
async function setupPostgresDatabase() {
    const schemaPath = path.join(
        __dirname,
        "data",
        "postgres-schema.sql"
    );

    const schema = await fsp.readFile(schemaPath, "utf8");

    await pool.query(schema);
}

// Report unexpected database connection errors.
pool.on("error", (error) => {
    console.error(
        "Unexpected PostgreSQL connection error:",
        error.message
    );
});

// Make the setup function available to server.js.
pool.setupPostgresDatabase = setupPostgresDatabase;

module.exports = pool;
