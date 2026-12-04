/*
 * House of Zubby Express server.
 * Customer accounts and login sessions use SQLite. The existing product
 * catalog, newsletter signup, order record, and browser cart remain supported.
 */
require("dotenv").config({
    path: require("node:path").join(__dirname, ".env"),
    quiet: true
});

const fs = require("node:fs");
const fsp = require("node:fs/promises");
const path = require("node:path");
const { randomBytes, randomUUID, createHmac, timingSafeEqual } = require("node:crypto");
const express = require("express");
const session = require("express-session");
const bcrypt = require("bcryptjs");
const helmet = require("helmet");
const { rateLimit } = require("express-rate-limit");
const { openDatabase, SQLiteSessionStore } = require("./database");

const PROJECT_DIR = __dirname;
const DATA_DIR = path.join(PROJECT_DIR, "data");
const PRODUCT_FILE = path.join(DATA_DIR, "products.json");
const NEWSLETTER_FILE = path.join(DATA_DIR, "newsletter.json");
const ORDERS_FILE = path.join(DATA_DIR, "orders.json");
const SESSION_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const PASSWORD_MIN_BYTES = 10;
const PASSWORD_MAX_BYTES = 72;
const BCRYPT_ROUNDS = 12;

const SESSION_SECRET = process.env.SESSION_SECRET;
if (typeof SESSION_SECRET !== "string" || Buffer.byteLength(SESSION_SECRET, "utf8") < 32) {
    throw new Error("Set SESSION_SECRET in .env to a random value of at least 32 characters.");
}

const database = openDatabase();
const sessionStore = new SQLiteSessionStore(database);
const app = express();
const isProduction = process.env.NODE_ENV === "production";
const pendingJsonWrites = new Map();

const DUMMY_PASSWORD_HASH = bcrypt.hashSync(
    randomBytes(32).toString("hex"),
    BCRYPT_ROUNDS
);

app.disable("x-powered-by");
if (process.env.TRUST_PROXY === "1") {
    app.set("trust proxy", 1);
}

app.use(helmet({
    contentSecurityPolicy: false,
    crossOriginEmbedderPolicy: false
}));
app.use(express.json({ limit: "100kb", strict: true, verify: (request, response, buffer) => {
    request.rawBody = Buffer.from(buffer);
} }));
app.use(session({
    name: "hoz.sid",
    secret: SESSION_SECRET,
    store: sessionStore,
    resave: false,
    saveUninitialized: false,
    rolling: true,
    cookie: {
        httpOnly: true,
        secure: isProduction,
        sameSite: "lax",
        path: "/",
        maxAge: SESSION_MAX_AGE_MS
    }
}));

// Load the role from SQLite on every API call. The browser cannot choose a role.
app.use("/api", (request, response, next) => {
    if (!request.session || !request.session.userId) {
        request.user = null;
        next();
        return;
    }

    try {
        const user = database.prepare(
            "SELECT id, name, email, role, created_at FROM users WHERE id = ?"
        ).get(request.session.userId);

        if (!user) {
            request.user = null;
            request.session.destroy(() => {});
            next();
            return;
        }

        request.user = toPublicUser(user);
        next();
    } catch (error) {
        next(error);
    }
});

class HttpError extends Error {
    constructor(statusCode, message) {
        super(message);
        this.statusCode = statusCode;
    }
}

function isPlainObject(value) {
    return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isValidEmail(email) {
    return typeof email === "string" &&
        email.length <= 254 &&
        /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function cleanText(value, maximumLength) {
    if (typeof value !== "string") return "";
    return value.trim().slice(0, maximumLength);
}

function validateName(value) {
    if (typeof value !== "string") return null;
    const name = value.trim();
    if (
        name.length < 2 ||
        name.length > 100 ||
        /[\u0000-\u001f\u007f]/.test(name)
    ) {
        return null;
    }
    return name;
}

function validatePassword(value) {
    if (typeof value !== "string") return false;
    const characterCount = Array.from(value).length;
    const byteCount = Buffer.byteLength(value, "utf8");
    return characterCount >= PASSWORD_MIN_BYTES &&
        byteCount <= PASSWORD_MAX_BYTES &&
        !value.includes("\u0000");
}

function normalizeEmail(value) {
    if (typeof value !== "string") return "";
    return value.trim().toLowerCase();
}

function toPublicUser(row) {
    return {
        id: row.id,
        name: row.name,
        email: row.email,
        role: row.role,
        createdAt: row.created_at
    };
}

function sendApiError(response, statusCode, message) {
    response.set("Cache-Control", "no-store");
    response.status(statusCode).json({ error: message });
}

function regenerateSession(request) {
    return new Promise((resolve, reject) => {
        request.session.regenerate((error) => {
            if (error) reject(error);
            else resolve();
        });
    });
}

function saveSession(request) {
    return new Promise((resolve, reject) => {
        request.session.save((error) => {
            if (error) reject(error);
            else resolve();
        });
    });
}

async function establishLogin(request, userId) {
    await regenerateSession(request);
    request.session.userId = userId;
    await saveSession(request);
}

const authLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 10,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    handler(request, response) {
        sendApiError(response, 429, "Too many account attempts. Please wait and try again.");
    }
});

const authRouter = express.Router();
authRouter.use((request, response, next) => {
    response.set("Cache-Control", "no-store");
    next();
});

authRouter.post("/register", authLimiter, async (request, response) => {
    if (!isPlainObject(request.body)) {
        sendApiError(response, 400, "Please submit your account details as JSON.");
        return;
    }

    const name = validateName(request.body.name);
    const email = normalizeEmail(request.body.email);
    const password = request.body.password;

    if (!name) {
        sendApiError(response, 400, "Enter a name between 2 and 100 characters.");
        return;
    }
    if (!isValidEmail(email)) {
        sendApiError(response, 400, "Enter a valid email address.");
        return;
    }
    if (!validatePassword(password)) {
        sendApiError(
            response,
            400,
            "Choose a password with at least 10 characters and no more than 72 UTF-8 bytes."
        );
        return;
    }

    const existing = database.prepare(
        "SELECT id FROM users WHERE email = ?"
    ).get(email);
    if (existing) {
        sendApiError(response, 409, "An account with that email already exists.");
        return;
    }

    const userId = randomUUID();
    const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);
    const createdAt = new Date().toISOString();

    try {
        database.prepare(
            "INSERT INTO users (id, name, email, password_hash, role, created_at) " +
            "VALUES (?, ?, ?, ?, ?, ?)"
        ).run(userId, name, email, passwordHash, "customer", createdAt);
    } catch (error) {
        if (error.code === "SQLITE_CONSTRAINT_UNIQUE") {
            sendApiError(response, 409, "An account with that email already exists.");
            return;
        }
        throw error;
    }

    await establishLogin(request, userId);
    response.status(201).json({
        user: {
            id: userId,
            name,
            email,
            role: "customer",
            createdAt
        }
    });
});

authRouter.post("/login", authLimiter, async (request, response) => {
    const body = request.body;
    const email = isPlainObject(body) ? normalizeEmail(body.email) : "";
    const password = isPlainObject(body) && typeof body.password === "string"
        ? body.password
        : "";

    if (!isValidEmail(email)) {
        sendApiError(response, 401, "Email or password is incorrect.");
        return;
    }

    const user = database.prepare(
        "SELECT id, name, email, password_hash, role, created_at FROM users WHERE email = ?"
    ).get(email);

    const passwordCanBeChecked =
        Buffer.byteLength(password, "utf8") <= PASSWORD_MAX_BYTES &&
        !password.includes("\u0000");
    const passwordMatches = await bcrypt.compare(
        passwordCanBeChecked ? password : "",
        user ? user.password_hash : DUMMY_PASSWORD_HASH
    );

    if (!user || !passwordCanBeChecked || !passwordMatches) {
        sendApiError(response, 401, "Email or password is incorrect.");
        return;
    }

    await establishLogin(request, user.id);
    response.json({ user: toPublicUser(user) });
});

authRouter.post("/logout", (request, response, next) => {
    const cookieOptions = {
        httpOnly: true,
        secure: isProduction,
        sameSite: "lax",
        path: "/"
    };

    if (!request.sessionID) {
        response.clearCookie("hoz.sid", cookieOptions);
        response.json({ ok: true });
        return;
    }

    request.session.destroy((error) => {
        if (error) {
            next(error);
            return;
        }
        response.clearCookie("hoz.sid", cookieOptions);
        response.json({ ok: true });
    });
});

authRouter.get("/me", (request, response) => {
    response.json({ user: request.user || null });
});

app.use("/api/auth", authRouter);

function requireAdmin(request, response, next) {
    if (!request.user) {
        sendApiError(response, 401, "Sign in to continue.");
        return;
    }
    if (request.user.role !== "admin") {
        sendApiError(response, 403, "Administrator access is required.");
        return;
    }
    next();
}

const adminRouter = express.Router();
adminRouter.use(requireAdmin);
adminRouter.get("/health", (request, response) => {
    response.set("Cache-Control", "no-store");
    response.json({
        ok: true,
        message: "Administrator access granted.",
        user: request.user
    });
});
app.use("/api/admin", adminRouter);

async function readJsonFile(filePath, fallback) {
    try {
        const fileText = await fsp.readFile(filePath, "utf8");
        return JSON.parse(fileText.replace(/^\uFEFF/, ""));
    } catch (error) {
        if (error.code === "ENOENT") return fallback;
        throw error;
    }
}

async function writeJsonFileAtomically(filePath, value) {
    await fsp.mkdir(path.dirname(filePath), { recursive: true });
    const temporaryPath = filePath + "." + randomUUID() + ".tmp";
    const contents = JSON.stringify(value, null, 2) + "\n";
    await fsp.writeFile(temporaryPath, contents, "utf8");
    await fsp.rename(temporaryPath, filePath);
}

function updateJsonCollection(filePath, update) {
    const previousWrite = pendingJsonWrites.get(filePath) || Promise.resolve();
    const thisWrite = previousWrite.then(async () => {
        const collection = await readJsonFile(filePath, []);
        const result = await update(collection);
        await writeJsonFileAtomically(filePath, result.collection);
        return result.value;
    });

    pendingJsonWrites.set(filePath, thisWrite.catch(() => {}));
    return thisWrite;
}

async function getProducts(query) {
    const products = await readJsonFile(PRODUCT_FILE, []);
    if (!Array.isArray(products)) {
        throw new Error("The product catalog must be a JSON array.");
    }

    const search = cleanText(query.search, 100).toLowerCase();
    const category = cleanText(query.category, 80).toLowerCase();
    const featuredOnly = query.featured === "true";

    return products.filter((product) => {
        if (product.active === false) return false;
        if (featuredOnly && product.featured !== true) return false;
        if (
            category &&
            String(product.category || "").toLowerCase() !== category
        ) {
            return false;
        }

        if (search) {
            const searchableText =
                String(product.name || "") + " " + String(product.categoryLabel || "");
            return searchableText.toLowerCase().includes(search);
        }
        return true;
    });
}

function buildOrder(body, products) {
    if (!isPlainObject(body)) {
        throw new HttpError(400, "The order details are not valid.");
    }

    const customer = body.customer;
    if (!isPlainObject(customer)) {
        throw new HttpError(
            400,
            "Customer name, email, phone, and delivery address are required."
        );
    }

    const name = cleanText(customer.name, 120);
    const email = normalizeEmail(customer.email);
    const phone = cleanText(customer.phone, 30);
    const address = cleanText(customer.address, 300);
    const notes = cleanText(body.notes, 500);

    if (name.length < 2 || !isValidEmail(email) || phone.length < 7 || address.length < 5) {
        throw new HttpError(
            400,
            "Please provide a name, valid email, phone number, and delivery address."
        );
    }

    if (!Array.isArray(body.items) || body.items.length === 0 || body.items.length > 20) {
        throw new HttpError(400, "An order must contain between 1 and 20 product lines.");
    }

    const requestedItems = new Map();
    for (const item of body.items) {
        const productId = cleanText(item && item.productId, 80);
        const quantity = Number(item && item.quantity);
        if (!productId || !Number.isInteger(quantity) || quantity < 1 || quantity > 20) {
            throw new HttpError(
                400,
                "Each product needs a valid ID and a quantity from 1 to 20."
            );
        }

        const combinedQuantity = (requestedItems.get(productId) || 0) + quantity;
        if (combinedQuantity > 20) {
            throw new HttpError(400, "A product quantity cannot be greater than 20.");
        }
        requestedItems.set(productId, combinedQuantity);
    }

    const orderItems = [];
    for (const [productId, quantity] of requestedItems) {
        const product = products.find(
            (entry) => entry.id === productId && entry.active !== false
        );
        if (!product) {
            throw new HttpError(400, "One of the selected products is no longer available.");
        }

        orderItems.push({
            productId: product.id,
            name: product.name,
            quantity,
            unitPrice: product.unitPrice,
            lineTotal: product.unitPrice * quantity
        });
    }

    return {
        id: randomUUID(),
        status: "pending",
        createdAt: new Date().toISOString(),
        currency: "NGN",
        customer: { name, email, phone, address },
        items: orderItems,
        subtotal: orderItems.reduce((sum, item) => sum + item.lineTotal, 0),
        notes
    };
}

function validateCheckoutOrder(body, user, products) {
    if (!isPlainObject(body) || !isPlainObject(body.customer)) {
        throw new HttpError(400, "Enter your contact and delivery details.");
    }

    const name = cleanText(body.customer.name, 101);
    const email = normalizeEmail(body.customer.email);
    const phone = cleanText(body.customer.phone, 31);
    const address = cleanText(body.customer.address, 301);

    if (
        name.length < 2 || name.length > 100 || /[\u0000-\u001f\u007f]/.test(name) ||
        !isValidEmail(email) ||
        phone.length < 7 || phone.length > 30 || /[\u0000-\u001f\u007f]/.test(phone) ||
        address.length < 5 || address.length > 300 || /[\u0000-\u001f\u007f]/.test(address)
    ) {
        throw new HttpError(400, "Enter a name, valid email, phone number, and delivery address.");
    }

    if (!Array.isArray(body.items) || body.items.length < 1 || body.items.length > 20) {
        throw new HttpError(400, "Your bag must contain between 1 and 20 product lines.");
    }

    const requested = new Map();
    for (const item of body.items) {
        if (!isPlainObject(item)) {
            throw new HttpError(400, "A product in your bag is not valid.");
        }
        const productId = cleanText(item.productId, 80);
        const quantity = Number(item.quantity);
        if (!productId || !Number.isInteger(quantity) || quantity < 1 || quantity > 99) {
            throw new HttpError(400, "Each item needs a product and a quantity from 1 to 99.");
        }
        const combined = (requested.get(productId) || 0) + quantity;
        if (combined > 99) {
            throw new HttpError(400, "A product quantity cannot be greater than 99.");
        }
        requested.set(productId, combined);
    }

    const items = [];
    for (const [productId, quantity] of requested) {
        const product = products.find(
            (entry) => entry.id === productId && entry.active !== false
        );
        if (!product || !Number.isSafeInteger(Number(product.unitPrice)) || Number(product.unitPrice) < 1) {
            throw new HttpError(400, "One of the selected products is no longer available.");
        }

        const unitPriceNaira = Number(product.unitPrice);
        const lineTotalKobo = unitPriceNaira * quantity * 100;
        if (!Number.isSafeInteger(lineTotalKobo)) {
            throw new HttpError(400, "The order total is too large.");
        }

        items.push({
            productId: product.id,
            productName: product.name,
            quantity,
            unitPriceNaira,
            lineTotalKobo
        });
    }

    const amountKobo = items.reduce((sum, item) => sum + item.lineTotalKobo, 0);
    if (!Number.isSafeInteger(amountKobo) || amountKobo < 1) {
        throw new HttpError(400, "The order total is not valid.");
    }

    return {
        id: randomUUID(),
        userId: user ? user.id : null,
        customerName: name,
        customerEmail: email,
        customerPhone: phone,
        deliveryAddress: address,
        amountKobo,
        currency: "NGN",
        items
    };
}

function requirePaystackSecret() {
    const secretKey = process.env.PAYSTACK_SECRET_KEY;
    if (typeof secretKey !== "string" || secretKey.trim().length === 0) {
        throw new HttpError(
            503,
            "Payments are not configured yet. Add your Paystack test secret key to .env."
        );
    }
    const normalizedKey = secretKey.trim();
    if (isProduction && /^(?:sk|rk)_test_/.test(normalizedKey)) {
        throw new HttpError(503, "Use a Paystack live secret key when the site is in production mode.");
    }
    if (!isProduction && !/^(?:sk|rk)_test_/.test(normalizedKey)) {
        throw new HttpError(503, "Use a Paystack test secret key while the site is in development mode.");
    }
    return normalizedKey;
}

function getPaystackCallbackUrl() {
    const baseUrl = process.env.APP_BASE_URL || "http://localhost:" + (process.env.PORT || "3000");
    let parsedBase;
    try {
        parsedBase = new URL(baseUrl);
    } catch {
        throw new HttpError(503, "Set APP_BASE_URL to the address of this website.");
    }

    if (!['http:', 'https:'].includes(parsedBase.protocol)) {
        throw new HttpError(503, "APP_BASE_URL must use HTTP or HTTPS.");
    }

    if (isProduction && parsedBase.protocol !== "https:") {
        throw new HttpError(503, "APP_BASE_URL must use HTTPS in production.");
    }

    return new URL("/api/payments/paystack/callback", parsedBase).toString();
}

async function callPaystack(pathname, options = {}) {
    const secretKey = requirePaystackSecret();
    let providerResponse;
    try {
        providerResponse = await fetch("https://api.paystack.co" + pathname, {
            ...options,
            headers: {
                Authorization: "Bearer " + secretKey,
                ...(options.body ? { "Content-Type": "application/json" } : {}),
                ...(options.headers || {})
            },
            signal: AbortSignal.timeout(20000)
        });
    } catch {
        throw new HttpError(502, "Paystack could not be reached. Please try again.");
    }

    const result = await providerResponse.json().catch(() => null);
    if (!providerResponse.ok || !result || result.status !== true) {
        throw new HttpError(502, "Paystack could not complete the request. Please try again.");
    }
    return result.data;
}

function isPaystackReference(value) {
    return typeof value === "string" && /^hoz-[a-f0-9]{48}$/.test(value);
}

async function initializePaystackCheckout(user, body) {
    if (user && user.role !== "admin" && user.role !== "customer") {
        throw new HttpError(403, "This account cannot start checkout.");
    }

    requirePaystackSecret();
    const callbackUrl = getPaystackCallbackUrl();
    const products = await readJsonFile(PRODUCT_FILE, []);
    const order = validateCheckoutOrder(body, user, products);
    const reference = "hoz-" + randomBytes(24).toString("hex");
    const createdAt = new Date().toISOString();

    const insertOrder = database.prepare(
        "INSERT INTO checkout_orders " +
        "(id, user_id, customer_name, customer_email, customer_phone, delivery_address, " +
        "amount_kobo, currency, status, payment_reference, created_at) " +
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
    );
    const insertItem = database.prepare(
        "INSERT INTO checkout_order_items " +
        "(order_id, product_id, product_name, quantity, unit_price_naira, line_total_kobo) " +
        "VALUES (?, ?, ?, ?, ?, ?)"
    );

    database.transaction(() => {
        insertOrder.run(
            order.id,
            order.userId,
            order.customerName,
            order.customerEmail,
            order.customerPhone,
            order.deliveryAddress,
            order.amountKobo,
            order.currency,
            "initializing",
            reference,
            createdAt
        );
        for (const item of order.items) {
            insertItem.run(
                order.id,
                item.productId,
                item.productName,
                item.quantity,
                item.unitPriceNaira,
                item.lineTotalKobo
            );
        }
    })();

    try {
        const providerData = await callPaystack("/transaction/initialize", {
            method: "POST",
            body: JSON.stringify({
                email: order.customerEmail,
                amount: order.amountKobo,
                currency: order.currency,
                reference,
                callback_url: callbackUrl,
                metadata: JSON.stringify({ order_id: order.id })
            })
        });

        if (
            !providerData ||
            providerData.reference !== reference ||
            typeof providerData.authorization_url !== "string" ||
            !providerData.authorization_url.startsWith("https://checkout.paystack.com/")
        ) {
            throw new HttpError(502, "Paystack returned an invalid checkout link.");
        }

        database.prepare(
            "UPDATE checkout_orders SET status = ? WHERE id = ? AND status = ?"
        ).run("pending", order.id, "initializing");

        return {
            orderId: order.id,
            reference,
            authorizationUrl: providerData.authorization_url
        };
    } catch (error) {
        database.prepare(
            "UPDATE checkout_orders SET status = ? WHERE id = ? AND status = ?"
        ).run("initialization_failed", order.id, "initializing");
        throw error;
    }
}

function publicCheckoutStatus(order) {
    const items = database.prepare(
        "SELECT product_id AS productId, quantity FROM checkout_order_items WHERE order_id = ?"
    ).all(order.id);

    return {
        orderId: order.id,
        reference: order.payment_reference,
        status: order.status,
        currency: order.currency,
        amountKobo: order.amount_kobo,
        items
    };
}

async function verifyPaystackCheckout(reference) {
    if (!isPaystackReference(reference)) {
        throw new HttpError(400, "The payment reference is not valid.");
    }

    const order = database.prepare(
        "SELECT * FROM checkout_orders WHERE payment_reference = ?"
    ).get(reference);
    if (!order) throw new HttpError(404, "The order was not found.");

    if (order.status === "paid" || order.status === "review" ||
        order.status === "failed" || order.status === "initialization_failed") {
        return publicCheckoutStatus(order);
    }

    const providerData = await callPaystack(
        "/transaction/verify/" + encodeURIComponent(reference),
        { method: "GET" }
    );

    if (!providerData || providerData.reference !== reference) {
        database.prepare(
            "UPDATE checkout_orders SET status = ? WHERE id = ? AND status != ?"
        ).run("review", order.id, "paid");
        return publicCheckoutStatus(
            database.prepare("SELECT * FROM checkout_orders WHERE id = ?").get(order.id)
        );
    }

    if (providerData.status === "success") {
        const amountMatches = Number(providerData.amount) === order.amount_kobo;
        const currencyMatches = providerData.currency === order.currency;

        if (!amountMatches || !currencyMatches) {
            database.prepare(
                "UPDATE checkout_orders SET status = ?, provider_transaction_id = ? " +
                "WHERE id = ? AND status != ?"
            ).run("review", String(providerData.id || ""), order.id, "paid");
        } else {
            database.prepare(
                "UPDATE checkout_orders SET status = ?, provider_transaction_id = ?, paid_at = ? " +
                "WHERE id = ? AND status != ?"
            ).run("paid", String(providerData.id), new Date().toISOString(), order.id, "paid");
        }
    } else if (["failed", "abandoned", "reversed"].includes(providerData.status)) {
        database.prepare(
            "UPDATE checkout_orders SET status = ? WHERE id = ? AND status NOT IN (?, ?)"
        ).run("failed", order.id, "paid", "review");
    }

    const updatedOrder = database.prepare(
        "SELECT * FROM checkout_orders WHERE id = ?"
    ).get(order.id);
    return publicCheckoutStatus(updatedOrder);
}

function safeEqualBuffers(left, right) {
    return Buffer.isBuffer(left) &&
        Buffer.isBuffer(right) &&
        left.length === right.length &&
        timingSafeEqual(left, right);
}

function verifyPaystackWebhook(request) {
    const rawBody = request.rawBody;
    if (!Buffer.isBuffer(rawBody)) return false;

    const signingSecret = process.env.PAYSTACK_WEBHOOK_SECRET;
    const currentHeader = request.get("paystack-signature");

    if (signingSecret && currentHeader) {
        let timestamp = null;
        const signatures = [];
        for (const part of currentHeader.split(",")) {
            const separator = part.indexOf("=");
            if (separator < 0) continue;
            const key = part.slice(0, separator).trim();
            const value = part.slice(separator + 1).trim();

            if (key === "t") {
                if (timestamp !== null || !/^\d+$/.test(value)) return false;
                timestamp = Number(value);
            } else if (key === "v1") {
                const colon = value.indexOf(":");
                if (colon >= 0) signatures.push(value.slice(colon + 1));
            }
        }

        if (
            Number.isSafeInteger(timestamp) &&
            Math.abs(Math.floor(Date.now() / 1000) - timestamp) <= 300
        ) {
            const expected = createHmac("sha512", signingSecret)
                .update(String(timestamp) + ".")
                .update(rawBody)
                .digest();

            if (signatures.some((value) =>
                /^[0-9a-f]{128}$/i.test(value) &&
                safeEqualBuffers(expected, Buffer.from(value, "hex"))
            )) {
                return true;
            }
        }
    }

    const legacySignature = request.get("x-paystack-signature") || "";
    const legacySecret = process.env.PAYSTACK_SECRET_KEY;
    if (
        legacySecret &&
        /^[0-9a-f]{128}$/i.test(legacySignature)
    ) {
        const expected = createHmac("sha512", legacySecret).update(rawBody).digest();
        return safeEqualBuffers(expected, Buffer.from(legacySignature, "hex"));
    }

    return false;
}
app.get("/api/health", (request, response) => {
    response.json({ status: "ok" });
});

app.get("/api/products", async (request, response) => {
    const products = await getProducts(request.query);
    response.json({ products });
});

app.post("/api/newsletter", async (request, response) => {
    if (!isPlainObject(request.body)) {
        throw new HttpError(400, "Send this request as a JSON object.");
    }

    const email = normalizeEmail(request.body.email);
    if (!isValidEmail(email)) {
        throw new HttpError(400, "Please enter a valid email address.");
    }

    const result = await updateJsonCollection(NEWSLETTER_FILE, (subscribers) => {
        const alreadySubscribed = subscribers.some((entry) => entry.email === email);
        if (alreadySubscribed) {
            return { collection: subscribers, value: { alreadySubscribed: true } };
        }

        return {
            collection: subscribers.concat({
                email,
                subscribedAt: new Date().toISOString()
            }),
            value: { alreadySubscribed: false }
        };
    });

    response.status(result.alreadySubscribed ? 200 : 201).json({
        subscribed: true,
        alreadySubscribed: result.alreadySubscribed
    });
});

app.post("/api/orders", async (request, response) => {
    const products = await readJsonFile(PRODUCT_FILE, []);
    const order = buildOrder(request.body, products);
    await updateJsonCollection(ORDERS_FILE, (orders) => ({
        collection: orders.concat(order),
        value: null
    }));

    response.status(201).json({ order });
});

app.post("/api/payments/paystack/initialize", rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 10,
    standardHeaders: "draft-8",
    legacyHeaders: false
}), async (request, response) => {
    response.set("Cache-Control", "no-store");
    const result = await initializePaystackCheckout(request.user, request.body);
    response.status(201).json(result);
});

app.get("/api/payments/paystack/callback", async (request, response) => {
    const reference = cleanText(request.query.reference || request.query.trxref, 100);
    if (!isPaystackReference(reference)) {
        response.redirect(303, "/?payment_result=invalid");
        return;
    }

    try {
        await verifyPaystackCheckout(reference);
    } catch (error) {
        console.error("Paystack callback verification could not complete:", error.message);
    }

    response.redirect(303, "/?payment_reference=" + encodeURIComponent(reference));
});

const paymentStatusLimiter = rateLimit({
    windowMs: 60 * 1000,
    limit: 30,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    handler(request, response) {
        sendApiError(response, 429, "Too many payment status checks. Please wait and try again.");
    }
});

app.get("/api/payments/paystack/status", paymentStatusLimiter, async (request, response) => {
    response.set("Cache-Control", "no-store");
    const reference = cleanText(request.query.reference, 100);
    if (!isPaystackReference(reference)) {
        sendApiError(response, 400, "The payment reference is not valid.");
        return;
    }

    const existing = database.prepare(
        "SELECT * FROM checkout_orders WHERE payment_reference = ?"
    ).get(reference);
    if (!existing) {
        sendApiError(response, 404, "The order was not found.");
        return;
    }

    let status = publicCheckoutStatus(existing);
    if (existing.status === "pending") {
        status = await verifyPaystackCheckout(reference);
    }
    response.json(status);
});

app.post("/api/webhooks/paystack", async (request, response) => {
    if (!verifyPaystackWebhook(request)) {
        response.sendStatus(401);
        return;
    }

    const event = request.body;
    if (!isPlainObject(event) || event.event !== "charge.success") {
        response.sendStatus(200);
        return;
    }

    const reference = event.data && event.data.reference;
    if (!isPaystackReference(reference)) {
        response.sendStatus(200);
        return;
    }

    try {
        await verifyPaystackCheckout(reference);
        response.sendStatus(200);
    } catch (error) {
        console.error("Paystack webhook verification could not complete:", error.message);
        response.sendStatus(500);
    }
});
app.use("/api", (request, response) => {
    sendApiError(response, 404, "API route not found.");
});

app.use("/css", express.static(path.join(PROJECT_DIR, "css"), {
    dotfiles: "deny",
    index: false,
    fallthrough: false,
    maxAge: isProduction ? "1h" : 0
}));
app.use("/js", express.static(path.join(PROJECT_DIR, "js"), {
    dotfiles: "deny",
    index: false,
    fallthrough: false,
    maxAge: isProduction ? "1h" : 0
}));
app.use("/assests", express.static(path.join(PROJECT_DIR, "assests"), {
    dotfiles: "deny",
    index: false,
    fallthrough: false,
    maxAge: isProduction ? "1h" : 0
}));

const publicRootImages = new Set(
    fs.readdirSync(PROJECT_DIR, { withFileTypes: true })
        .filter((entry) =>
            entry.isFile() && /\.(?:png|jpe?g|webp|avif|gif)$/i.test(entry.name)
        )
        .map((entry) => entry.name)
);

app.get("/", (request, response) => {
    response.sendFile(path.join(PROJECT_DIR, "index.html"));
});

app.get("/:filename", (request, response, next) => {
    const filename = request.params.filename;
    const filePath = path.join(PROJECT_DIR, filename);

    if (
        /^[a-zA-Z0-9_-]+\.html$/i.test(filename) &&
        fs.existsSync(filePath) &&
        fs.statSync(filePath).isFile()
    ) {
        response.sendFile(filePath);
        return;
    }

    if (publicRootImages.has(filename)) {
        response.sendFile(filePath);
        return;
    }

    next();
});

app.use((request, response) => {
    if (request.path.startsWith("/api/") || request.path === "/api") {
        sendApiError(response, 404, "API route not found.");
        return;
    }
    response.status(404).type("text/plain").send("Page not found.");
});

app.use((error, request, response, next) => {
    if (response.headersSent) {
        next(error);
        return;
    }

    const statusCode =
        Number.isInteger(error.status) ? error.status :
        Number.isInteger(error.statusCode) ? error.statusCode :
        500;

    if (statusCode >= 500) {
        console.error("Request failed:", error.message);
    }

    if (request.path.startsWith("/api/") || request.path === "/api") {
        const message = statusCode === 500
            ? "Something went wrong on the server."
            : statusCode === 413
                ? "The request is too large."
                : statusCode === 400 && error.type === "entity.parse.failed"
                    ? "The request body must contain valid JSON."
                    : error.message;
        sendApiError(response, statusCode, message);
        return;
    }

    response.status(statusCode).type("text/plain").send(
        statusCode === 500 ? "Something went wrong on the server." : "Page not found."
    );
});

function startServer() {
    const port = Number(process.env.PORT || 3000);
    const host = process.env.HOST || "127.0.0.1";

    if (!Number.isInteger(port) || port < 1 || port > 65535) {
        throw new Error("PORT must be a number from 1 to 65535.");
    }

    const server = app.listen(port, host, () => {
        console.log("House of Zubby is running at http://" + host + ":" + port);
    });

    let isShuttingDown = false;
    const shutdown = () => {
        if (isShuttingDown) return;
        isShuttingDown = true;
        server.close(() => {
            sessionStore.close();
            database.close();
            process.exit(0);
        });
    };

    process.once("SIGINT", shutdown);
    process.once("SIGTERM", shutdown);
    return server;
}

if (require.main === module) {
    startServer();
}

module.exports = { app, database, startServer };
