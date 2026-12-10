
/* =========================================
   HOUSE OF ZUBBY - STOREFRONT INTERACTIONS
   ========================================= */

// =========================================
// 1. BACKEND API CONFIGURATION
// =========================================

const API_BASE_URL = "https://house-of-zubby-3.onrender.com";

async function apiRequest(endpoint, options = {}) {
    const response = await fetch(`${API_BASE_URL}${endpoint}`, {
        ...options,
        credentials: "include",
        cache: "no-store",
        headers: {
            ...(options.body ? { "Content-Type": "application/json" } : {}),
            ...options.headers
        }
    });

    const result = await response.json().catch(() => ({}));

    if (!response.ok) {
        throw new Error(
            result.error || result.message || `Request failed (${response.status})`
        );
    }

    return result;
}

// =========================================
// 2. HTML ELEMENTS
// =========================================

const menuToggle = document.getElementById("menu-toggle");
const navbar = document.getElementById("navbar");
const header = document.getElementById("header");

const searchOpen = document.getElementById("search-open");
const accountOpen = document.getElementById("account-open");
const cartOpen = document.getElementById("cart-open");

const searchPanel = document.getElementById("search-panel");
const accountPanel = document.getElementById("account-panel");
const cartPanel = document.getElementById("cart-panel");

const allPanels = [searchPanel, accountPanel, cartPanel];

const cartStorageKey = "house-of-zubby-cart";
const cartCounter = document.querySelector(".cart-count");

const productCards = Array.from(
    document.querySelectorAll(".product-card")
);

const productById = new Map();

const checkoutForm = document.getElementById("checkout-form");
const checkoutButton = document.getElementById("checkout-button");
const checkoutStatus = document.getElementById("checkout-status");

const checkoutNameInput = document.getElementById("checkout-name");
const checkoutEmailInput = document.getElementById("checkout-email");
const checkoutPhoneInput = document.getElementById("checkout-phone");
const checkoutAddressInput = document.getElementById("checkout-address");

// =========================================
// 3. CART STORAGE
// =========================================

function readCart() {
    try {
        const saved = JSON.parse(
            localStorage.getItem(cartStorageKey) || "{}"
        );

        if (!saved || typeof saved !== "object" || Array.isArray(saved)) {
            return {};
        }

        return Object.fromEntries(
            Object.entries(saved)
                .filter(([id, quantity]) =>
                    typeof id === "string" &&
                    Number.isInteger(Number(quantity)) &&
                    Number(quantity) > 0
                )
                .map(([id, quantity]) => [
                    id,
                    Math.min(99, Number(quantity))
                ])
        );
    } catch {
        return {};
    }
}

let cart = readCart();

// Format prices in Nigerian Naira.
function formatPrice(amount) {
    return new Intl.NumberFormat("en-NG", {
        style: "currency",
        currency: "NGN",
        maximumFractionDigits: 0
    }).format(amount);
}

// Update the cart quantity displayed in the header.
function updateCartCounter() {
    if (!cartCounter) return;

    const count = Object.values(cart).reduce(
        (total, quantity) => total + Number(quantity || 0),
        0
    );

    cartCounter.textContent = String(count);
}

// =========================================
// 4. PRODUCT MANAGEMENT
// =========================================

function rememberProduct(product) {
    if (
        !product ||
        product.id === undefined ||
        product.id === null ||
        typeof product.name !== "string" ||
        !Number.isFinite(Number(product.unitPrice)) ||
        Number(product.unitPrice) <= 0
    ) {
        return;
    }

    const normalized = {
        id: String(product.id),
        name: product.name,
        category: product.category || "",
        categoryLabel: product.categoryLabel || product.category || "",
        unitPrice: Number(product.unitPrice),
        tag: product.tag || ""
    };

    productById.set(normalized.id, normalized);

    const card = productCards.find(
        entry => entry.dataset.productId === normalized.id
    );

    if (!card) return;

    const category = card.querySelector(".product-category");
    const name = card.querySelector(".product-details h3");
    const price = card.querySelector(".product-price");
    const tag = card.querySelector(".product-tag");
    const addButton = card.querySelector(".quick-add");

    if (category) category.textContent = normalized.categoryLabel;
    if (name) name.textContent = normalized.name;
    if (price) price.textContent = formatPrice(normalized.unitPrice);

    if (tag) {
        if (normalized.tag) {
            tag.textContent = normalized.tag;
        } else {
            tag.remove();
        }
    }

    if (addButton) {
        addButton.setAttribute(
            "aria-label",
            `Add ${normalized.name} to cart`
        );
    }
}

// Use HTML products when the backend is unavailable.
function rememberProductsFromPage() {
    productCards.forEach(card => {
        const id = card.dataset.productId;

        const name = card.querySelector(
            ".product-details h3"
        )?.textContent.trim();

        const categoryLabel = card.querySelector(
            ".product-category"
        )?.textContent.trim() || "";

        const priceText = card.querySelector(
            ".product-price"
        )?.textContent || "";

        const unitPrice = Number(priceText.replace(/[^\d]/g, ""));

        const tag = card.querySelector(
            ".product-tag"
        )?.textContent.trim() || "";

        if (id && name && Number.isFinite(unitPrice) && unitPrice > 0) {
            rememberProduct({
                id,
                name,
                categoryLabel,
                unitPrice,
                tag
            });
        }
    });
}

// Load products from the Render backend.
async function loadProducts() {
    try {
        const result = await apiRequest("/api/products?featured=true");

        if (Array.isArray(result.products)) {
            result.products.forEach(rememberProduct);
        }

        renderCart();
        updateCartCounter();

    } catch (error) {
        console.warn(
            "Could not load products from the backend. Using page products.",
            error
        );
    }
}

// =========================================
// 5. CART FUNCTIONS
// =========================================

function saveCart() {
    try {
        localStorage.setItem(
            cartStorageKey,
            JSON.stringify(cart)
        );
    } catch (error) {
        console.warn("Could not save shopping bag.", error);
    }

    updateCartCounter();
    renderCart();
}

function addProductToCart(productId) {
    const id = String(productId);

    if (!productById.has(id)) {
        console.warn("Product was not found:", id);
        return;
    }

    cart[id] = Math.min(
        99,
        (Number(cart[id]) || 0) + 1
    );

    saveCart();
}

function renderCart() {
    const cartItems = document.getElementById("cart-items");
    const subtotalDisplay = document.getElementById("cart-subtotal");

    if (!cartItems || !subtotalDisplay) return;

    cartItems.replaceChildren();

    let subtotal = 0;
    let visibleCount = 0;

    Object.entries(cart).forEach(([id, quantity]) => {
        const product = productById.get(id);
        const safeQuantity = Math.max(
            0,
            Math.min(99, Number(quantity) || 0)
        );

        if (!product || safeQuantity < 1) return;

        visibleCount++;
        subtotal += product.unitPrice * safeQuantity;

        const row = document.createElement("div");
        row.className = "cart-item";

        const info = document.createElement("div");
        info.className = "cart-item-info";

        const name = document.createElement("strong");
        name.textContent = product.name;

        const price = document.createElement("span");
        price.textContent = `${formatPrice(product.unitPrice)} each`;

        info.append(name, price);

        const actions = document.createElement("div");
        actions.className = "cart-item-actions";

        const quantityControls = document.createElement("div");
        quantityControls.className = "cart-quantity";

        const decrease = document.createElement("button");
        decrease.type = "button";
        decrease.textContent = "−";
        decrease.setAttribute(
            "aria-label",
            `Remove one ${product.name}`
        );

        decrease.addEventListener("click", () => {
            const next = (Number(cart[id]) || 0) - 1;

            if (next <= 0) {
                delete cart[id];
            } else {
                cart[id] = next;
            }

            saveCart();
        });

        const quantityText = document.createElement("span");
        quantityText.textContent = String(safeQuantity);

        const increase = document.createElement("button");
        increase.type = "button";
        increase.textContent = "+";
        increase.setAttribute(
            "aria-label",
            `Add one ${product.name}`
        );

        increase.addEventListener("click", () => {
            cart[id] = Math.min(
                99,
                (Number(cart[id]) || 0) + 1
            );

            saveCart();
        });

        quantityControls.append(
            decrease,
            quantityText,
            increase
        );

        const remove = document.createElement("button");
        remove.type = "button";
        remove.className = "cart-remove";
        remove.textContent = "Remove";

        remove.addEventListener("click", () => {
            delete cart[id];
            saveCart();
        });

        actions.append(quantityControls, remove);
        row.append(info, actions);
        cartItems.appendChild(row);
    });

    if (visibleCount === 0) {
        cartItems.textContent = "Your shopping bag is empty.";
    }

    subtotalDisplay.textContent = formatPrice(subtotal);
}

// =========================================
// 6. PANELS AND NAVIGATION
// =========================================

function setPanelState(panel, isOpen) {
    if (!panel) return;

    panel.hidden = !isOpen;

    const opener = panel === searchPanel
        ? searchOpen
        : panel === accountPanel
            ? accountOpen
            : cartOpen;

    opener?.setAttribute("aria-expanded", String(isOpen));
}

function openPanel(panel) {
    allPanels.forEach(item => {
        setPanelState(item, item === panel);
    });
}

function closePanels() {
    allPanels.forEach(panel => setPanelState(panel, false));
}

searchOpen?.addEventListener("click", () => {
    openPanel(searchPanel);
    document.getElementById("product-search")?.focus();
});

accountOpen?.addEventListener("click", () => {
    openPanel(accountPanel);
    refreshCurrentUser();
});

cartOpen?.addEventListener("click", () => {
    renderCart();
    openPanel(cartPanel);
});

document.querySelectorAll("[data-close-panel]").forEach(button => {
    button.addEventListener("click", closePanels);
});

document.querySelectorAll(".utility-overlay").forEach(overlay => {
    overlay.addEventListener("click", event => {
        if (event.target === overlay) closePanels();
    });
});

document.addEventListener("keydown", event => {
    if (event.key === "Escape") closePanels();
});

// =========================================
// 7. MOBILE NAVIGATION
// =========================================

document.querySelectorAll(".nav-links a").forEach(link => {
    link.addEventListener("click", () => {
        if (navbar && menuToggle) {
            navbar.classList.remove("active");
            menuToggle.setAttribute("aria-expanded", "false");
            menuToggle.innerHTML = '<i class="fa-solid fa-bars"></i>';
        }
    });
});

if (menuToggle && navbar) {
    menuToggle.addEventListener("click", () => {
        navbar.classList.toggle("active");

        const isOpen = navbar.classList.contains("active");

        menuToggle.setAttribute("aria-expanded", String(isOpen));
        menuToggle.setAttribute(
            "aria-label",
            isOpen ? "Close navigation" : "Open navigation"
        );

        menuToggle.innerHTML = isOpen
            ? '<i class="fa-solid fa-xmark"></i>'
            : '<i class="fa-solid fa-bars"></i>';
    });
}

// Header scroll effect.
window.addEventListener("scroll", () => {
    if (header) {
        header.classList.toggle("scrolled", window.scrollY > 50);
    }
});

// Automatically update the footer year.
const currentYear = document.getElementById("current-year");

if (currentYear) {
    currentYear.textContent = String(new Date().getFullYear());
}

// Smooth scrolling for page navigation links.
document.querySelectorAll('a[href^="#"]').forEach(link => {
    link.addEventListener("click", event => {
        const targetId = link.getAttribute("href");

        if (!targetId || targetId === "#") return;

        const target = document.querySelector(targetId);

        if (target) {
            event.preventDefault();

            target.scrollIntoView({
                behavior: "smooth",
                block: "start"
            });
        }
    });
});

// =========================================
// 8. QUICK ADD BUTTONS
// =========================================

document.querySelectorAll(".quick-add").forEach(button => {
    button.addEventListener("click", () => {
        const productId = button.closest(
            ".product-card"
        )?.dataset.productId;

        if (!productId) return;

        addProductToCart(productId);

        button.innerHTML = '<i class="fa-solid fa-check"></i>';
        button.setAttribute(
            "aria-label",
            "Product added to shopping bag"
        );

        window.setTimeout(() => {
            button.innerHTML = '<i class="fa-solid fa-plus"></i>';

            const product = productById.get(String(productId));

            button.setAttribute(
                "aria-label",
                product
                    ? `Add ${product.name} to cart`
                    : "Add product to cart"
            );
        }, 1000);
    });
});

// =========================================
// 9. PRODUCT SEARCH
// =========================================

const searchInput = document.getElementById("product-search");
const searchResults = document.getElementById("search-results");

function searchProducts(query) {
    if (!searchResults) return;

    searchResults.replaceChildren();

    const term = query.trim().toLowerCase();

    if (!term) {
        const hint = document.createElement("p");
        hint.className = "panel-hint";
        hint.textContent = "Start typing to find a product.";

        searchResults.appendChild(hint);
        return;
    }

    const matches = Array.from(productById.values()).filter(product =>
        product.name.toLowerCase().includes(term) ||
        product.categoryLabel.toLowerCase().includes(term)
    );

    if (matches.length === 0) {
        searchResults.textContent = "No matching products found.";
        return;
    }

    matches.forEach(product => {
        const row = document.createElement("div");
        row.className = "search-result";

        const info = document.createElement("div");
        info.className = "search-result-info";

        const name = document.createElement("strong");
        name.textContent = product.name;

        const price = document.createElement("span");
        price.textContent = formatPrice(product.unitPrice);

        info.append(name, price);

        const addButton = document.createElement("button");
        addButton.type = "button";
        addButton.textContent = "Add to bag";

        addButton.addEventListener("click", () => {
            addProductToCart(product.id);
            renderCart();
            openPanel(cartPanel);
        });

        row.append(info, addButton);
        searchResults.appendChild(row);
    });
}

searchInput?.addEventListener("input", event => {
    searchProducts(event.target.value);
});

// =========================================
// 10. NEWSLETTER SUBSCRIPTION
// =========================================

const newsletterForm = document.getElementById("newsletter-form");

newsletterForm?.addEventListener("submit", async event => {
    event.preventDefault();

    const emailInput = newsletterForm.querySelector(
        'input[type="email"]'
    );

    const status = document.getElementById("newsletter-status");

    const submitButton = newsletterForm.querySelector(
        'button[type="submit"]'
    );

    const email = emailInput?.value.trim();

    if (!email) {
        if (status) {
            status.textContent = "Please enter your email address.";
        }
        return;
    }

    if (submitButton) submitButton.disabled = true;
    if (status) status.textContent = "Joining the list…";

    try {
        const result = await apiRequest("/api/newsletter", {
            method: "POST",
            body: JSON.stringify({ email })
        });

        if (status) {
            status.textContent = result.alreadySubscribed
                ? "That email is already on the list."
                : "Thank you for joining the House of Zubby community!";
        }

        newsletterForm.reset();

    } catch (error) {
        if (status) {
            status.textContent =
                error.message || "We could not save your email. Please try again.";
        }
    } finally {
        if (submitButton) submitButton.disabled = false;
    }
});

// =========================================
// 11. CUSTOMER AUTHENTICATION
// =========================================

const accountForm = document.getElementById("account-form");
const accountModeSwitch = document.getElementById("auth-mode-switch");

const accountNameField = document.getElementById("account-name-field");
const accountNameInput = document.getElementById("account-name");
const accountEmailInput = document.getElementById("account-email");
const accountPasswordInput = document.getElementById("account-password");

const accountSubmit = document.getElementById("account-submit");
const accountStatus = document.getElementById("account-status");

const accountTitle = document.getElementById("account-title");
const accountHint = document.getElementById("account-hint");

const accountSignedIn = document.getElementById("account-signed-in");
const accountUserDetails = document.getElementById("account-user-details");
const accountLogout = document.getElementById("account-logout");

let authMode = "login";
let currentUser = null;

// Switch between login and registration.
function setAuthMode(mode) {
    authMode = mode === "register" ? "register" : "login";

    const registering = authMode === "register";

    if (accountForm) accountForm.hidden = Boolean(currentUser);
    if (accountNameField) accountNameField.hidden = !registering;
    if (accountNameInput) accountNameInput.required = registering;

    if (accountModeSwitch) {
        accountModeSwitch.hidden = Boolean(currentUser);
    }

    if (accountSignedIn) {
        accountSignedIn.hidden = !currentUser;
    }

    document.querySelectorAll("[data-auth-mode]").forEach(button => {
        button.setAttribute(
            "aria-pressed",
            String(button.dataset.authMode === authMode)
        );
    });

    if (!currentUser) {
        if (accountTitle) {
            accountTitle.textContent = registering
                ? "Create Your Account"
                : "Welcome Back";
        }

        if (accountHint) {
            accountHint.textContent = registering
                ? "Create a customer account to keep your House of Zubby experience close."
                : "Sign in to view your customer account, or create an account to get started.";
        }

        if (accountSubmit) {
            accountSubmit.textContent = registering
                ? "CREATE ACCOUNT"
                : "SIGN IN";
        }
    }

    if (accountPasswordInput) {
        accountPasswordInput.autocomplete = registering
            ? "new-password"
            : "current-password";

        accountPasswordInput.placeholder = registering
            ? "At least 10 characters"
            : "Enter your password";
    }

    if (accountStatus) accountStatus.textContent = "";
}

document.querySelectorAll("[data-auth-mode]").forEach(button => {
    button.addEventListener("click", () => {
        setAuthMode(button.dataset.authMode);
    });
});

// Display signed-in customer details.
function showSignedInUser(user) {
    currentUser = user;

    if (checkoutNameInput && !checkoutNameInput.value) {
        checkoutNameInput.value = user.name || "";
    }

    if (checkoutEmailInput && !checkoutEmailInput.value) {
        checkoutEmailInput.value = user.email || "";
    }

    if (accountForm) accountForm.hidden = true;
    if (accountNameField) accountNameField.hidden = true;
    if (accountModeSwitch) accountModeSwitch.hidden = true;
    if (accountSignedIn) accountSignedIn.hidden = false;

    if (accountTitle) {
        accountTitle.textContent = `Welcome, ${user.name || "Customer"}`;
    }

    if (accountHint) accountHint.textContent = "";

    if (accountUserDetails) {
        accountUserDetails.textContent = user.role === "admin"
            ? `${user.email} · Administrator account`
            : user.email || "";
    }

    accountOpen?.setAttribute(
        "aria-label",
        `Signed in as ${user.name || "Customer"}`
    );
}

// Display the signed-out account form.
function showSignedOut() {
    currentUser = null;

    if (accountForm) {
        accountForm.hidden = false;
        accountForm.reset();
    }

    if (accountSignedIn) accountSignedIn.hidden = true;
    if (accountModeSwitch) accountModeSwitch.hidden = false;

    accountOpen?.setAttribute(
        "aria-label",
        "Open customer account"
    );

    setAuthMode(authMode);
}

// Check whether the customer has an active session.
async function refreshCurrentUser() {
    try {
        const result = await apiRequest("/api/auth/me");

        if (result.user) {
            showSignedInUser(result.user);
        } else {
            showSignedOut();
        }

    } catch (error) {
        console.warn("Could not check customer session:", error);

        if (accountStatus) {
            accountStatus.textContent =
                "We could not check your sign-in status. Please try again.";
        }
    }
}

// Send login and registration requests.
async function postAuthRequest(endpoint, values) {
    return apiRequest(endpoint, {
        method: "POST",
        body: JSON.stringify(values || {})
    });
}

// Login or register a customer.
accountForm?.addEventListener("submit", async event => {
    event.preventDefault();

    const name = accountNameInput?.value.trim() || "";
    const email = accountEmailInput?.value.trim() || "";
    const password = accountPasswordInput?.value || "";

    const registering = authMode === "register";

    if (registering && name.length < 2) {
        accountStatus.textContent = "Enter your name to create an account.";
        accountNameInput?.focus();
        return;
    }

    if (!email || !password) {
        accountStatus.textContent = "Enter your email and password.";
        return;
    }

    if (registering && password.length < 10) {
        accountStatus.textContent =
            "Your password must contain at least 10 characters.";
        accountPasswordInput?.focus();
        return;
    }

    if (registering && new TextEncoder().encode(password).length > 72) {
        accountStatus.textContent =
            "Choose a password no longer than 72 UTF-8 bytes.";
        accountPasswordInput?.focus();
        return;
    }

    if (accountSubmit) accountSubmit.disabled = true;

    if (accountStatus) {
        accountStatus.textContent = registering
            ? "Creating your account…"
            : "Signing in…";
    }

    try {
        const endpoint = registering
            ? "/api/auth/register"
            : "/api/auth/login";

        const payload = registering
            ? { name, email, password }
            : { email, password };

        const result = await postAuthRequest(endpoint, payload);

        if (!result.user) {
            throw new Error("The server did not return customer details.");
        }

        showSignedInUser(result.user);

        if (accountStatus) {
            accountStatus.textContent = registering
                ? "Your account has been created successfully."
                : "You have signed in successfully.";
        }

    } catch (error) {
        if (accountStatus) {
            accountStatus.textContent =
                error.message || "Authentication failed. Please try again.";
        }
    } finally {
        if (accountSubmit) accountSubmit.disabled = false;
    }
});

// Customer logout.
accountLogout?.addEventListener("click", async () => {
    accountLogout.disabled = true;

    if (accountStatus) {
        accountStatus.textContent = "Signing out…";
    }

    try {
        await apiRequest("/api/auth/logout", {
            method: "POST"
        });

        showSignedOut();

        if (accountStatus) {
            accountStatus.textContent = "You have signed out successfully.";
        }

    } catch (error) {
        if (accountStatus) {
            accountStatus.textContent =
                error.message || "Could not sign out. Please try again.";
        }
    } finally {
        accountLogout.disabled = false;
    }
});

// =========================================
// 12. CHECKOUT FORM
// =========================================

function setCheckoutFormOpen(isOpen) {
    if (checkoutForm) checkoutForm.hidden = !isOpen;
    if (checkoutButton) checkoutButton.hidden = isOpen;

    if (isOpen && currentUser) {
        if (checkoutNameInput && !checkoutNameInput.value) {
            checkoutNameInput.value = currentUser.name || "";
        }

        if (checkoutEmailInput && !checkoutEmailInput.value) {
            checkoutEmailInput.value = currentUser.email || "";
        }

        checkoutNameInput?.focus();
    }
}

// Open checkout.
checkoutButton?.addEventListener("click", () => {
    const hasAvailableItems = Object.entries(cart).some(
        ([productId, quantity]) =>
            productById.has(productId) && Number(quantity) > 0
    );

    if (!hasAvailableItems) {
        if (checkoutStatus) {
            checkoutStatus.textContent = "Your shopping bag is empty.";
        }
        return;
    }

    if (checkoutStatus) checkoutStatus.textContent = "";

    setCheckoutFormOpen(true);
});

// Return to the shopping bag.
document.getElementById("checkout-back-button")?.addEventListener("click", () => {
    setCheckoutFormOpen(false);

    if (checkoutStatus) checkoutStatus.textContent = "";

    checkoutButton?.focus();
});

// =========================================
// 13. PAYSTACK PAYMENT INITIALIZATION
// =========================================

checkoutForm?.addEventListener("submit", async event => {
    event.preventDefault();

    if (!checkoutForm.reportValidity()) return;

    const payButton = document.getElementById("checkout-pay-button");

    const items = Object.entries(cart)
        .filter(([productId, quantity]) =>
            productById.has(productId) && Number(quantity) > 0
        )
        .map(([productId, quantity]) => ({
            productId,
            quantity: Number(quantity)
        }));

    if (items.length === 0) {
        if (checkoutStatus) {
            checkoutStatus.textContent = "Your shopping bag is empty.";
        }
        return;
    }

    if (payButton) payButton.disabled = true;

    if (checkoutStatus) {
        checkoutStatus.textContent =
            "Preparing your secure Paystack checkout…";
    }

    try {
        const result = await apiRequest(
            "/api/payments/paystack/initialize",
            {
                method: "POST",
                body: JSON.stringify({
                    customer: {
                        name: checkoutNameInput?.value.trim() || "",
                        email: checkoutEmailInput?.value.trim() || "",
                        phone: checkoutPhoneInput?.value.trim() || "",
                        address: checkoutAddressInput?.value.trim() || ""
                    },
                    items
                })
            }
        );

        if (
            typeof result.authorizationUrl !== "string" ||
            !result.authorizationUrl.startsWith(
                "https://checkout.paystack.com/"
            )
        ) {
            throw new Error(
                "Paystack did not return a valid secure checkout link."
            );
        }

        window.location.assign(result.authorizationUrl);

    } catch (error) {
        console.error("Checkout initialization error:", error);

        if (checkoutStatus) {
            checkoutStatus.textContent =
                error.message || "We could not start checkout. Please try again.";
        }

        if (payButton) payButton.disabled = false;
    }
});

// =========================================
// 14. PAYMENT STATUS VERIFICATION
// =========================================

async function fetchCheckoutStatus(reference) {
    return apiRequest(
        "/api/payments/paystack/status?reference=" +
        encodeURIComponent(reference)
    );
}

// Remove payment parameters after processing.
function removePaymentReturnFromAddressBar() {
    const url = new URL(window.location.href);

    url.searchParams.delete("payment_reference");
    url.searchParams.delete("payment_result");

    window.history.replaceState(
        {},
        "",
        url.pathname + url.search + url.hash
    );
}

// Remove items that have already been paid for.
function removePaidItemsFromCart(order) {
    const storageKey = "hoz-paid-order-" + order.reference;

    try {
        if (window.sessionStorage.getItem(storageKey) === "done") {
            return;
        }

        for (const item of order.items || []) {
            const productId = String(item.productId);

            const currentQuantity = Number(cart[productId]) || 0;
            const paidQuantity = Number(item.quantity) || 0;

            const remaining = Math.max(
                0,
                currentQuantity - paidQuantity
            );

            if (remaining > 0) {
                cart[productId] = remaining;
            } else {
                delete cart[productId];
            }
        }

        window.sessionStorage.setItem(storageKey, "done");

        saveCart();

    } catch {
        console.warn("Could not update the shopping bag after payment.");
    }
}

// Check payment after the customer returns from Paystack.
async function handlePaymentReturn() {
    const url = new URL(window.location.href);

    const reference = url.searchParams.get("payment_reference");

    const invalidResult =
        url.searchParams.get("payment_result") === "invalid";

    if (!reference && !invalidResult) return;

    openPanel(cartPanel);
    setCheckoutFormOpen(false);

    if (invalidResult) {
        if (checkoutStatus) {
            checkoutStatus.textContent =
                "We could not identify the payment. Your bag is still saved; please try checkout again.";
        }

        removePaymentReturnFromAddressBar();
        return;
    }

    if (checkoutStatus) {
        checkoutStatus.textContent =
            "Checking your payment with Paystack…";
    }

    try {
        let order = await fetchCheckoutStatus(reference);

        // Retry while the payment is still pending.
        for (
            let attempt = 0;
            order.status === "pending" && attempt < 3;
            attempt++
        ) {
            await new Promise(resolve => {
                window.setTimeout(resolve, 2500);
            });

            order = await fetchCheckoutStatus(reference);
        }

        if (order.status === "paid") {
            removePaidItemsFromCart(order);

            if (checkoutStatus) {
                checkoutStatus.textContent =
                    "Payment confirmed. Your order has been recorded, and your shopping bag is updated.";
            }

            removePaymentReturnFromAddressBar();

        } else if (order.status === "failed") {
            if (checkoutStatus) {
                checkoutStatus.textContent =
                    "Payment was not completed. Your shopping bag is still saved, so you can try again.";
            }

            removePaymentReturnFromAddressBar();

        } else if (order.status === "review") {
            if (checkoutStatus) {
                checkoutStatus.textContent =
                    "Paystack needs to confirm a payment detail. Please contact House of Zubby before paying again.";
            }

            removePaymentReturnFromAddressBar();

        } else if (checkoutStatus) {
            checkoutStatus.textContent =
                "Your payment is still processing. Refresh in a moment to check again.";
        }

    } catch (error) {
        console.error("Payment verification error:", error);

        if (checkoutStatus) {
            checkoutStatus.textContent =
                error.message ||
                "We could not check this payment yet. Refresh this page in a moment.";
        }
    }
}

// =========================================
// 15. START THE STOREFRONT
// =========================================

// Load HTML products first so the cart works immediately.
rememberProductsFromPage();

updateCartCounter();
renderCart();

// Load products and refresh customer session.
loadProducts();
setAuthMode("login");
refreshCurrentUser();

// Check whether the customer has returned from Paystack.
handlePaymentReturn();
f