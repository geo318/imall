import { cartItems, carts, db, inventoryLedger, orderItems, orders, variants } from "@repo/db";
import { and, eq, inArray, sql } from "drizzle-orm";
import { getAvailableStockMap, INVENTORY_REASONS } from "../context";

// A multi-shop cart has one order per shop under the same bank order code, so bank status
// changes apply to all of them, but never re-open or cancel an already completed order.
export const ordersForCode = (orderCode: string, patch: { status?: string | null }) =>
  patch.status
    ? and(
        eq(orders.installmentOrderCode, orderCode),
        sql`${orders.status} is distinct from 'completed'`,
      )
    : eq(orders.installmentOrderCode, orderCode);

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

// Snapshot items keep their agreed qty and unit price; tenant/currency come from the variant.
async function snapshotItemRows(
  tx: Tx,
  snapshot: NonNullable<CompleteCartCheckoutOptions["items"]>,
) {
  const found = await tx
    .select({
      id: variants.id,
      tenantId: variants.tenantId,
      currency: variants.currency,
      productId: variants.productId,
    })
    .from(variants)
    .where(
      inArray(
        variants.id,
        snapshot.map((item) => item.variantId),
      ),
    );
  const byId = new Map(found.map((variant) => [variant.id, variant]));
  return snapshot.map((item) => {
    const variant = byId.get(item.variantId);
    if (!variant) throw new Response(`Variant ${item.variantId} no longer exists`, { status: 409 });
    return {
      variantId: item.variantId,
      tenantId: variant.tenantId,
      qty: item.qty,
      price: item.unitPrice,
      currency: variant.currency,
      productId: variant.productId,
    };
  });
}

export type CheckoutResult = {
  orders: Array<{
    orderId: string;
    tenantId: string;
    total: number;
    currency: string;
  }>;
};

type CompleteCartCheckoutOptions = {
  paymentMethod?: string;
  manualSale?: boolean;
  manualSaleComment?: string | null;
  orderStatus?: string;
  installmentOrderCode?: string | null;
  installmentStatusId?: number | null;
  installmentStatusName?: string | null;
  installmentFlowStage?: string | null;
  // Order exactly these items instead of the cart's current contents, e.g. the basket a
  // bank approved (the cart may have changed after the application was opened).
  items?: Array<{ variantId: string; qty: number; unitPrice: string }>;
  // Skip the stock check: used when a bank has already approved payment, so the order
  // must exist even if stock ran out; the seller resolves it at "Confirm stock".
  allowOversell?: boolean;
};

export async function completeCartCheckout(
  cartId: string,
  authUserId: string | null,
  options: CompleteCartCheckoutOptions = {},
): Promise<CheckoutResult> {
  return db.transaction(async (tx) => {
    // Lock the cart row for the transaction's duration. Concurrent checkout
    // calls block here; when they resume they see status "completed" and
    // throw 409 — preventing double orders without extra idempotency logic.
    const [cart] = await tx
      .select({ id: carts.id, status: carts.status, userId: carts.userId })
      .from(carts)
      .where(eq(carts.id, cartId))
      .for("update");

    if (!cart) {
      throw new Response("Cart not found", { status: 404 });
    }

    const cartUserId = cart.userId;
    if (cartUserId && authUserId !== cartUserId) {
      throw new Response("Forbidden: You don't have access to this cart", { status: 403 });
    }

    if (cart.status !== "open") {
      throw new Response("Cart is not open", { status: 409 });
    }

    // Fetch items (cart row already locked above)
    const snapshot = options.items;
    const itemRows = snapshot
      ? await snapshotItemRows(tx, snapshot)
      : await tx
          .select({
            variantId: cartItems.variantId,
            tenantId: cartItems.tenantId,
            qty: cartItems.qty,
            price: variants.price,
            currency: variants.currency,
            productId: variants.productId,
          })
          .from(cartItems)
          .innerJoin(variants, eq(cartItems.variantId, variants.id))
          .where(eq(cartItems.cartId, cartId));

    const items = itemRows.filter(
      (
        row,
      ): row is (typeof itemRows)[number] & {
        variantId: string;
        tenantId: string;
        qty: number;
        price: string;
      } => Boolean(row.variantId && row.tenantId && row.qty !== null && row.price !== null),
    );
    if (items.length === 0) {
      throw new Response("Cart is empty", { status: 400 });
    }

    // Check stock for each item (using batched lookups per tenant)
    const variantIdsByTenant = new Map<string, Set<string>>();
    for (const item of items) {
      if (!item.variantId || !item.tenantId) continue;
      const tenantVariants = variantIdsByTenant.get(item.tenantId) ?? new Set<string>();
      tenantVariants.add(item.variantId);
      variantIdsByTenant.set(item.tenantId, tenantVariants);
    }

    const stockByTenant = new Map<string, Map<string, number>>();
    await Promise.all(
      Array.from(variantIdsByTenant.entries()).map(async ([tenantId, variantIds]) => {
        stockByTenant.set(tenantId, await getAvailableStockMap(tenantId, Array.from(variantIds)));
      }),
    );

    for (const item of items) {
      const available = stockByTenant.get(item.tenantId)?.get(item.variantId) ?? 0;
      if (available < (item.qty ?? 0) && !options.allowOversell) {
        throw new Response("Insufficient stock", { status: 409 });
      }
    }

    // Group items by tenant for creating separate orders
    const itemsByTenant = new Map<string, typeof items>();
    for (const item of items) {
      const tenantItems = itemsByTenant.get(item.tenantId) ?? [];
      tenantItems.push(item);
      itemsByTenant.set(item.tenantId, tenantItems);
    }

    // Create orders for each tenant
    const createdOrders = [];
    for (const [tenantId, tenantItems] of itemsByTenant.entries()) {
      const currency = tenantItems[0]?.currency ?? "USD";
      const total = tenantItems.reduce((sum, item) => {
        const priceNumber = Number(item.price ?? 0);
        return sum + priceNumber * (item.qty ?? 0);
      }, 0);

      const [order] = await tx
        .insert(orders)
        .values({
          id: crypto.randomUUID(),
          tenantId,
          userId: cartUserId ?? authUserId ?? null,
          status: options.orderStatus ?? "pending",
          paymentMethod: options.paymentMethod ?? "card",
          manualSale: options.manualSale ?? false,
          manualSaleComment: options.manualSaleComment?.trim() || null,
          installmentOrderCode: options.installmentOrderCode?.trim() || null,
          installmentStatusId: options.installmentStatusId ?? null,
          installmentStatusName: options.installmentStatusName ?? null,
          installmentFlowStage: options.installmentFlowStage ?? null,
          total: String(total),
          currency,
        })
        .returning({ id: orders.id });
      if (!order) {
        throw new Response("Order creation failed", { status: 500 });
      }

      await tx.insert(orderItems).values(
        tenantItems.map((item) => ({
          id: crypto.randomUUID(),
          tenantId,
          orderId: order.id,
          variantId: item.variantId,
          qty: item.qty,
          unitPrice: item.price,
        })),
      );
      await tx.insert(inventoryLedger).values(
        tenantItems.map((item) => ({
          id: crypto.randomUUID(),
          tenantId,
          variantId: item.variantId,
          delta: -Math.abs(item.qty),
          reason: INVENTORY_REASONS.SALE,
          refType: "order",
          refId: order.id,
        })),
      );

      createdOrders.push({ orderId: order.id, tenantId, total, currency });
    }

    // Mark cart as completed
    await tx
      .update(carts)
      .set({ status: "completed", updatedAt: new Date() })
      .where(eq(carts.id, cartId));

    return { orders: createdOrders };
  });
}
