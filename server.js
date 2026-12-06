/*
 * House of Zubby Express server.
 * Customer accounts, sessions, and Paystack checkout orders use PostgreSQL.
 * The product catalog, newsletter signup, legacy order route, and browser cart
 * remain supported.
 */

require("dotenv").config({
    path: require("node:path").join(__dirname, ".env"),
    quiet: true
});

const fs = require("node:fs");
const fsp = require("node:fs/promises");
const path = require("node:path");
const {
    randomBytes,
    randomUUID,
    createHmac,
    timingSafeEqual
} = require("node:crypto");

const express = require("express");
const session = require("express-session");
const bcrypt = require("bcryptjs");
const cors = require("cors");
const helmet = require("helmet");
const { rateLimit } = require("express-rate-limit");

const pool = require("./postgres");
const PostgresSessionStore = require("./postgres-session-store");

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

if (
    typeof SESSION_SECRET !== "string" ||
    Buffer.byteLength(SESSION_SECRET, "utf8") < 32
) {
    throw new Error(
        "Set SESSION_SECRET in .env to a random value of at least 32 characters."
    );
}

const sessionStore = new PostgresSessionStore();
const app = express();

const isProduction = process.env.NODE_ENV === "production";
const pendingJsonWrites = new Map();

const configuredOrigins =
    process.env.FRONTEND_ORIGINS ||
    process.env.FRONTEND_ORIGIN ||
    "https://houseofzubby.netlify.app";

const allowedOrigins = new Set(
    configuredOrigins
        .split(",")
        .map((value) => {
            try {
                return new URL(value.trim()).origin;
            } catch {
                return "";
            }
        })
        .filter(Boolean)
);

const DUMMY_PASSWORD_HASH = bcrypt.hashSync(
    randomBytes(32).toString("hex"),
    BCRYPT_ROUNDS
);

app.disable("x-powered-by");

if (
    process.env.TRUST_PROXY === "1" ||
    (isProduction && process.env.TRUST_PROXY !== "0")
) {
    app.set("trust proxy", 1);
}

// CORS configuration for the Netlify storefront.
app.use(cors({
    origin(origin, callback) {
        callback(null, Boolean(origin && allowedOrigins.has(origin)));
    },
    credentials: true
}));

// Security headers.
app.use(helmet({
    contentSecurityPolicy: false,
    crossOriginEmbedderPolicy: false
}));

// Parse JSON requests and retain the raw body for Paystack webhook verification.
app.use(express.json({
    limit: "100kb",
    strict: true,
    verify(request, response, buffer) {
        request.rawBody = Buffer.from(buffer);
    }
}));

// Store customer sessions in PostgreSQL.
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
        sameSite: isProduction ? "none" : "lax",
        path: "/",
        maxAge: SESSION_MAX_AGE_MS
    }
}));

class HttpError extends Error {
    constructor(statusCode, message) {
        super(message);
        this.statusCode = statusCode;
    }
}

// Load the signed-in user's account and role from PostgreSQL.
app.use("/api", async (request, response, next) => {
    if (!request.session || !request.session.userId) {
        request.user = null;
        return next();
    }

    try {
        const result = await pool.query(
            `SELECT id, name, email, role, created_at
             FROM users
             WHERE id = $1`,
            [request.session.userId]
        );

        const user = result.rows[0];

        if (!user) {
            request.user = null;
            request.session.destroy(() => {});
            return next();
        }

        request.user = toPublicUser(user);
        next();
    } catch (error) {
        next(error);
    }
});

// General helper functions.
function isPlainObject(value) {
    return (
        value !== null &&
        typeof value === "object" &&
        !Array.isArray(value)
    );
}

function isValidEmail(email) {
    return (
        typeof email === "string" &&
        email.length <= 254 &&
        /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
    );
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

    return (
        characterCount >= PASSWORD_MIN_BYTES &&
        byteCount <= PASSWORD_MAX_BYTES &&
        !value.includes("\u0000")
    );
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
    response.status(statusCode).json({
        error: message
    });
}

// Session helper functions.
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

// Limit repeated login and registration attempts.
const authLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 10,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    handler(request, response) {
        sendApiError(
            response,
            429,
            "Too many account attempts. Please wait and try again."
        );
    }
});

// Authentication routes.
const authRouter = express.Router();

authRouter.use((request, response, next) => {
    response.set("Cache-Control", "no-store");
    next();
});

// Customer registration.
authRouter.post("/register", authLimiter, async (request, response) => {
    if (!isPlainObject(request.body)) {
        sendApiError(
            response,
            400,
            "Please submit your account details as JSON."
        );
        return;
    }

    const name = validateName(request.body.name);
    const email = normalizeEmail(request.body.email);
    const password = request.body.password;

    if (!name) {
        sendApiError(
            response,
            400,
            "Enter a name between 2 and 100 characters."
        );
        return;
    }

    if (!isValidEmail(email)) {
        sendApiError(
            response,
            400,
            "Enter a valid email address."
        );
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

    const existing = await pool.query(
        "SELECT id FROM users WHERE LOWER(email) = LOWER($1)",
        [email]
    );

    if (existing.rows.length > 0) {
        sendApiError(
            response,
            409,
            "An account with that email already exists."
        );
        return;
    }

    const userId = randomUUID();
    const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);
    const createdAt = new Date().toISOString();

    try {
        await pool.query(
            `INSERT INTO users
             (id, name, email, password_hash, role, created_at)
             VALUES ($1, $2, $3, $4, $5, $6)`,
            [
                userId,
                name,
                email,
                passwordHash,
                "customer",
                createdAt
            ]
        );
    } catch (error) {
        if (error.code === "23505") {
            sendApiError(
                response,
                409,
                "An account with that email already exists."
            );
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

// Customer login.
authRouter.post("/login", authLimiter, async (request, response) => {
    const body = request.body;

    const email = isPlainObject(body)
        ? normalizeEmail(body.email)
        : "";

    const password =
        isPlainObject(body) && typeof body.password === "string"
            ? body.password
            : "";

    if (!isValidEmail(email)) {
        sendApiError(
            response,
            401,
            "Email or password is incorrect."
        );
        return;
    }

    const loginResult = await pool.query(
        `SELECT id, name, email, password_hash, role, created_at
         FROM users
         WHERE LOWER(email) = LOWER($1)`,
        [email]
    );

    const user = loginResult.rows[0] || null;

    const passwordCanBeChecked =
        Buffer.byteLength(password, "utf8") <= PASSWORD_MAX_BYTES &&
        !password.includes("\u0000");

    const passwordMatches = await bcrypt.compare(
        passwordCanBeChecked ? password : "",
        user ? user.password_hash : DUMMY_PASSWORD_HASH
    );

    if (!user || !passwordCanBeChecked || !passwordMatches) {
        sendApiError(
            response,
            401,
            "Email or password is incorrect."
        );
        return;
    }

    await establishLogin(request, user.id);

    response.json({
        user: toPublicUser(user)
    });
});

// Customer logout.
authRouter.post("/logout", (request, response, next) => {
    const cookieOptions = {
        httpOnly: true,
        secure: isProduction,
        sameSite: isProduction ? "none" : "lax",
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

// Check the currently signed-in customer.
authRouter.get("/me", (request, response) => {
    response.json({
        user: request.user || null
    });
});

app.use("/api/auth", authRouter);

// Admin access protection.
function requireAdmin(request, response, next) {
    if (!request.user) {
        sendApiError(response, 401, "Sign in to continue.");
        return;
    }

    if (request.user.role !== "admin") {
        sendApiError(
            response,
            403,
            "Administrator access is required."
        );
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
// Read data from a JSON file.
async function readJsonFile(filePath, fallback) {
    try {
        const fileText = await fsp.readFile(filePath, "utf8");

        return JSON.parse(
            fileText.replace(/^\uFEFF/, "")
        );
    } catch (error) {
        if (error.code === "ENOENT") {
            return fallback;
        }

        throw error;
    }
}

// Write JSON data safely using a temporary file.
async function writeJsonFileAtomically(filePath, value) {
    await fsp.mkdir(path.dirname(filePath), {
        recursive: true
    });

    const temporaryPath =
        filePath + "." + randomUUID() + ".tmp";

    const contents =
        JSON.stringify(value, null, 2) + "\n";

    await fsp.writeFile(
        temporaryPath,
        contents,
        "utf8"
    );

    await fsp.rename(
        temporaryPath,
        filePath
    );
}

// Queue JSON updates to prevent simultaneous writes from overwriting each other.
function updateJsonCollection(filePath, update) {
    const previousWrite =
        pendingJsonWrites.get(filePath) || Promise.resolve();

    const thisWrite = previousWrite.then(async () => {
        const collection = await readJsonFile(filePath, []);

        if (!Array.isArray(collection)) {
            throw new Error(
                "The JSON collection must contain an array."
            );
        }

        const result = await update(collection);

        await writeJsonFileAtomically(
            filePath,
            result.collection
        );

        return result.value;
    });

    pendingJsonWrites.set(
        filePath,
        thisWrite.catch(() => {})
    );

    return thisWrite;
}

// Load and filter available products.
async function getProducts(query = {}) {
    const products = await readJsonFile(
        PRODUCT_FILE,
        []
    );

    if (!Array.isArray(products)) {
        throw new Error(
            "The product catalog must be a JSON array."
        );
    }

    const search = cleanText(
        query.search,
        100
    ).toLowerCase();

    const category = cleanText(
        query.category,
        80
    ).toLowerCase();

    const featuredOnly =
        query.featured === "true";

    return products.filter((product) => {
        if (!isPlainObject(product)) {
            return false;
        }

        if (product.active === false) {
            return false;
        }

        if (
            featuredOnly &&
            product.featured !== true
        ) {
            return false;
        }

        if (
            category &&
            String(product.category || "").toLowerCase() !== category
        ) {
            return false;
        }

        if (search) {
            const searchableText =
                String(product.name || "") +
                " " +
                String(product.categoryLabel || "");

            return searchableText
                .toLowerCase()
                .includes(search);
        }

        return true;
    });
}

// Build an order for the legacy order endpoint.
function buildOrder(body, products) {
    if (!isPlainObject(body)) {
        throw new HttpError(
            400,
            "The order details are not valid."
        );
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

    if (
        name.length < 2 ||
        !isValidEmail(email) ||
        phone.length < 7 ||
        address.length < 5
    ) {
        throw new HttpError(
            400,
            "Please provide a name, valid email, phone number, and delivery address."
        );
    }

    if (
        !Array.isArray(body.items) ||
        body.items.length === 0 ||
        body.items.length > 20
    ) {
        throw new HttpError(
            400,
            "An order must contain between 1 and 20 product lines."
        );
    }

    const requestedItems = new Map();

    for (const item of body.items) {
        const productId = cleanText(
            item && item.productId,
            80
        );

        const quantity = Number(
            item && item.quantity
        );

        if (
            !productId ||
            !Number.isInteger(quantity) ||
            quantity < 1 ||
            quantity > 20
        ) {
            throw new HttpError(
                400,
                "Each product needs a valid ID and a quantity from 1 to 20."
            );
        }

        const combinedQuantity =
            (requestedItems.get(productId) || 0) +
            quantity;

        if (combinedQuantity > 20) {
            throw new HttpError(
                400,
                "A product quantity cannot be greater than 20."
            );
        }

        requestedItems.set(
            productId,
            combinedQuantity
        );
    }

    const orderItems = [];

    for (const [productId, quantity] of requestedItems) {
        const product = products.find(
            (entry) =>
                entry.id === productId &&
                entry.active !== false
        );

        if (
            !product ||
            !Number.isSafeInteger(Number(product.unitPrice)) ||
            Number(product.unitPrice) < 1
        ) {
            throw new HttpError(
                400,
                "One of the selected products is no longer available."
            );
        }

        const unitPrice = Number(product.unitPrice);
        const lineTotal = unitPrice * quantity;

        if (!Number.isSafeInteger(lineTotal)) {
            throw new HttpError(
                400,
                "The order total is too large."
            );
        }

        orderItems.push({
            productId: product.id,
            name: product.name,
            quantity,
            unitPrice,
            lineTotal
        });
    }

    return {
        id: randomUUID(),
        status: "pending",
        createdAt: new Date().toISOString(),
        currency: "NGN",

        customer: {
            name,
            email,
            phone,
            address
        },

        items: orderItems,

        subtotal: orderItems.reduce(
            (sum, item) => sum + item.lineTotal,
            0
        ),

        notes
    };
}

// Validate checkout details and calculate the amount using server-side prices.
function validateCheckoutOrder(body, user, products) {
    if (
        !isPlainObject(body) ||
        !isPlainObject(body.customer)
    ) {
        throw new HttpError(
            400,
            "Enter your contact and delivery details."
        );
    }

    const name = cleanText(
        body.customer.name,
        101
    );

    const email = normalizeEmail(
        body.customer.email
    );

    const phone = cleanText(
        body.customer.phone,
        31
    );

    const address = cleanText(
        body.customer.address,
        301
    );

    if (
        name.length < 2 ||
        name.length > 100 ||
        /[\u0000-\u001f\u007f]/.test(name) ||

        !isValidEmail(email) ||

        phone.length < 7 ||
        phone.length > 30 ||
        /[\u0000-\u001f\u007f]/.test(phone) ||

        address.length < 5 ||
        address.length > 300 ||
        /[\u0000-\u001f\u007f]/.test(address)
    ) {
        throw new HttpError(
            400,
            "Enter a name, valid email, phone number, and delivery address."
        );
    }

    if (
        !Array.isArray(body.items) ||
        body.items.length < 1 ||
        body.items.length > 20
    ) {
        throw new HttpError(
            400,
            "Your bag must contain between 1 and 20 product lines."
        );
    }

    const requested = new Map();

    for (const item of body.items) {
        if (!isPlainObject(item)) {
            throw new HttpError(
                400,
                "A product in your bag is not valid."
            );
        }

        const productId = cleanText(
            item.productId,
            80
        );

        const quantity = Number(item.quantity);

        if (
            !productId ||
            !Number.isInteger(quantity) ||
            quantity < 1 ||
            quantity > 99
        ) {
            throw new HttpError(
                400,
                "Each item needs a product and a quantity from 1 to 99."
            );
        }

        const combined =
            (requested.get(productId) || 0) +
            quantity;

        if (combined > 99) {
            throw new HttpError(
                400,
                "A product quantity cannot be greater than 99."
            );
        }

        requested.set(
            productId,
            combined
        );
    }

    const items = [];

    for (const [productId, quantity] of requested) {
        const product = products.find(
            (entry) =>
                entry.id === productId &&
                entry.active !== false
        );

        if (
            !product ||
            !Number.isSafeInteger(Number(product.unitPrice)) ||
            Number(product.unitPrice) < 1
        ) {
            throw new HttpError(
                400,
                "One of the selected products is no longer available."
            );
        }

        const unitPriceNaira = Number(
            product.unitPrice
        );

        // Paystack expects the amount in kobo.
        const lineTotalKobo =
            unitPriceNaira * quantity * 100;

        if (!Number.isSafeInteger(lineTotalKobo)) {
            throw new HttpError(
                400,
                "The order total is too large."
            );
        }

        items.push({
            productId: product.id,
            productName: product.name,
            quantity,
            unitPriceNaira,
            lineTotalKobo
        });
    }

    const amountKobo = items.reduce(
        (sum, item) => sum + item.lineTotalKobo,
        0
    );

    if (
        !Number.isSafeInteger(amountKobo) ||
        amountKobo < 1
    ) {
        throw new HttpError(
            400,
            "The order total is not valid."
        );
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
// Ensure Paystack is correctly configured.
function requirePaystackSecret() {
    const secretKey = process.env.PAYSTACK_SECRET_KEY;

    if (
        typeof secretKey !== "string" ||
        secretKey.trim().length === 0
    ) {
        throw new HttpError(
            503,
            "Payments are not configured yet. Add your Paystack secret key to the environment."
        );
    }

    const normalizedKey = secretKey.trim();

    if (
        isProduction &&
        /^(?:sk|rk)_test_/.test(normalizedKey)
    ) {
        throw new HttpError(
            503,
            "Use a Paystack live secret key when the site is in production mode."
        );
    }

    if (
        !isProduction &&
        !/^(?:sk|rk)_test_/.test(normalizedKey)
    ) {
        throw new HttpError(
            503,
            "Use a Paystack test secret key while the site is in development mode."
        );
    }

    return normalizedKey;
}

// Get the backend callback URL Paystack should return to.
function getPaystackCallbackUrl() {
    const baseUrl =
        process.env.APP_BASE_URL ||
        "http://localhost:" + (process.env.PORT || "3000");

    let parsedBase;

    try {
        parsedBase = new URL(baseUrl);
    } catch {
        throw new HttpError(
            503,
            "Set APP_BASE_URL to the address of this website."
        );
    }

    if (
        !["http:", "https:"].includes(parsedBase.protocol)
    ) {
        throw new HttpError(
            503,
            "APP_BASE_URL must use HTTP or HTTPS."
        );
    }

    if (
        isProduction &&
        parsedBase.protocol !== "https:"
    ) {
        throw new HttpError(
            503,
            "APP_BASE_URL must use HTTPS in production."
        );
    }

    return new URL(
        "/api/payments/paystack/callback",
        parsedBase
    ).toString();
}

// Communicate securely with Paystack.
async function callPaystack(pathname, options = {}) {
    const secretKey = requirePaystackSecret();

    let providerResponse;

    try {
        providerResponse = await fetch(
            "https://api.paystack.co" + pathname,
            {
                ...options,

                headers: {
                    Authorization: "Bearer " + secretKey,

                    ...(options.body
                        ? { "Content-Type": "application/json" }
                        : {}),

                    ...(options.headers || {})
                },

                signal: AbortSignal.timeout(20000)
            }
        );
    } catch {
        throw new HttpError(
            502,
            "Paystack could not be reached. Please try again."
        );
    }

    const result = await providerResponse
        .json()
        .catch(() => null);

    if (
        !providerResponse.ok ||
        !result ||
        result.status !== true
    ) {
        throw new HttpError(
            502,
            "Paystack could not complete the request. Please try again."
        );
    }

    return result.data;
}

// Validate the payment reference.
function isPaystackReference(value) {
    return (
        typeof value === "string" &&
        /^hoz-[a-f0-9]{48}$/.test(value)
    );
}

// Save the checkout order and its items in PostgreSQL.
async function createCheckoutOrder(order, reference, createdAt) {
    const client = await pool.connect();

    try {
        await client.query("BEGIN");

        await client.query(
            `INSERT INTO checkout_orders
             (
                id,
                user_id,
                customer_name,
                customer_email,
                customer_phone,
                delivery_address,
                amount_kobo,
                currency,
                status,
                payment_reference,
                created_at
             )
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
            [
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
            ]
        );

        for (const item of order.items) {
            await client.query(
                `INSERT INTO checkout_order_items
                 (
                    order_id,
                    product_id,
                    product_name,
                    quantity,
                    unit_price_naira,
                    line_total_kobo
                 )
                 VALUES ($1, $2, $3, $4, $5, $6)`,
                [
                    order.id,
                    item.productId,
                    item.productName,
                    item.quantity,
                    item.unitPriceNaira,
                    item.lineTotalKobo
                ]
            );
        }

        await client.query("COMMIT");
    } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        throw error;
    } finally {
        client.release();
    }
}

// Find a checkout order using its Paystack reference.
async function getCheckoutOrderByReference(reference) {
    const result = await pool.query(
        `SELECT *
         FROM checkout_orders
         WHERE payment_reference = $1`,
        [reference]
    );

    return result.rows[0] || null;
}

// Return safe payment status information to the frontend.
async function publicCheckoutStatus(order) {
    const result = await pool.query(
        `SELECT
            product_id AS "productId",
            quantity
         FROM checkout_order_items
         WHERE order_id = $1
         ORDER BY product_id`,
        [order.id]
    );

    return {
        orderId: order.id,
        reference: order.payment_reference,
        status: order.status,
        currency: order.currency,
        amountKobo: Number(order.amount_kobo),
        items: result.rows
    };
}

// Initialize a Paystack checkout transaction.
async function initializePaystackCheckout(user, body) {
    if (
        user &&
        user.role !== "admin" &&
        user.role !== "customer"
    ) {
        throw new HttpError(
            403,
            "This account cannot start checkout."
        );
    }

    requirePaystackSecret();

    const callbackUrl = getPaystackCallbackUrl();

    const products = await readJsonFile(
        PRODUCT_FILE,
        []
    );

    const order = validateCheckoutOrder(
        body,
        user,
        products
    );

    const reference =
        "hoz-" + randomBytes(24).toString("hex");

    const createdAt = new Date().toISOString();

    // Save the order before contacting Paystack.
    await createCheckoutOrder(
        order,
        reference,
        createdAt
    );

    try {
        const providerData = await callPaystack(
            "/transaction/initialize",
            {
                method: "POST",

                body: JSON.stringify({
                    email: order.customerEmail,
                    amount: order.amountKobo,
                    currency: order.currency,
                    reference,
                    callback_url: callbackUrl,

                    metadata: {
                        order_id: order.id
                    }
                })
            }
        );

        if (
            !providerData ||
            providerData.reference !== reference ||
            typeof providerData.authorization_url !== "string" ||
            !providerData.authorization_url.startsWith(
                "https://checkout.paystack.com/"
            )
        ) {
            throw new HttpError(
                502,
                "Paystack returned an invalid checkout link."
            );
        }

        await pool.query(
            `UPDATE checkout_orders
             SET status = $1
             WHERE id = $2 AND status = $3`,
            [
                "pending",
                order.id,
                "initializing"
            ]
        );

        return {
            orderId: order.id,
            reference,
            authorizationUrl: providerData.authorization_url
        };
    } catch (error) {
        await pool.query(
            `UPDATE checkout_orders
             SET status = $1
             WHERE id = $2 AND status = $3`,
            [
                "initialization_failed",
                order.id,
                "initializing"
            ]
        ).catch((databaseError) => {
            console.error(
                "Could not update failed checkout:",
                databaseError.message
            );
        });

        throw error;
    }
}

// Safely format the payment date.
function getPaidAt(value) {
    const parsed = value ? new Date(value) : null;

    return (
        parsed &&
        Number.isFinite(parsed.getTime())
    )
        ? parsed.toISOString()
        : new Date().toISOString();
}

// Verify a payment directly with Paystack.
async function verifyPaystackCheckout(reference) {
    if (!isPaystackReference(reference)) {
        throw new HttpError(
            400,
            "The payment reference is not valid."
        );
    }

    const order = await getCheckoutOrderByReference(
        reference
    );

    if (!order) {
        throw new HttpError(
            404,
            "The order was not found."
        );
    }

    if (
        [
            "paid",
            "review",
            "failed",
            "initialization_failed"
        ].includes(order.status)
    ) {
        return publicCheckoutStatus(order);
    }

    const providerData = await callPaystack(
        "/transaction/verify/" +
            encodeURIComponent(reference),
        {
            method: "GET"
        }
    );

    if (
        !providerData ||
        providerData.reference !== reference
    ) {
        await pool.query(
            `UPDATE checkout_orders
             SET status = $1
             WHERE id = $2
             AND status NOT IN ($3, $4)`,
            [
                "review",
                order.id,
                "paid",
                "review"
            ]
        );
    } else if (providerData.status === "success") {
        const amountMatches =
            Number(providerData.amount) ===
            Number(order.amount_kobo);

        const currencyMatches =
            providerData.currency === order.currency;

        const transactionId =
            providerData.id == null
                ? null
                : String(providerData.id);

        if (
            !amountMatches ||
            !currencyMatches
        ) {
            await pool.query(
                `UPDATE checkout_orders
                 SET status = $1,
                     provider_transaction_id = $2
                 WHERE id = $3
                 AND status NOT IN ($4, $5)`,
                [
                    "review",
                    transactionId,
                    order.id,
                    "paid",
                    "review"
                ]
            );
        } else {
            await pool.query(
                `UPDATE checkout_orders
                 SET status = $1,
                     provider_transaction_id = $2,
                     paid_at = $3
                 WHERE id = $4
                 AND status NOT IN ($5, $6)`,
                [
                    "paid",
                    transactionId,
                    getPaidAt(providerData.paid_at),
                    order.id,
                    "paid",
                    "review"
                ]
            );
        }
    } else if (
        ["failed", "abandoned", "reversed"].includes(
            providerData.status
        )
    ) {
        await pool.query(
            `UPDATE checkout_orders
             SET status = $1
             WHERE id = $2
             AND status NOT IN ($3, $4)`,
            [
                "failed",
                order.id,
                "paid",
                "review"
            ]
        );
    }

    const updatedOrder =
        await getCheckoutOrderByReference(reference);

    return publicCheckoutStatus(updatedOrder);
}

/* =========================================================
   PART 4: PAYSTACK WEBHOOKS, API ROUTES, STATIC FILES
   AND SERVER STARTUP
========================================================= */


/* =========================================================
   1. RECORD PAYSTACK WEBHOOK
========================================================= */

async function recordPaystackWebhook(data) {
  const reference = data?.reference;

  if (!isPaystackReference(reference)) {
    throw new HttpError(400, "Invalid payment reference.");
  }

  // Verify the payment directly with Paystack.
  // Do not rely only on the webhook payload.
  return await verifyPaystackCheckout(reference);
}


/* =========================================================
   2. SAFELY COMPARE WEBHOOK SIGNATURES
========================================================= */

function safeEqualBuffers(left, right) {
  if (!Buffer.isBuffer(left) || !Buffer.isBuffer(right)) {
    return false;
  }

  if (left.length !== right.length) {
    return false;
  }

  return crypto.timingSafeEqual(left, right);
}


/* =========================================================
   3. VERIFY PAYSTACK WEBHOOK SIGNATURE
========================================================= */

function verifyPaystackWebhook(request) {
  const secret = process.env.PAYSTACK_SECRET_KEY;

  if (!secret) {
    throw new HttpError(503, "Payment service is not configured.");
  }

  const signature =
    request.headers["x-paystack-signature"] ||
    request.headers["paystack-signature"];

  if (typeof signature !== "string" || !signature.trim()) {
    return false;
  }

  // The raw request body must have been captured by express.json()
  if (!Buffer.isBuffer(request.rawBody)) {
    return false;
  }

  const expectedSignature = crypto
    .createHmac("sha512", secret)
    .update(request.rawBody)
    .digest("hex");

  const receivedBuffer = Buffer.from(signature.trim(), "utf8");
  const expectedBuffer = Buffer.from(expectedSignature, "utf8");

  return safeEqualBuffers(receivedBuffer, expectedBuffer);
}


/* =========================================================
   4. HEALTH CHECK
========================================================= */

app.get("/api/health", async (request, response) => {
  try {
    await pool.query("SELECT 1");

    response.json({
      success: true,
      message: "House of Zubby API is running.",
      database: "connected",
      timestamp: new Date().toISOString()
    });
  } catch (error) {
    console.error("Health check failed:", error);

    response.status(503).json({
      success: false,
      message: "API is running but database connection failed."
    });
  }
});


/* =========================================================
   5. GET PRODUCTS
========================================================= */

app.get("/api/products", async (request, response, next) => {
  try {
    let products = await getProducts();

    // Only return active products.
    products = products.filter(product => product.active !== false);

    // Optional featured product filter.
    if (request.query.featured === "true") {
      products = products.filter(product => product.featured === true);
    }

    // Optional category filter.
    if (request.query.category) {
      const category = cleanText(request.query.category).toLowerCase();

      products = products.filter(product =>
        String(product.category || "").toLowerCase() === category
      );
    }

    response.json({
      success: true,
      products
    });
  } catch (error) {
    next(error);
  }
});


/* =========================================================
   6. NEWSLETTER SUBSCRIPTION
========================================================= */

app.post("/api/newsletter", async (request, response, next) => {
  try {
    const email = normalizeEmail(request.body?.email);

    if (!isValidEmail(email)) {
      throw new HttpError(400, "Please provide a valid email address.");
    }

    const newsletterFile = path.join(DATA_DIR, "newsletter.json");

    const subscribers = await readJsonFile(newsletterFile, []);

    const alreadySubscribed = subscribers.some(
      subscriber => normalizeEmail(subscriber.email) === email
    );

    if (alreadySubscribed) {
      return response.json({
        success: true,
        message: "You are already subscribed."
      });
    }

    subscribers.push({
      email,
      subscribedAt: new Date().toISOString()
    });

    await writeJsonFileAtomically(newsletterFile, subscribers);

    response.status(201).json({
      success: true,
      message: "Thank you for subscribing!"
    });
  } catch (error) {
    next(error);
  }
});


/* =========================================================
   7. LEGACY ORDER ENDPOINT
========================================================= */

app.post("/api/orders", async (request, response, next) => {
  try {
    const order = await buildOrder(request.body);

    const ordersFile = path.join(DATA_DIR, "orders.json");

    await updateJsonCollection(ordersFile, orders => {
      orders.push(order);
      return orders;
    });

    response.status(201).json({
      success: true,
      message: "Order received successfully.",
      order
    });
  } catch (error) {
    next(error);
  }
});


/* =========================================================
   8. INITIALIZE PAYSTACK CHECKOUT
========================================================= */

app.post(
  "/api/payments/paystack/initialize",
  async (request, response, next) => {
    try {
      const result = await initializePaystackCheckout(
        request,
        request.body
      );

      response.status(201).json({
        success: true,
        orderId: result.orderId,
        reference: result.reference,
        authorizationUrl: result.authorizationUrl
      });
    } catch (error) {
      next(error);
    }
  }
);


/* =========================================================
   9. PAYSTACK CALLBACK
   Redirect customers back to the Netlify storefront.
========================================================= */

app.get("/api/payments/paystack/callback", async (request, response) => {
  const reference = cleanText(request.query.reference);

  const frontendUrlValue =
    process.env.FRONTEND_URL ||
    "https://houseofzubby.netlify.app";

  let frontendUrl;

  try {
    frontendUrl = new URL(frontendUrlValue);

    if (
      process.env.NODE_ENV === "production" &&
      frontendUrl.protocol !== "https:"
    ) {
      throw new Error("Frontend URL must use HTTPS in production.");
    }

    if (!allowedOrigins.has(frontendUrl.origin)) {
      throw new Error("Frontend URL is not in the allowed origins list.");
    }
  } catch (error) {
    console.error("Invalid frontend callback URL:", error);

    return response.status(500).send(
      "Payment callback configuration error."
    );
  }

  // Handle missing or invalid references.
  if (!isPaystackReference(reference)) {
    frontendUrl.searchParams.set("payment_result", "invalid");

    return response.redirect(303, frontendUrl.toString());
  }

  // Verify the payment with Paystack.
  try {
    await verifyPaystackCheckout(reference);
  } catch (error) {
    console.error("Paystack callback verification failed:", error);
  }

  // The frontend can use this reference to check payment status.
  frontendUrl.searchParams.set("payment_reference", reference);

  return response.redirect(303, frontendUrl.toString());
});


/* =========================================================
   10. PAYMENT STATUS RATE LIMITER
========================================================= */

const paymentStatusLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 30,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: {
    success: false,
    message: "Too many payment status requests. Please try again later."
  }
});


/* =========================================================
   11. CHECK PAYSTACK PAYMENT STATUS
========================================================= */

app.get(
  "/api/payments/paystack/status",
  paymentStatusLimiter,
  async (request, response, next) => {
    try {
      const reference = cleanText(request.query.reference);

      if (!isPaystackReference(reference)) {
        throw new HttpError(400, "A valid payment reference is required.");
      }

      const order = await getCheckoutOrderByReference(reference);

      if (!order) {
        throw new HttpError(404, "Payment order not found.");
      }

      // Verify pending payments with Paystack.
      if (order.status === "pending") {
        try {
          await verifyPaystackCheckout(reference);
        } catch (error) {
          console.error("Payment status verification failed:", error);
        }
      }

      const updatedOrder = await getCheckoutOrderByReference(reference);

      if (!updatedOrder) {
        throw new HttpError(404, "Payment order not found.");
      }

      const publicStatus = publicCheckoutStatus(updatedOrder);

      response.json({
        success: true,
        ...publicStatus
      });
    } catch (error) {
      next(error);
    }
  }
);


/* =========================================================
   12. PAYSTACK WEBHOOK ENDPOINT
========================================================= */

app.post("/api/webhooks/paystack", async (request, response, next) => {
  try {
    const signatureIsValid = verifyPaystackWebhook(request);

    if (!signatureIsValid) {
      return response.status(401).json({
        success: false,
        message: "Invalid webhook signature."
      });
    }

    const event = request.body;

    if (!event || typeof event !== "object") {
      throw new HttpError(400, "Invalid webhook payload.");
    }

    // Process successful payments.
    if (
      event.event === "charge.success" &&
      event.data
    ) {
      await recordPaystackWebhook(event.data);
    }

    // Acknowledge the webhook.
    return response.status(200).json({
      success: true,
      message: "Webhook received."
    });
  } catch (error) {
    next(error);
  }
});


/* =========================================================
   13. API 404 HANDLER
========================================================= */

app.use("/api", (request, response) => {
  response.status(404).json({
    success: false,
    message: "API endpoint not found."
  });
});


/* =========================================================
   14. SERVE STATIC ASSETS
========================================================= */

const publicDirectory = path.join(__dirname, "public");

app.use(
  "/css",
  express.static(path.join(publicDirectory, "css"))
);

app.use(
  "/js",
  express.static(path.join(publicDirectory, "js"))
);

// Keep the existing folder spelling: assests.
app.use(
  "/assests",
  express.static(path.join(publicDirectory, "assests"))
);


/* =========================================================
   15. ALLOWLIST ROOT-LEVEL IMAGE FILES
========================================================= */

const publicRootImages = new Set([
  "logo.png",
  "logo.jpg",
  "logo.webp",
  "favicon.ico",
  "favicon.png",
  "hero.png",
  "hero.jpg",
  "hero.webp"
]);


/* =========================================================
   16. SERVE THE STOREFRONT HOMEPAGE
========================================================= */

app.get("/", (request, response, next) => {
  response.sendFile(
    path.join(publicDirectory, "index.html"),
    error => {
      if (error) next(error);
    }
  );
});


/* =========================================================
   17. SERVE ALLOWED ROOT-LEVEL FILES
========================================================= */

app.get("/:filename", (request, response, next) => {
  const filename = request.params.filename;

  // Only allow HTML pages and explicitly approved images.
  const isAllowedHtml = /^[a-zA-Z0-9_-]+\.html$/i.test(filename);

  const isAllowedImage = publicRootImages.has(filename);

  if (!isAllowedHtml && !isAllowedImage) {
    return next();
  }

  const filePath = path.join(publicDirectory, filename);

  response.sendFile(filePath, error => {
    if (error) next(error);
  });
});


/* =========================================================
   18. GENERAL 404 HANDLER
========================================================= */

app.use((request, response) => {
  response.status(404).send("Page not found.");
});


/* =========================================================
   19. GLOBAL ERROR HANDLER
========================================================= */

app.use((error, request, response, next) => {
  console.error("Server error:", error);

  if (response.headersSent) {
    return next(error);
  }

  const statusCode =
    Number.isInteger(error.statusCode) &&
    error.statusCode >= 400 &&
    error.statusCode < 600
      ? error.statusCode
      : 500;

  response.status(statusCode).json({
    success: false,
    message:
      statusCode === 500
        ? "An unexpected server error occurred."
        : error.message
  });
});


/* =========================================================
   20. START SERVER AND HANDLE SHUTDOWN
========================================================= */

let httpServer;
let isShuttingDown = false;

async function startServer() {
  try {
    // Confirm that the PostgreSQL database is ready.
    await pool.setupPostgresDatabase();

    const PORT = Number(process.env.PORT) || 5000;

    httpServer = app.listen(PORT, "0.0.0.0", () => {
      console.log("====================================");
      console.log("HOUSE OF ZUBBY BACKEND");
      console.log("====================================");
      console.log(`Server running on port ${PORT}`);
      console.log(`Environment: ${process.env.NODE_ENV || "development"}`);
      console.log("PostgreSQL database connected.");
      console.log("====================================");
    });

    return httpServer;
  } catch (error) {
    console.error("Unable to start House of Zubby:", error);

    await pool.end().catch(() => {});

    throw error;
  }
}


/* =========================================================
   21. GRACEFUL SHUTDOWN
========================================================= */

async function shutdown(signal) {
  if (isShuttingDown) return;

  isShuttingDown = true;

  console.log(`${signal} received. Shutting down gracefully...`);

  try {
    if (httpServer) {
      await new Promise(resolve => {
        httpServer.close(resolve);
      });
    }

    if (sessionStore && typeof sessionStore.close === "function") {
      await sessionStore.close();
    }

    await pool.end();

    console.log("House of Zubby server shut down successfully.");
    process.exit(0);
  } catch (error) {
    console.error("Error during server shutdown:", error);
    process.exit(1);
  }
}


process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));


/* =========================================================
   22. EXPORT APPLICATION
========================================================= */

module.exports = {
  app,
  startServer
};


/* =========================================================
   23. RUN SERVER WHEN EXECUTED DIRECTLY
========================================================= */

if (require.main === module) {
  startServer().catch(error => {
    console.error("Fatal startup error:", error);
    process.exit(1);
  });
}
