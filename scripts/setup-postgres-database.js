require("dotenv").config({
    path: require("node:path").join(__dirname, "..", ".env"),
    quiet: true
});

const pool = require("../postgres");

async function setup() {
    try {
        await pool.setupPostgresDatabase();
        console.log("PostgreSQL schema is ready.");
    } catch (error) {
        console.error("PostgreSQL setup failed:", error.message);
        process.exitCode = 1;
    } finally {
        await pool.end();
    }
}

setup();
