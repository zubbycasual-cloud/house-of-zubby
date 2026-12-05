# House of Zubby

The storefront is served by Node.js and Express. Customer accounts, signed-in
sessions, and Paystack checkout orders are stored in PostgreSQL. Product data
stays in data/products.json. Newsletter signups and the legacy pending-order
route continue saving JSON files. The browser shopping bag remains in local
storage.

## First-time setup (Windows / PowerShell)

Use Node.js 20 or newer.

1. Open PowerShell in this project folder:

       cd "C:\Users\Akataobi\OneDrive\Desktop\house of zubby"

2. Install the project packages:

       npm.cmd install

3. Create the private environment file:

       Copy-Item .env.example .env

   Set `DATABASE_URL` to your private PostgreSQL connection string. Then
   generate a random session secret:

       node -e "process.stdout.write(require('node:crypto').randomBytes(48).toString('hex'))"

   Open .env and replace the SESSION_SECRET placeholder with the generated
   value. Keep .env private; it is excluded from Git.

4. Apply the PostgreSQL schema:

       npm.cmd run db:setup

   The server also applies the PostgreSQL schema automatically when it starts.
   Use `npm.cmd run db:setup:sqlite` only when preparing a legacy SQLite
   database for migration.

## Create the first admin account

Choose the admin name, email, and a unique password yourself. Add these
temporary lines to .env:

    ADMIN_NAME="Your name"
    ADMIN_EMAIL="your-admin-email@example.com"
    ADMIN_PASSWORD="your-own-unique-password"

Use a password with at least 10 characters and no more than 72 UTF-8 bytes.
Then run:

       npm.cmd run create-admin

The command hashes the password with bcrypt before saving it in PostgreSQL and
does not print the password. It creates an admin account only when the database has no admin
already. Remove the three ADMIN_... lines from .env after the command
succeeds. Public registration always creates a customer account and cannot set
or change a role.

## Start the storefront

       npm.cmd start

Open http://localhost:3000. Use the account icon to switch between **Create
Account** and **Sign In**. New customers are signed in after registration.
Stop the server with Ctrl+C.

For development auto-restart:

       npm.cmd run dev

## Authentication API

All account routes use JSON requests and return JSON responses.

- POST /api/auth/register — create a customer account and sign in.
- POST /api/auth/login — sign in with email and password.
- POST /api/auth/logout — end the current session.
- GET /api/auth/me — return the signed-in user, or {"user": null}.
- GET /api/admin/health — example admin-only route used to verify role checks.

Passwords are bcrypt-hashed. Emails are normalized and unique. The API checks
name, email, and password lengths on the server, limits repeated sign-in and
registration attempts, uses parameterized PostgreSQL queries, and never returns
password hashes. Sessions are saved in PostgreSQL, expire after seven days,
and use an HttpOnly cookie. Production uses Secure and SameSite=None cookies
for the configured cross-origin storefront.

For Render, set `NODE_ENV=production`, `TRUST_PROXY=1`, a strong
`SESSION_SECRET`, `DATABASE_URL`, and `APP_BASE_URL` to the public Render URL.
Set `FRONTEND_ORIGINS` to the exact frontend origin or comma-separated list of
origins. Render provides `PORT`; the server binds to `0.0.0.0` automatically.

## Existing storefront routes

- GET /api/products — product catalog.
- GET /api/products?featured=true — featured product catalog.
- GET /api/products?category=streetwear — filter by category.
- GET /api/products?search=ankara — search names and category labels.
- GET /api/health — server health.
- POST /api/newsletter — save an email to data/newsletter.json; duplicates
  are ignored.
- POST /api/orders — create a pending order in data/orders.json. The server
  calculates prices from its product catalog. This does not collect payment.

The quick-add buttons and shopping-bag panel continue using the browser's
house-of-zubby-cart local-storage entry. Checkout sends only product IDs and
quantities; the server looks up current prices in data/products.json and saves
the order and line items in PostgreSQL.

### Moving existing SQLite accounts and orders

The migration script reads the protected backup at
`data/house-of-zubby-migration-backup.sqlite` and copies user accounts and
Paystack checkout orders into the PostgreSQL database in `DATABASE_URL`:

       npm.cmd run db:migrate:sqlite-to-postgres

It can be rerun for the same backup. Sessions are not migrated, so customers
will need to sign in again. The newsletter and legacy pending-order JSON files
remain unchanged.

## Paystack checkout

1. Sign in to your Paystack dashboard and copy a **test secret key** from its
   [API keys page](https://paystack.com/docs/developer-tools/api-keys/). Test
   secret keys start with `sk_test_`. Add yours to the private `.env` file:

       PAYSTACK_SECRET_KEY=your_test_secret_key

   Do not add the key to browser JavaScript, Git, screenshots, or chat. The
   server uses the key to initialize checkout and verify the result.

2. Make sure `.env` contains the local callback address:

       APP_BASE_URL=http://localhost:3000

   The payment flow sends the shopper to Paystack's hosted checkout. Paystack
   returns them to the storefront, and the server checks the transaction,
   amount, and currency before recording it as paid. Amounts are sent in kobo.

3. Restart the server after editing `.env`:

       npm.cmd start

   Use Paystack's [official test payment details](https://paystack.com/docs/payments/test-payments/).
   Test mode does not take real money. Do not use a live key for local testing.

The checkout form explains that Paystack charges the product subtotal only.
Delivery fees are not included yet and must be confirmed separately before
dispatch.

### Webhook setup for a public site

The callback verifies the transaction when the shopper returns. For dependable
updates if they close the page, configure Paystack to send events to
`https://your-public-site.example/api/webhooks/paystack`. The webhook must be
reachable over HTTPS. Copy its signing secret from Paystack's Developers > API
configuration into the private `.env` file as:

    PAYSTACK_WEBHOOK_SECRET=your_webhook_signing_secret

Restart the server after adding it. The webhook follows Paystack's [signature
verification instructions](https://paystack.com/docs/payments/webhooks/), checks
the signature against the original request bytes, rejects old/replayed signed
events, and checks the signed amount and currency before changing order status.
It accepts both the current timestamped signature and the legacy signature
while Paystack still sends it. A
local `localhost` address is not reachable by Paystack for webhooks; use a
public HTTPS deployment or a secure HTTPS tunnel for development.

### Payment endpoints

- POST /api/payments/paystack/initialize — validate customer and delivery
  details, calculate the product total from the server catalog, save an order,
  and request a hosted checkout URL.
- GET /api/payments/paystack/callback — verify the returned transaction and
  send the shopper back to the store.
- GET /api/payments/paystack/status?reference=... — return the saved payment
  status for a high-entropy payment reference.
- POST /api/webhooks/paystack — accept signed Paystack webhook events.

Orders move to paid only if Paystack reports success and the amount and NGN
currency match the saved order. A mismatch is held for review. The existing
POST /api/orders endpoint remains available for its older pending-order JSON
behavior; checkout uses the Paystack/PostgreSQL flow above.
