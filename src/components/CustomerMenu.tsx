
"use client";

import { useEffect, useMemo, useState } from "react";
import OrderTracker from "@/components/OrderTracker";
import ThemeToggle from "@/components/ThemeToggle";
import CallWaiter from "@/components/CallWaiter";
import { menuPresentation } from "@/lib/menuPresentation";
import type { MenuOption } from "@/lib/menuOptions";
import { ORDER_TOKEN_HEADER } from "@/lib/orderAccessToken";

function newOrderKey() {
  if (crypto.randomUUID) return crypto.randomUUID();

  // getRandomValues is also available when testing from an HTTP LAN address.
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-");
}

type Category = {
  id: string;
  name: string;
  sort_order?: number | null;
};

type MenuItem = {
  id: string;
  category_id: string | null;
  name: string;
  description: string | null;
  price: number;
  is_available: boolean;
};

type Props = {
  restaurantName: string;
  categories: Category[];
  items: MenuItem[];
  options?: MenuOption[];
  qrId?: string;
  demoMenu?: boolean;
  tableNumber?: string | number;
};

type Screen = "menu" | "cart" | "checkout" | "success" | "tracker";

type OrderResult = {
  orderId: string;
  total: number;
  status: string;
  replayed?: boolean;
};

/** The customer's active order for one table, kept across reloads. */
type StoredOrder = {
  orderId: string;
  accessToken: string;
  status: string;
  savedAt: number;
};

const ACTIVE_ORDER_TTL_MS = 6 * 60 * 60 * 1000;
const storageKey = (qrId: string) => `smartdine_active_order_${qrId}`;

function saveActiveOrder(qrId: string, order: StoredOrder) {
  try {
    localStorage.setItem(storageKey(qrId), JSON.stringify(order));
  } catch (err) {
    console.warn("Unable to save active order to localStorage", err);
  }
}

/** Returns the saved order, or null (and clears it) if it is unusable. */
function loadActiveOrder(qrId: string): StoredOrder | null {
  try {
    const raw = localStorage.getItem(storageKey(qrId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredOrder>;
    const usable =
      typeof parsed.orderId === "string" &&
      // Orders saved before access tokens existed can no longer be opened.
      typeof parsed.accessToken === "string" &&
      Date.now() - (parsed.savedAt ?? 0) < ACTIVE_ORDER_TTL_MS;
    if (!usable) {
      localStorage.removeItem(storageKey(qrId));
      return null;
    }
    return {
      orderId: parsed.orderId!,
      accessToken: parsed.accessToken!,
      status: typeof parsed.status === "string" ? parsed.status : "pending_approval",
      savedAt: parsed.savedAt!,
    };
  } catch (err) {
    console.warn("Unable to restore active order from localStorage", err);
    return null;
  }
}

export default function CustomerMenu({
  restaurantName,
  categories,
  items,
  options = [],
  qrId,
  tableNumber,
  demoMenu = false,
}: Props) {
  const [screen, setScreen] = useState<Screen>("menu");
  const [selectedCategory, setSelectedCategory] =
    useState("all");

  const [cart, setCart] = useState<Record<string, number>>(
    {}
  );

  const [selections, setSelections] = useState<Record<string, string[]>>({});
  const [instructions, setInstructions] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [orderResult, setOrderResult] =
    useState<OrderResult | null>(null);

  const [activeOrderId, setActiveOrderId] = useState<string | null>(null);
  const [activeOrderToken, setActiveOrderToken] = useState<string | null>(null);
  const [activeOrderStatus, setActiveOrderStatus] = useState<string | null>(null);

  const [idempotencyKey, setIdempotencyKey] =
    useState<string | null>(null);

  // Restore active order from localStorage if customer returns or reloads
  useEffect(() => {
    if (!qrId || typeof window === "undefined") return;
    const saved = loadActiveOrder(qrId);
    if (!saved) return;

    const restore = window.setTimeout(() => {
      setActiveOrderId(saved.orderId);
      setActiveOrderToken(saved.accessToken);
      setActiveOrderStatus(saved.status);
    }, 0);
    const controller = new AbortController();

    // Always verify latest live status from server
    fetch(
      `/api/orders/${saved.orderId}/status?qrId=${encodeURIComponent(qrId)}`,
      { headers: { [ORDER_TOKEN_HEADER]: saved.accessToken }, signal: controller.signal }
    )
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data?.order?.status && !controller.signal.aborted) {
          window.clearTimeout(restore);
          setActiveOrderId(saved.orderId);
          setActiveOrderToken(saved.accessToken);
          setActiveOrderStatus(data.order.status);
          saveActiveOrder(qrId, { ...saved, status: data.order.status });
        }
      })
      .catch(() => {});
    return () => { controller.abort(); window.clearTimeout(restore); };
  }, [qrId]);

  const formatPrice = (price: number) =>
    `PKR ${price.toLocaleString("en-PK")}`;

  // Sort categories
  const sortedCategories = useMemo(() => {
    return [...categories].sort(
      (a, b) =>
        (a.sort_order ?? 0) - (b.sort_order ?? 0)
    );
  }, [categories]);

  // Filter menu by selected category
  const visibleItems = useMemo(() => {
    if (selectedCategory === "all") {
      return items;
    }

    return items.filter(
      (item) => item.category_id === selectedCategory
    );
  }, [items, selectedCategory]);

  // Read cart items from current menu data
  const cartItems = useMemo(() => {
    return items
      .filter((item) => (cart[item.id] ?? 0) > 0)
      .map(item => {
        const selected = options.filter(option => option.menu_item_id === item.id && selections[item.id]?.includes(option.id));
        return { ...item, quantity: cart[item.id], selected, price: item.price + selected.reduce((total, option) => total + option.price, 0) };
      });
  }, [items, cart, options, selections]);

  const totalQuantity = cartItems.reduce(
    (sum, item) => sum + item.quantity,
    0
  );

  const subtotal = cartItems.reduce(
    (sum, item) =>
      sum + item.price * item.quantity,
    0
  );

  const unavailableItems = cartItems.filter(
    (item) => !item.is_available
  );

  // Update cart safely
  function updateQuantity(
    item: MenuItem,
    change: number
  ) {
    if (!item.is_available && change > 0) {
      return;
    }

    if (submitting) return;

    setCart((previous) => {
      const current = previous[item.id] ?? 0;
      const next = Math.max(
        0,
        Math.min(10, current + change)
      );

      const updated = { ...previous };

      if (next === 0) {
        delete updated[item.id];
      } else {
        updated[item.id] = next;
      }

      return updated;
    });

    setIdempotencyKey(null);
    setError("");
  }

  function removeItem(itemId: string) {
    if (submitting) return;

    setCart((previous) => {
      const updated = { ...previous };
      delete updated[itemId];
      return updated;
    });

    setIdempotencyKey(null);
    setError("");
  }

  function goTo(nextScreen: Screen) {
    setError("");
    setScreen(nextScreen);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  // Reusable quantity buttons
  function quantityControls(item: MenuItem) {
    const quantity = cart[item.id] ?? 0;

    if (!item.is_available) {
      return (
        <span className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-semibold text-red-700">
          Out of Stock
        </span>
      );
    }

    if (quantity === 0) {
      return (
        <button
          type="button"
          disabled={submitting}
          onClick={() => updateQuantity(item, 1)}
          className="rounded-lg bg-black px-4 py-2 text-sm font-semibold text-white hover:bg-gray-800 disabled:opacity-50"
        >
          + Add
        </button>
      );
    }

    return (
      <div className="flex items-center gap-3">
        <button
          type="button"
          disabled={submitting}
          onClick={() => updateQuantity(item, -1)}
          className="flex h-9 w-9 items-center justify-center rounded-lg border border-gray-300 bg-white text-lg disabled:opacity-50"
          aria-label={`Remove one ${item.name}`}
        >
          −
        </button>

        <span className="min-w-5 text-center font-semibold">
          {quantity}
        </span>

        <button
          type="button"
          disabled={submitting || quantity >= 10}
          onClick={() => updateQuantity(item, 1)}
          className="flex h-9 w-9 items-center justify-center rounded-lg border border-gray-300 bg-white text-lg disabled:opacity-50"
          aria-label={`Add one ${item.name}`}
        >
          +
        </button>
      </div>
    );
  }

  function itemOptions(item: MenuItem) {
    const choices = options.filter(option => option.menu_item_id === item.id);
    if (!choices.length || !item.is_available) return null;
    const selected = selections[item.id] ?? [];
    return (
      <details className="sd-options mt-3">
        <summary className="cursor-pointer text-sm font-semibold">
          Customise{selected.length > 0 ? ` · ${selected.length} selected` : ""}
        </summary>
        <div className="mt-2 space-y-2">
          {choices.map(option => (
            <label key={option.id} className="flex cursor-pointer items-center gap-2 text-sm">
              <input type="checkbox" checked={selected.includes(option.id)} disabled={submitting} onChange={event => {
                const checked = event.target.checked;
                setSelections(previous => {
                  const existing = previous[item.id] ?? [];
                  const incompatible = option.label === "Extra cheese" ? "No cheese" : option.label === "No cheese" ? "Extra cheese" : "";
                  const keep = existing.filter(id => id !== option.id && (!checked || !choices.some(choice => choice.id === id && choice.label === incompatible)));
                  return { ...previous, [item.id]: checked ? [...keep, option.id] : keep };
                });
                setIdempotencyKey(null);
              }} />
              <span>{option.label}</span>
              {option.price > 0 && <span className="ml-auto">+{formatPrice(option.price)}</span>}
            </label>
          ))}
          <p className="sd-quiet">Applies to each of this item in your cart.</p>
        </div>
      </details>
    );
  }

  // Submit order to secure Next.js API
  async function placeOrder() {
    if (submitting) return;

    setError("");

    if (!qrId) {
      setError(
        "Please scan your table QR code before placing an order."
      );
      return;
    }

    if (cartItems.length === 0) {
      setError("Your cart is empty.");
      return;
    }

    if (unavailableItems.length > 0) {
      setError(
        "Some items are out of stock. Please remove them."
      );
      return;
    }

    if (totalQuantity > 50) {
      setError(
        "Maximum 50 items are allowed per order."
      );
      return;
    }

    setSubmitting(true);

    try {
      // Reuse the same key if a request is retried.
      const key = idempotencyKey ?? newOrderKey();
      setIdempotencyKey(key);
      const response = await fetch("/api/orders", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          qrId,
          idempotencyKey: key,
          instructions: instructions.trim(),
          items: cartItems.map((item) => ({
            id: item.id,
            quantity: item.quantity,
            optionIds: item.selected.map(option => option.id),
          })),
        }),
      });

      const responseText = await response.text();

      let result: Record<string, unknown> = {};

      if (responseText.trim()) {
        try {
          result = JSON.parse(
            responseText
          ) as Record<string, unknown>;
        } catch {
          throw new Error(
            `Invalid server response (HTTP ${response.status})`
          );
        }
      }

      if (!response.ok) {
        throw new Error(
          typeof result.error === "string"
            ? result.error
            : `Order failed (HTTP ${response.status})`
        );
      }

      if (
        typeof result.orderId !== "string" ||
        typeof result.accessToken !== "string"
      ) {
        throw new Error(
          "The server did not return an order ID."
        );
      }

      const orderId = result.orderId;
      const accessToken = result.accessToken;
      const initialStatus =
        typeof result.status === "string" ? result.status : "pending_approval";

      setOrderResult({
        orderId,
        total:
          typeof result.total === "number"
            ? result.total
            : subtotal,
        status: initialStatus,
        replayed: Boolean(result.replayed),
      });

      setActiveOrderId(orderId);
      setActiveOrderToken(accessToken);
      setActiveOrderStatus(initialStatus);

      if (qrId) {
        saveActiveOrder(qrId, {
          orderId,
          accessToken,
          status: initialStatus,
          savedAt: Date.now(),
        });
      }

      setCart({});
      setSelections({});
      setInstructions("");
      setIdempotencyKey(null);

      goTo("tracker");
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Unable to place your order."
      );
    } finally {
      setSubmitting(false);
    }
  }

  const customerNav = (
    <header className="sd-nav">
      <div className="sd-wrap sd-nav-inner">
        <button type="button" className="sd-brand" onClick={() => goTo("menu")} aria-label="SmartDine menu">
          <span className="sd-mark" aria-hidden="true">S</span>SmartDine
        </button>
        <div className="sd-nav-actions">
          <span className="sd-quiet">{tableNumber != null ? `Table ${tableNumber}` : "Dine-in menu"}</span>
          <ThemeToggle />
          <button type="button" className="sd-action" onClick={() => goTo("cart")}>
            Cart{totalQuantity > 0 ? ` · ${totalQuantity}` : ""}
          </button>
        </div>
      </div>
    </header>
  );

  if (screen === "tracker" && activeOrderId && activeOrderToken) {
    return (
      <main className="sd-page pb-20" data-sd-shell>
        {customerNav}
        <OrderTracker
          orderId={activeOrderId}
          orderToken={activeOrderToken}
          qrId={qrId}
          restaurantName={restaurantName}
          onBackToMenu={() => goTo("menu")}
          onStatusChange={setActiveOrderStatus}
          onOrderServed={(served) => {
            setActiveOrderStatus("served");
            if (qrId) {
              saveActiveOrder(qrId, {
                orderId: served.id,
                accessToken: activeOrderToken,
                status: "served",
                savedAt: Date.now(),
              });
            }
          }}
        />
      </main>
    );
  }

  return (
    <main className="sd-page pb-28" data-sd-shell>
      {customerNav}
      <div className={`sd-wrap ${screen === "menu" ? "" : "sd-narrow py-8"}`}>
        {screen === "menu" ? (
          <section className={`sd-hero${demoMenu ? "" : " sd-hero-compact"}`}>
            <div className="sd-hero-copy">
              <span className="sd-kicker">{tableNumber != null ? `Table ${tableNumber}` : "Restaurant menu"}</span>
              <h1>{restaurantName}</h1>
              <p>{qrId ? "Choose your favourites and order straight from your table." : "Find your favourites, then scan your table’s QR code when you’re ready to order."}</p>
              <a className="sd-action" href="#menu">Browse the menu <span aria-hidden="true">↓</span></a>
            </div>
            {demoMenu && <div className="sd-hero-photo" aria-hidden="true" />}
          </section>
        ) : <h1 className="sd-section-title mb-6">{restaurantName}</h1>}
        {qrId && screen === "menu" && <div className="sd-utility"><CallWaiter qrId={qrId} /></div>}

        {/* ACTIVE / SERVED ORDER BANNER */}
        {activeOrderId && screen !== "success" && (
          <aside
            className={`mb-6 rounded-2xl border p-4 shadow-xs transition-colors ${
              activeOrderStatus === "served"
                ? "border-emerald-300 bg-emerald-50/95"
                : "border-emerald-200 bg-emerald-50/90"
            }`}
          >
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex items-start gap-3">
                {activeOrderStatus === "served" ? (
                  <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-emerald-600 text-xs font-bold text-white shadow-xs">
                    ✓
                  </span>
                ) : (
                  <span className="relative mt-1 flex h-3 w-3 shrink-0">
                    <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-75"></span>
                    <span className="relative inline-flex h-3 w-3 rounded-full bg-emerald-500"></span>
                  </span>
                )}
                <div>
                  <div className="flex items-center gap-2">
                    <p className="text-xs font-bold uppercase tracking-wider text-emerald-900">
                      {activeOrderStatus === "served"
                        ? `Order Served (#${activeOrderId.slice(0, 8)})`
                        : activeOrderStatus === "cancelled" ? `Order cancelled (#${activeOrderId.slice(0, 8)})`
                      : activeOrderStatus === "pending_approval" ? `Awaiting payment (#${activeOrderId.slice(0, 8)})`
                        : `Order in Progress (#${activeOrderId.slice(0, 8)})`}
                    </p>
                    {activeOrderStatus && (
                      <span className="rounded-full bg-emerald-200 px-2 py-0.5 text-[10px] font-bold text-emerald-800 capitalize">
                        {activeOrderStatus.replace("_", " ")}
                      </span>
                    )}
                  </div>
                  <p className="mt-0.5 text-xs text-emerald-800">
                    {activeOrderStatus === "served"
                      ? "Your order has been served, enjoy your meal, if you need to order more, please do it from below."
                      : activeOrderStatus === "pending_approval" ? "Complete payment or wait for staff to confirm your cash payment."
                      : activeOrderStatus === "cancelled" ? "This order was cancelled. Please contact staff for help."
                      : activeOrderStatus === "ready" ? "Your order is ready to serve."
                      : activeOrderStatus === "preparing" ? "The kitchen is preparing your food."
                      : activeOrderStatus === "received" ? "The kitchen has received your order."
                      : "Open your order for the latest update."}
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={() => goTo("tracker")}
                className="shrink-0 inline-flex items-center justify-center rounded-xl bg-emerald-800 px-4 py-2 text-xs font-bold text-white shadow-xs hover:bg-emerald-900 transition"
              >
                {activeOrderStatus === "served"
                  ? "View Order Details →"
                  : "Track Live Progress →"}
              </button>
            </div>
          </aside>
        )}

        {screen === "menu" && (
          <section id="menu" className="sd-menu">
            <div className="sd-menu-top">
              <h2 className="sd-section-title">Explore the menu</h2>
              <span className="sd-quiet">{visibleItems.length} {visibleItems.length === 1 ? "item" : "items"}</span>
            </div>
            <div className="sd-filters" role="group" aria-label="Menu categories">
              <button type="button" className="sd-filter" aria-pressed={selectedCategory === "all"} onClick={() => setSelectedCategory("all")}>All items</button>
              {sortedCategories.map(category => (
                <button key={category.id} type="button" className="sd-filter" aria-pressed={selectedCategory === category.id} onClick={() => setSelectedCategory(category.id)}>{category.name}</button>
              ))}
            </div>
            {visibleItems.length ? (
              <div className="sd-grid">
                {visibleItems.map(item => {
                  const presentation = menuPresentation(item.name, item.description, demoMenu);
                  return (
                    <article className="sd-card" key={item.id}>
                      {presentation.image && <div aria-hidden="true" className="sd-dish-photo" style={{ backgroundImage: `url(${presentation.image})` }} />}
                      <div className="sd-card-detail">
                        <h3>{item.name}</h3>
                        {presentation.description && <p className="sd-description">{presentation.description}</p>}
                        {!item.is_available && <p className="mt-2 text-xs font-semibold text-red-600">Currently unavailable</p>}
                        {itemOptions(item)}
                        <div className="sd-card-bottom">
                          <p className="sd-price">{formatPrice(item.price + options.filter(option => option.menu_item_id === item.id && selections[item.id]?.includes(option.id)).reduce((total, option) => total + option.price, 0))}</p>
                          {quantityControls(item)}
                        </div>
                      </div>
                    </article>
                  );
                })}
              </div>
            ) : <div className="sd-card p-8 text-center">No menu items in this category.</div>}
          </section>
        )}

        {/* CART */}
        {screen === "cart" && (
          <section>
            <button
              type="button"
              onClick={() => goTo("menu")}
              className="mb-5 text-sm text-gray-600"
            >
              ← Back to menu
            </button>

            <h2 className="mb-5 text-xl font-bold">
              Your Cart
            </h2>

            {cartItems.length === 0 ? (
              <div className="rounded-xl border bg-white p-8 text-center">
                <p>Your cart is empty.</p>

                <button
                  type="button"
                  onClick={() => goTo("menu")}
                  className="mt-4 rounded-lg bg-black px-5 py-3 text-sm text-white"
                >
                  Browse Menu
                </button>
              </div>
            ) : (
              <div className="space-y-3">
                {cartItems.map((item) => (
                  <article
                    key={item.id}
                    className="rounded-xl border bg-white p-4"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div>
                        <h3 className="font-semibold">
                          {item.name}
                        </h3>

                        <p className="mt-1 text-sm text-gray-600">
                          {formatPrice(item.price)} each
                        </p>

                        {item.selected.length > 0 && <p className="mt-1 text-sm">{item.selected.map(option => option.label).join(", ")}</p>}
                        {!item.is_available && (
                          <p className="mt-2 text-sm font-semibold text-red-600">
                            Out of Stock — remove this item
                          </p>
                        )}
                      </div>

                      <button
                        type="button"
                        onClick={() => removeItem(item.id)}
                        className="text-sm text-red-600"
                      >
                        Remove
                      </button>
                    </div>

                    <div className="mt-4 flex items-center justify-between">
                      {quantityControls(item)}

                      <p className="font-semibold">
                        {formatPrice(
                          item.price * item.quantity
                        )}
                      </p>
                    </div>
                  </article>
                ))}

                <div className="rounded-xl border bg-white p-4">
                  <div className="flex justify-between font-bold">
                    <span>Subtotal</span>
                    <span>{formatPrice(subtotal)}</span>
                  </div>

                  <p className="mt-2 text-xs text-gray-500">
                    Taxes and service charges are not
                    included in this demo.
                  </p>
                </div>
              </div>
            )}
          </section>
        )}

        {/* CHECKOUT */}
        {screen === "checkout" && (
          <section>
            <button
              type="button"
              onClick={() => goTo("cart")}
              className="mb-5 text-sm text-gray-600"
            >
              ← Back to cart
            </button>

            <h2 className="mb-5 text-xl font-bold">
              Review Your Order
            </h2>

            <div className="rounded-xl border bg-white p-4">
              <div className="space-y-3">
                {cartItems.map((item) => (
                  <div
                    key={item.id}
                    className="flex justify-between gap-3 text-sm"
                  >
                    <span>
                      {item.name} × {item.quantity}
                      {item.selected.length > 0 && <small className="block text-gray-600">{item.selected.map(option => option.label).join(", ")}</small>}
                    </span>

                    <span>
                      {formatPrice(
                        item.price * item.quantity
                      )}
                    </span>
                  </div>
                ))}
              </div>

              <div className="mt-4 flex justify-between border-t pt-4 font-bold">
                <span>Subtotal</span>
                <span>{formatPrice(subtotal)}</span>
              </div>

              <p className="mt-2 text-xs text-gray-500">
                Taxes and service charges are not
                included in this demo.
              </p>
            </div>

            <div className="mt-4 rounded-xl border bg-white p-4">
              <label
                htmlFor="instructions"
                className="font-semibold"
              >
                Special Instructions
              </label>

              <textarea
                id="instructions"
                value={instructions}
                onChange={(event) => {
                  setInstructions(event.target.value);
                  setIdempotencyKey(null);
                }}
                maxLength={500}
                placeholder="e.g. Less spicy, no onions..."
                className="mt-3 min-h-24 w-full rounded-lg border border-gray-300 p-3 text-sm"
              />

              <p className="mt-1 text-right text-xs text-gray-500">
                {instructions.length}/500
              </p>
            </div>

            <div className="mt-4 rounded-lg bg-blue-50 p-3 text-sm text-blue-900">
              Your order will be confirmed and sent to the kitchen
only after completing the payment step.
            </div>

            {unavailableItems.length > 0 && (
              <div className="mt-3 rounded-lg bg-red-50 p-3 text-sm text-red-700">
                Some items are out of stock.
                Remove them before placing your order.
              </div>
            )}

            {!qrId && (
              <div className="mt-3 rounded-lg bg-amber-50 p-3 text-sm text-amber-800">
                Scan your table QR code to place an order.
              </div>
            )}
          </section>
        )}

        {/* SUCCESS SCREEN */}
        {screen === "success" && orderResult && (
          <section className="rounded-xl border bg-white p-6 text-center shadow-sm">
            <div className="text-4xl">✓</div>

            <h2 className="mt-4 text-2xl font-bold">
              Order Placed!
            </h2>

            <p className="mt-3 text-gray-600">
              {orderResult.status === "pending_approval"
                ? "Complete payment or wait for cash approval before the kitchen receives your order."
                : "Open your order for the latest update."}
            </p>

            <div className="mt-6 rounded-lg bg-gray-50 p-4 text-left">
              <p className="text-xs text-gray-500">
                Order Reference
              </p>

              <p className="mt-1 break-all text-sm font-semibold">
                {orderResult.orderId}
              </p>

              <p className="mt-4 text-xs text-gray-500">
                Total
              </p>

              <p className="mt-1 font-bold">
                {formatPrice(orderResult.total)}
              </p>

              <p className="mt-4 text-xs text-gray-500">
                Status
              </p>

              <p className="mt-1 font-semibold capitalize">
                {orderResult.status.replaceAll("_", " ")}
              </p>
            </div>

            <button
              type="button"
              onClick={() => {
                if (activeOrderId) {
                  goTo("tracker");
                } else {
                  goTo("menu");
                }
              }}
              className="mt-6 w-full rounded-xl bg-black py-3.5 text-center text-sm font-bold text-white shadow-xs hover:bg-gray-800 transition"
            >
              Track Live Order Progress →
            </button>

            <button
              type="button"
              onClick={() => {
                setOrderResult(null);
                goTo("menu");
              }}
              className="mt-3 w-full rounded-xl border border-gray-300 bg-white py-3 text-center text-sm font-semibold text-gray-700 hover:bg-gray-50 transition"
            >
              Back to Menu
            </button>
          </section>
        )}

        {/* Error message */}
        {error && (
          <div
            role="alert"
            className="mt-4 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700"
          >
            {error}
          </div>
        )}
      </div>

      {/* STICKY CART / CHECKOUT BAR */}
      {screen !== "success" && (
        <div className="fixed inset-x-0 bottom-0 z-20 border-t border-gray-200 bg-white px-4 py-3 shadow-lg">
          <div className="mx-auto flex max-w-3xl items-center justify-between gap-4">
            <div>
              <p className="text-sm font-semibold">
                {totalQuantity}{" "}
                {totalQuantity === 1 ? "item" : "items"}
              </p>

              <p className="text-sm text-gray-700">
                {formatPrice(subtotal)}
              </p>
            </div>

            {screen === "menu" && (
              <button
                type="button"
                disabled={totalQuantity === 0}
                onClick={() => goTo("cart")}
                className="rounded-lg bg-black px-5 py-3 text-sm font-semibold text-white disabled:bg-gray-400"
              >
                View Cart →
              </button>
            )}

            {screen === "cart" && (
              <button
                type="button"
                disabled={
                  totalQuantity === 0 ||
                  unavailableItems.length > 0
                }
                onClick={() => goTo("checkout")}
                className="rounded-lg bg-black px-5 py-3 text-sm font-semibold text-white disabled:bg-gray-400"
              >
                Checkout →
              </button>
            )}

            {screen === "checkout" && (
              <button
                type="button"
                disabled={
                  submitting ||
                  !qrId ||
                  totalQuantity === 0 ||
                  unavailableItems.length > 0
                }
                onClick={() => void placeOrder()}
                className="rounded-lg bg-black px-5 py-3 text-sm font-semibold text-white disabled:bg-gray-400"
              >
                {submitting
                  ? "Placing Order..."
                  : "Continue to Payment"}
              </button>
            )}
          </div>
        </div>
      )}
      {screen === "menu" && <footer className="sd-wrap sd-footer"><span className="sd-brand">SmartDine</span><a className="sd-quiet" href="/staff/login">Staff sign in</a></footer>}
    </main>
  );
}
