
// House of Zubby - SQLite to Supabase migration
const path = require("node:path");
require("dotenv").config({
    path: path.join(__dirname, "..", ".env"),
    quiet: true
});

const Database = require("better-sqlite3");
const pool = require("../postgres");

// Use the protected SQLite backup, not the live database.
const sqlitePath = path.join(
    __dirname,
    "..",
    "data",
    "house-of-zubby-migration-backup.sqlite"
);

async function migrate() {
    let sqlite;
    let client;

    try {
        await pool.setupPostgresDatabase();
        sqlite = new Database(sqlitePath, { readonly: true });
        client = await pool.connect();

        // Read existing records from SQLite.
        const users = sqlite.prepare("SELECT * FROM users").all();
        const orders = sqlite.prepare("SELECT * FROM checkout_orders").all();
        const items = sqlite.prepare("SELECT * FROM checkout_order_items").all();

        await client.query("BEGIN");

        // Migrate user accounts.
        for (const user of users) {
            await client.query(
                `INSERT INTO users
                (id, name, email, password_hash, role, created_at)
                VALUES ($1, $2, $3, $4, $5, $6)
                ON CONFLICT (id) DO UPDATE SET
                    name = EXCLUDED.name,
                    email = EXCLUDED.email,
                    password_hash = EXCLUDED.password_hash,
                    role = EXCLUDED.role,
                    created_at = EXCLUDED.created_at`,
                [
                    user.id,
                    user.name,
                    user.email,
                    user.password_hash,
                    user.role,
                    user.created_at
                ]
            );
        }

        // Migrate checkout orders.
        for (const order of orders) {
            await client.query(
                `INSERT INTO checkout_orders (
                    id, user_id, customer_name, customer_email,
                    customer_phone, delivery_address, amount_kobo,
                    currency, status, payment_reference,
                    provider_transaction_id, created_at, paid_at
                )
                VALUES (
                    $1, $2, $3, $4, $5, $6, $7,
                    $8, $9, $10, $11, $12, $13
                )
                ON CONFLICT (id) DO UPDATE SET
                    user_id = EXCLUDED.user_id,
                    customer_name = EXCLUDED.customer_name,
                    customer_email = EXCLUDED.customer_email,
                    customer_phone = EXCLUDED.customer_phone,
                    delivery_address = EXCLUDED.delivery_address,
                    amount_kobo = EXCLUDED.amount_kobo,
                    currency = EXCLUDED.currency,
                    status = EXCLUDED.status,
                    payment_reference = EXCLUDED.payment_reference,
                    provider_transaction_id = EXCLUDED.provider_transaction_id,
                    created_at = EXCLUDED.created_at,
                    paid_at = EXCLUDED.paid_at`,
                [
                    order.id,
                    order.user_id,
                    order.customer_name,
                    order.customer_email,
                    order.customer_phone,
                    order.delivery_address,
                    order.amount_kobo,
                    order.currency,
                    order.status,
                    order.payment_reference,
                    order.provider_transaction_id,
                    order.created_at,
                    order.paid_at
                ]
            );
        }

        // Migrate checkout order items.
        for (const item of items) {
            await client.query(
                `INSERT INTO checkout_order_items (
                    order_id, product_id, product_name,
                    quantity, unit_price_naira, line_total_kobo
                )
                VALUES ($1, $2, $3, $4, $5, $6)
                ON CONFLICT (order_id, product_id) DO UPDATE SET
                    product_name = EXCLUDED.product_name,
                    quantity = EXCLUDED.quantity,
                    unit_price_naira = EXCLUDED.unit_price_naira,
                    line_total_kobo = EXCLUDED.line_total_kobo`,
                [
                    item.order_id,
                    item.product_id,
                    item.product_name,
                    item.quantity,
                    item.unit_price_naira,
                    item.line_total_kobo
                ]
            );
        }

        // Commit only if every record was migrated successfully.
        await client.query("COMMIT");

        console.log("Migration completed successfully!");
        console.log("Users migrated:", users.length);
        console.log("Checkout orders migrated:", orders.length);
        console.log("Order items migrated:", items.length);
        console.log("Sessions were not migrated; users may need to log in again.");

    } catch (error) {
        if (client) await client.query("ROLLBACK").catch(() => {});
        console.error("Migration failed:", error.message);
        process.exitCode = 1;
    } finally {
        if (sqlite) sqlite.close();
        if (client) client.release();
        await pool.end();
    }
}

migrate().catch(error => {
    console.error("Migration error:", error.message);
    process.exitCode = 1;
});
