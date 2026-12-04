require("dotenv").config({ path: require("node:path").join(__dirname, "..", ".env"), quiet: true });

const { randomUUID } = require("node:crypto");
const bcrypt = require("bcryptjs");
const { openDatabase } = require("../database");

function fail(message) {
    console.error(message);
    process.exitCode = 1;
}

async function createInitialAdmin() {
    const name = typeof process.env.ADMIN_NAME === "string"
        ? process.env.ADMIN_NAME.trim()
        : "";
    const email = typeof process.env.ADMIN_EMAIL === "string"
        ? process.env.ADMIN_EMAIL.trim().toLowerCase()
        : "";
    const password = process.env.ADMIN_PASSWORD || "";

    if (name.length < 2 || name.length > 100 || /[\u0000-\u001f\u007f]/.test(name)) {
        fail("Set ADMIN_NAME to the administrator's name (2 to 100 characters).");
        return;
    }

    if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        fail("Set ADMIN_EMAIL to a valid email address.");
        return;
    }

    const passwordBytes = Buffer.byteLength(password, "utf8");
    if (Array.from(password).length < 10 || passwordBytes > 72) {
        fail("Set ADMIN_PASSWORD to at least 10 characters and no more than 72 UTF-8 bytes.");
        return;
    }

    const database = openDatabase();
    try {
        const existingAdmin = database
            .prepare("SELECT id FROM users WHERE role = ? LIMIT 1")
            .get("admin");

        if (existingAdmin) {
            fail("An admin account already exists. No changes were made.");
            return;
        }

        const passwordHash = await bcrypt.hash(password, 12);
        try {
            database.prepare(
                "INSERT INTO users (id, name, email, password_hash, role, created_at) " +
                "VALUES (?, ?, ?, ?, ?, ?)"
            ).run(
                randomUUID(),
                name,
                email,
                passwordHash,
                "admin",
                new Date().toISOString()
            );
        } catch (error) {
            if (error.code === "SQLITE_CONSTRAINT_UNIQUE") {
                const adminNowExists = database
                    .prepare("SELECT id FROM users WHERE role = ? LIMIT 1")
                    .get("admin");
                fail(adminNowExists
                    ? "An admin account already exists. No changes were made."
                    : "That email is already in use. Choose a different ADMIN_EMAIL.");
                return;
            }
            throw error;
        }

        console.log("Initial admin account created.");
        console.log("The password was not displayed.");
    } finally {
        database.close();
    }
}

createInitialAdmin().catch((error) => {
    console.error("Admin setup failed:", error.message);
    process.exitCode = 1;
});
