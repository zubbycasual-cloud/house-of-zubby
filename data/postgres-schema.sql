-- House of Zubby PostgreSQL schema.

CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL CHECK (length(name) BETWEEN 2 AND 100),
    email TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('customer', 'admin')),
    created_at TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS users_email_lower_unique_idx
    ON users (LOWER(email));

CREATE UNIQUE INDEX IF NOT EXISTS one_admin_account_idx
    ON users (role)
    WHERE role = 'admin';

CREATE TABLE IF NOT EXISTS sessions (
    sid TEXT PRIMARY KEY,
    sess_json TEXT NOT NULL,
    expires_at BIGINT NOT NULL
);

CREATE INDEX IF NOT EXISTS sessions_expires_at_idx
    ON sessions (expires_at);

CREATE TABLE IF NOT EXISTS checkout_orders (
    id TEXT PRIMARY KEY,
    user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    customer_name TEXT NOT NULL,
    customer_email TEXT NOT NULL,
    customer_phone TEXT NOT NULL,
    delivery_address TEXT NOT NULL,
    amount_kobo BIGINT NOT NULL CHECK (amount_kobo > 0),
    currency TEXT NOT NULL DEFAULT 'NGN' CHECK (currency = 'NGN'),
    status TEXT NOT NULL CHECK (
        status IN ('initializing', 'pending', 'paid', 'failed', 'review', 'initialization_failed')
    ),
    payment_reference TEXT NOT NULL UNIQUE,
    provider_transaction_id TEXT,
    created_at TEXT NOT NULL,
    paid_at TEXT
);

CREATE INDEX IF NOT EXISTS checkout_orders_user_created_idx
    ON checkout_orders (user_id, created_at);

CREATE TABLE IF NOT EXISTS checkout_order_items (
    order_id TEXT NOT NULL REFERENCES checkout_orders(id) ON DELETE CASCADE,
    product_id TEXT NOT NULL,
    product_name TEXT NOT NULL,
    quantity INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 99),
    unit_price_naira BIGINT NOT NULL CHECK (unit_price_naira > 0),
    line_total_kobo BIGINT NOT NULL CHECK (line_total_kobo > 0),
    PRIMARY KEY (order_id, product_id)
);
