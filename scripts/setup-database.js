require("dotenv").config({ path: require("node:path").join(__dirname, "..", ".env"), quiet: true });

const { openDatabase, getDatabasePath } = require("../database");

let database;
try {
    database = openDatabase();
    console.log("House of Zubby database is ready at " + getDatabasePath());
} catch (error) {
    console.error("Database setup failed:", error.message);
    process.exitCode = 1;
} finally {
    if (database) database.close();
}
