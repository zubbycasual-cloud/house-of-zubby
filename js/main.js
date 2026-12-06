/* =========================================
   HOUSE OF ZUBBY - STOREFRONT INTERACTIONS
   
========================================= */
// House of Zubby backend API
const API_BASE_URL = "https://house-of-zubby.onrender.com";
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
const checkoutForm = document.getElementById("checkout-form");
const checkoutNameInput = document.getElementById("checkout-name");
const checkoutEmailInput = document.getElementById("checkout-email");
const checkoutPhoneInput = document.getElementById("checkout-phone");
const checkoutAddressInput = document.getElementById("checkout-address");
const checkoutButton = document.getElementById("checkout-button");
const checkoutStatus = document.getElementById("checkout-status");

const cartStorageKey = "house-of-zubby-cart";
const cartCounter = document.querySelector(".cart-count");
const productCards = Array.from(document.querySelectorAll(".product-card"));
const productById = new Map();

function readCart() {
    try {
        const saved = JSON.parse(localStorage.getItem(cartStorageKey) || "{}");
        if (!saved || typeof saved !== "object" || Array.isArray(saved)) return {};

        return Object.fromEntries(
            Object.entries(saved)
                .filter(([id, quantity]) =>
                    typeof id === "string" &&
                    Number.isInteger(Number(quantity)) &&
                    Number(quantity) > 0
                )
                .map(([id, quantity]) => [id, Math.min(99, Number(quantity))])
        );
    } catch {
        return {};
    }
}

let cart = readCart();

function formatPrice(amount) {
    return new Intl.NumberFormat("en-NG", {
        style: "currency",
        currency: "NGN",
        maximumFractionDigits: 0
    }).format(amount);
}

function updateCartCounter() {
    if (!cartCounter) return;
    const count = Object.values(cart).reduce(
        (total, quantity) => total + (Number(quantity) || 0),
        0
    );
    cartCounter.textContent = String(count);
}

function rememberProduct(product) {
    if (
        !product ||
        typeof product.id !== "string" ||
        typeof product.name !== "string" ||
        !Number.isFinite(Number(product.unitPrice))
    ) {
        return;
    }

    const normalized = {
        id: product.id,
        name: product.name,
        category: product.category || "",
        categoryLabel: product.categoryLabel || "",
        unitPrice: Number(product.unitPrice),
        tag: product.tag || ""
    };
    productById.set(normalized.id, normalized);

    const card = productCards.find(
        (entry) => entry.dataset.productId === normalized.id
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
        addButton.setAttribute("aria-label", "Add " + normalized.name + " to cart");
    }
}

// Keep the HTML product cards usable when the API is offline.
function rememberProductsFromPage() {
    productCards.forEach((card) => {
        const id = card.dataset.productId;
        const name = card.querySelector(".product-details h3")?.textContent.trim();
        const categoryLabel =
            card.querySelector(".product-category")?.textContent.trim() || "";
        const priceText =
            card.querySelector(".product-price")?.textContent || "";
        const unitPrice = Number(priceText.replace(/[^\d]/g, ""));
        const tag = card.querySelector(".product-tag")?.textContent.trim() || "";

        if (id && name && Number.isFinite(unitPrice) && unitPrice > 0) {
            rememberProduct({ id, name, categoryLabel, unitPrice, tag });
        }
    });
}

async function loadProducts() {
    try {
      const response = await fetch("/api/products?featured=true", {
    credentials: "include"
});
        if (!response.ok) throw new Error("Product API returned " + response.status);
        const result = await response.json();
        if (Array.isArray(result.products)) {
            result.products.forEach(rememberProduct);
        }
    } catch (error) {
        console.warn("Could not load the product catalog. Using the page products.", error);
    }
}

function saveCart() {
    try {
        localStorage.setItem(cartStorageKey, JSON.stringify(cart));
    } catch (error) {
        console.warn("This browser could not save the shopping bag.", error);
    }
    updateCartCounter();
    renderCart();
}

function addProductToCart(productId) {
    if (!productById.has(productId)) return;
    cart[productId] = Math.min(99, (Number(cart[productId]) || 0) + 1);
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
        const safeQuantity = Math.max(0, Math.min(99, Number(quantity) || 0));
        if (!product || safeQuantity < 1) return;

        visibleCount += 1;
        subtotal += product.unitPrice * safeQuantity;

        const row = document.createElement("div");
        row.className = "cart-item";

        const info = document.createElement("div");
        info.className = "cart-item-info";

        const name = document.createElement("strong");
        name.textContent = product.name;

        const price = document.createElement("span");
        price.textContent = formatPrice(product.unitPrice) + " each";
        info.append(name, price);

        const actions = document.createElement("div");
        actions.className = "cart-item-actions";

        const quantityControls = document.createElement("div");
        quantityControls.className = "cart-quantity";

        const decrease = document.createElement("button");
        decrease.type = "button";
        decrease.textContent = "−";
        decrease.setAttribute("aria-label", "Remove one " + product.name);
        decrease.addEventListener("click", () => {
            const nextQuantity = (Number(cart[id]) || 0) - 1;
            if (nextQuantity <= 0) {
                delete cart[id];
            } else {
                cart[id] = nextQuantity;
            }
            saveCart();
        });

        const quantityText = document.createElement("span");
        quantityText.textContent = String(safeQuantity);

        const increase = document.createElement("button");
        increase.type = "button";
        increase.textContent = "+";
        increase.setAttribute("aria-label", "Add one " + product.name);
        increase.addEventListener("click", () => {
            cart[id] = Math.min(99, (Number(cart[id]) || 0) + 1);
            saveCart();
        });

        quantityControls.append(decrease, quantityText, increase);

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
    allPanels.forEach((item) => setPanelState(item, item === panel));
}

function closePanels() {
    allPanels.forEach((panel) => setPanelState(panel, false));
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

document.querySelectorAll("[data-close-panel]").forEach((button) => {
    button.addEventListener("click", closePanels);
});

document.querySelectorAll(".utility-overlay").forEach((overlay) => {
    overlay.addEventListener("click", (event) => {
        if (event.target === overlay) closePanels();
    });
});

document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") closePanels();
});

document.querySelectorAll(".nav-links a").forEach((link) => {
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

window.addEventListener("scroll", () => {
    if (header) header.classList.toggle("scrolled", window.scrollY > 50);
});

const currentYear = document.getElementById("current-year");
if (currentYear) currentYear.textContent = String(new Date().getFullYear());

document.querySelectorAll('a[href^="#"]').forEach((link) => {
    link.addEventListener("click", (event) => {
        const targetId = link.getAttribute("href");
        if (!targetId || targetId === "#") return;

        const target = document.querySelector(targetId);
        if (target) {
            event.preventDefault();
            target.scrollIntoView({ behavior: "smooth", block: "start" });
        }
    });
});

document.querySelectorAll(".quick-add").forEach((button) => {
    button.addEventListener("click", () => {
        const productId = button.closest(".product-card")?.dataset.productId;
        if (!productId) return;

        addProductToCart(productId);
        button.innerHTML = '<i class="fa-solid fa-check"></i>';
        button.setAttribute("aria-label", "Product added to shopping bag");

        window.setTimeout(() => {
            button.innerHTML = '<i class="fa-solid fa-plus"></i>';
            const product = productById.get(productId);
            button.setAttribute(
                "aria-label",
                product ? "Add " + product.name + " to cart" : "Add product to cart"
            );
        }, 1000);
    });
});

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

    const matches = Array.from(productById.values()).filter((product) =>
        product.name.toLowerCase().includes(term) ||
        product.categoryLabel.toLowerCase().includes(term)
    );

    if (matches.length === 0) {
        searchResults.textContent = "No matching products found.";
        return;
    }

    matches.forEach((product) => {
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

searchInput?.addEventListener("input", (event) => {
    searchProducts(event.target.value);
});

const newsletterForm = document.getElementById("newsletter-form");
newsletterForm?.addEventListener("submit", async (event) => {
    event.preventDefault();

    const emailInput = newsletterForm.querySelector('input[type="email"]');
    const status = document.getElementById("newsletter-status");
    const submitButton = newsletterForm.querySelector('button[type="submit"]');
    const email = emailInput?.value.trim();

    if (!email) {
        if (status) status.textContent = "Please enter your email address.";
        return;
    }

    if (submitButton) submitButton.disabled = true;
    if (status) status.textContent = "Joining the list…";

    try {
        const response = await fetch("/api/newsletter", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            credentials: "same-origin",
            body: JSON.stringify({ email })
        });
        const result = await response.json().catch(() => ({}));

        if (!response.ok) {
            throw new Error(result.error || "We could not save your email.");
        }

        if (status) {
            status.textContent = result.alreadySubscribed
                ? "That email is already on the list."
                : "Thank you for joining the House of Zubby community!";
        }
        newsletterForm.reset();
    } catch (error) {
        if (status) {
            status.textContent = error.message ||
                "We could not save your email just now. Please try again.";
        }
    } finally {
        if (submitButton) submitButton.disabled = false;
    }
});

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

function setAuthMode(mode) {
    authMode = mode === "register" ? "register" : "login";
    const registering = authMode === "register";

    if (accountForm) accountForm.hidden = false;
    if (accountNameField) accountNameField.hidden = !registering;
    if (accountNameInput) accountNameInput.required = registering;
    if (accountModeSwitch) accountModeSwitch.hidden = Boolean(currentUser);
    if (accountSignedIn) accountSignedIn.hidden = Boolean(currentUser);

    document.querySelectorAll("[data-auth-mode]").forEach((button) => {
        button.setAttribute(
            "aria-pressed",
            String(button.dataset.authMode === authMode)
        );
    });

    if (accountTitle) {
        accountTitle.textContent = registering ? "Create Your Account" : "Welcome Back";
    }
    if (accountHint) {
        accountHint.textContent = registering
            ? "Create a customer account to keep your House of Zubby experience close."
            : "Sign in to view your customer account, or create an account to get started.";
    }
    if (accountSubmit) {
        accountSubmit.textContent = registering ? "CREATE ACCOUNT" : "SIGN IN";
    }
    if (accountPasswordInput) {
        accountPasswordInput.autocomplete = registering ? "new-password" : "current-password";
        accountPasswordInput.placeholder = registering
            ? "At least 10 characters"
            : "Enter your password";
    }
    if (accountStatus) accountStatus.textContent = "";
}

document.querySelectorAll("[data-auth-mode]").forEach((button) => {
    button.addEventListener("click", () => setAuthMode(button.dataset.authMode));
});

function showSignedInUser(user) {
    currentUser = user;
    if (checkoutNameInput && !checkoutNameInput.value) {
        checkoutNameInput.value = user.name;
    }
    if (checkoutEmailInput && !checkoutEmailInput.value) {
        checkoutEmailInput.value = user.email;
    }
    if (accountForm) accountForm.hidden = true;
    if (accountNameField) accountNameField.hidden = true;
    if (accountModeSwitch) accountModeSwitch.hidden = true;
    if (accountSignedIn) accountSignedIn.hidden = false;
    if (accountTitle) accountTitle.textContent = "Welcome, " + user.name;
    if (accountHint) accountHint.textContent = "";
    if (accountUserDetails) {
        accountUserDetails.textContent = user.role === "admin"
            ? user.email + " · Administrator account"
            : user.email;
    }
    accountOpen?.setAttribute(
        "aria-label",
        "Signed in as " + user.name + (user.role === "admin" ? " (admin)" : "")
    );
}

function showSignedOut() {
    currentUser = null;
    if (accountForm) {
        accountForm.hidden = false;
        accountForm.reset();
    }
    if (accountSignedIn) accountSignedIn.hidden = true;
    if (accountModeSwitch) accountModeSwitch.hidden = false;
    accountOpen?.setAttribute("aria-label", "Open customer account");
    setAuthMode(authMode);
}

async function refreshCurrentUser() {
    if (!accountStatus) return;
    try {
       const response = await fetch("/api/auth/me", {
    credentials: "include",
    cache: "no-store"
});
        if (!response.ok) throw new Error("We could not check your account.");
        const result = await response.json();
        if (result.user) {
            showSignedInUser(result.user);
        } else {
            showSignedOut();
        }
    } catch {
        accountStatus.textContent =
            "We could not check your sign-in status. Please try again.";
    }
}

async function postAuthRequest(url, values) {
    const response = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
      credentials: "include",
        cache: "no-store",
        body: JSON.stringify(values || {})
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) {
        throw new Error(result.error || "We could not complete that request.");
    }
    return result;
}

accountForm?.addEventListener("submit", async (event) => {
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

    if (registering && new TextEncoder().encode(password).length > 72) {
        accountStatus.textContent = "Choose a password no longer than 72 UTF-8 bytes.";
        accountPasswordInput?.focus();
        return;
    }

    if (accountSubmit) accountSubmit.disabled = true;
    if (accountStatus) {
        accountStatus.textContent = registering ? "Creating your account…" : "Signing in…";
    }

try {
    // Send checkout request to the Render backend.
    const response = await fetch(
        "https://house-of-zubby.onrender.com/api/payments/paystack/initialize",
        {
            method: "POST",
            credentials: "include",
            headers: {
                "Content-Type": "application/json"
            },
            cache: "no-store",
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

    const result = await response.json().catch(() => ({}));

    if (!response.ok) {
        throw new Error(
            result.error || "We could not start checkout. Please try again."
        );
    }

    if (
        typeof result.authorizationUrl !== "string" ||
        !result.authorizationUrl.startsWith("https://checkout.paystack.com/")
    ) {
        throw new Error("Paystack did not return a valid secure checkout link.");
    }

    // Redirect customer to Paystack's secure payment page.
    window.location.assign(result.authorizationUrl);

} catch (error) {
    if (checkoutStatus) {
        checkoutStatus.textContent =
            error.message || "We could not start checkout. Please try again.";
    }

    if (payButton) payButton.disabled = false;
}
 
});

function setCheckoutFormOpen(isOpen) {
    if (checkoutForm) checkoutForm.hidden = !isOpen;
    if (checkoutButton) checkoutButton.hidden = isOpen;
    if (isOpen && currentUser) {
        if (checkoutNameInput && !checkoutNameInput.value) {
            checkoutNameInput.value = currentUser.name;
        }
        if (checkoutEmailInput && !checkoutEmailInput.value) {
            checkoutEmailInput.value = currentUser.email;
        }
        checkoutNameInput?.focus();
    }
}

checkoutButton?.addEventListener("click", () => {
    const hasAvailableItems = Object.entries(cart).some(([productId, quantity]) =>
        productById.has(productId) && Number(quantity) > 0
    );
    if (!hasAvailableItems) {
        if (checkoutStatus) checkoutStatus.textContent = "Your shopping bag is empty.";
        return;
    }

    if (checkoutStatus) checkoutStatus.textContent = "";
    setCheckoutFormOpen(true);
});

document.getElementById("checkout-back-button")?.addEventListener("click", () => {
    setCheckoutFormOpen(false);
    if (checkoutStatus) checkoutStatus.textContent = "";
    checkoutButton?.focus();
});

checkoutForm?.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!checkoutForm.reportValidity()) return;

    const payButton = document.getElementById("checkout-pay-button");
    const items = Object.entries(cart)
        .filter(([productId, quantity]) => productById.has(productId) && Number(quantity) > 0)
        .map(([productId, quantity]) => ({ productId, quantity: Number(quantity) }));

    if (items.length === 0) {
        if (checkoutStatus) checkoutStatus.textContent = "Your shopping bag is empty.";
        return;
    }

    if (payButton) payButton.disabled = true;
    if (checkoutStatus) checkoutStatus.textContent = "Preparing your secure Paystack checkout…";

    try {
        const response = await fetch("/api/payments/paystack/initialize", {
            method: "POST",
            credentials: "include",
            headers: { "Content-Type": "application/json" },
            credentials: "include",
            cache: "no-store",
            body: JSON.stringify({
                customer: {
                    name: checkoutNameInput?.value.trim() || "",
                    email: checkoutEmailInput?.value.trim() || "",
                    phone: checkoutPhoneInput?.value.trim() || "",
                    address: checkoutAddressInput?.value.trim() || ""
                },
                items
            })
        });
        const result = await response.json().catch(() => ({}));
        if (!response.ok) {
            throw new Error(result.error || "We could not start checkout. Please try again.");
        }
        if (
            typeof result.authorizationUrl !== "string" ||
            !result.authorizationUrl.startsWith("https://checkout.paystack.com/")
        ) {
            throw new Error("Paystack did not return a valid secure checkout link.");
        }
        window.location.assign(result.authorizationUrl);
    } catch (error) {
        if (checkoutStatus) {
            checkoutStatus.textContent = error.message || "We could not start checkout. Please try again.";
        }
        if (payButton) payButton.disabled = false;
    }
});

async function fetchCheckoutStatus(reference) {
    const response = await fetch(
        "/api/payments/paystack/status?reference=" + encodeURIComponent(reference),
        { credentials: "same-origin", cache: "no-store" }
    );
    const result = await response.json().catch(() => ({}));
    if (!response.ok) {
        throw new Error(result.error || "We could not check this payment yet.");
    }
    return result;
}

function removePaymentReturnFromAddressBar() {
    const url = new URL(window.location.href);
    url.searchParams.delete("payment_reference");
    url.searchParams.delete("payment_result");
    window.history.replaceState({}, "", url.pathname + url.search + url.hash);
}

function removePaidItemsFromCart(order) {
    const storageKey = "hoz-paid-order-" + order.reference;
    try {
        if (window.sessionStorage.getItem(storageKey) === "done") return;
        for (const item of order.items || []) {
            const currentQuantity = Number(cart[item.productId]) || 0;
            const paidQuantity = Number(item.quantity) || 0;
            const remaining = Math.max(0, currentQuantity - paidQuantity);
            if (remaining > 0) cart[item.productId] = remaining;
            else delete cart[item.productId];
        }
        window.sessionStorage.setItem(storageKey, "done");
        saveCart();
    } catch {
        // Keep the paid order valid even if browser storage is unavailable.
    }
}

async function handlePaymentReturn() {
    const url = new URL(window.location.href);
    const reference = url.searchParams.get("payment_reference");
    const invalidResult = url.searchParams.get("payment_result") === "invalid";
    if (!reference && !invalidResult) return;

    openPanel(cartPanel);
    setCheckoutFormOpen(false);

    if (invalidResult) {
        if (checkoutStatus) checkoutStatus.textContent = "We could not identify the payment. Your bag is still saved; please try checkout again.";
        removePaymentReturnFromAddressBar();
        return;
    }

    if (checkoutStatus) checkoutStatus.textContent = "Checking your payment with Paystack…";
    try {
        let order = await fetchCheckoutStatus(reference);
        for (let attempt = 0; order.status === "pending" && attempt < 3; attempt += 1) {
            await new Promise((resolve) => window.setTimeout(resolve, 2500));
            order = await fetchCheckoutStatus(reference);
        }

        if (order.status === "paid") {
            removePaidItemsFromCart(order);
            if (checkoutStatus) {
                checkoutStatus.textContent = "Payment confirmed. Your order has been recorded, and your shopping bag is updated.";
            }
            removePaymentReturnFromAddressBar();
        } else if (order.status === "failed") {
            if (checkoutStatus) checkoutStatus.textContent = "Payment was not completed. Your shopping bag is still saved, so you can try again.";
            removePaymentReturnFromAddressBar();
        } else if (order.status === "review") {
            if (checkoutStatus) checkoutStatus.textContent = "Paystack needs to confirm a payment detail. Please contact House of Zubby before paying again.";
            removePaymentReturnFromAddressBar();
        } else if (checkoutStatus) {
            checkoutStatus.textContent = "Your payment is still processing. Leave this page open or refresh in a moment to check again.";
        }
    } catch (error) {
        if (checkoutStatus) {
            checkoutStatus.textContent = error.message || "We could not check this payment yet. Refresh this page in a moment.";
        }
    }
}

rememberProductsFromPage();
updateCartCounter();
renderCart();
loadProducts();
setAuthMode("login");
refreshCurrentUser();
handlePaymentReturn();
