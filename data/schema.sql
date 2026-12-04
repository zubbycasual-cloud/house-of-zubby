-- House of Zubby account and session storage.
-- The site applies this schema automatically during database setup.

CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL CHECK (length(name) BETWEEN 2 AND 100),
    email TEXT NOT NULL COLLATE NOCASE UNIQUE,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('customer', 'admin')),
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
    sid TEXT PRIMARY KEY,
    sess_json TEXT NOT NULL,
    expires_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS sessions_expires_at_idx
    ON sessions (expires_at);

-- Allow only one initial administrator. This also closes the race between two
-- simultaneous first-admin setup commands.
CREATE UNIQUE INDEX IF NOT EXISTS one_admin_account_idx
    ON users (role)
    WHERE role = 'admin';

-- Paid checkout orders are kept separately from the legacy pending-order JSON API.
CREATE TABLE IF NOT EXISTS checkout_orders (
    id TEXT PRIMARY KEY,
    user_id TEXT,
    customer_name TEXT NOT NULL,
    customer_email TEXT NOT NULL,
    customer_phone TEXT NOT NULL,
    delivery_address TEXT NOT NULL,
    amount_kobo INTEGER NOT NULL CHECK (amount_kobo > 0),
    currency TEXT NOT NULL DEFAULT 'NGN' CHECK (currency = 'NGN'),
    status TEXT NOT NULL CHECK (
        status IN ('initializing', 'pending', 'paid', 'failed', 'review', 'initialization_failed')
    ),
    payment_reference TEXT NOT NULL UNIQUE,
    provider_transaction_id TEXT,
    created_at TEXT NOT NULL,
    paid_at TEXT,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS checkout_orders_user_created_idx
    ON checkout_orders (user_id, created_at);

CREATE TABLE IF NOT EXISTS checkout_order_items (
    order_id TEXT NOT NULL,
    product_id TEXT NOT NULL,
    product_name TEXT NOT NULL,
    quantity INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 99),
    unit_price_naira INTEGER NOT NULL CHECK (unit_price_naira > 0),
    line_total_kobo INTEGER NOT NULL CHECK (line_total_kobo > 0),
    PRIMARY KEY (order_id, product_id),
    FOREIGN KEY (order_id) REFERENCES checkout_orders(id) ON DELETE CASCADE
);
