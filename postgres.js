
require("dotenv").config();

const { Pool } = require("pg");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const path = require("node:path");

// Check that the database connection string exists.
if (!process.env.DATABASE_URL) {
    throw new Error("DATABASE_URL is missing from environment variables.");
}

// Safely inspect the database hostname.
const databaseUrl = new URL(process.env.DATABASE_URL);

console.log("Database hostname:", databaseUrl.hostname);
console.log("Database port:", databaseUrl.port);
console.log("Database name:", databaseUrl.pathname);

// Load the Supabase CA certificate.
const caCertificate = fs.readFileSync(
    path.join(__dirname, "data", "supabase-ca.crt"),
    "utf8"
);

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
    console.error("Unexpected PostgreSQL connection error:", error.message);
});

pool.setupPostgresDatabase = setupPostgresDatabase;

module.exports = pool;
