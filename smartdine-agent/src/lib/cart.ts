import "server-only";

import { db } from "./db";
import type { Draft, DraftLine } from "@/types";

export const MAX_UNITS_PER_ITEM = 10;
export const MAX_UNITS_PER_ORDER = 50;

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type MenuItem = {
  id: string;
  name: string;
  price: number;
  is_available: boolean;
};

/** Rounds to 2 decimal places so totals never show floating-point noise. */
export function roundMoney(amount: number): number {
  return Math.round(amount * 100) / 100;
}

export function cartSubtotal(items: DraftLine[]): number {
  return roundMoney(
    items.reduce((sum, item) => sum + item.unit_price * item.quantity, 0)
  );
}

export function cartQuantity(items: DraftLine[]): number {
  return items.reduce((sum, item) => sum + item.quantity, 0);
}

export async function getDraft(conversationId: string): Promise<Draft> {
  const { data, error } = await db()
    .from("agent_drafts")
    .select("items, status")
    .eq("conversation_id", conversationId)
    .maybeSingle();

  if (error) {
    throw new Error(`Draft lookup failed: ${error.message}`);
  }

  return {
    items: (data?.items as DraftLine[] | undefined) ?? [],
    status: data?.status === "on_hold" ? "on_hold" : "draft",
  };
}

export async function saveDraft(conversationId: string, draft: Draft) {
  const { error } = await db()
    .from("agent_drafts")
    .upsert({
      conversation_id: conversationId,
      items: draft.items,
      status: draft.status,
      updated_at: new Date().toISOString(),
    });

  if (error) {
    throw new Error(`Draft update failed: ${error.message}`);
  }
}

/**
 * Finds a cart line by menu item UUID or by (partial) dish name, since the
 * model sometimes passes a name or slug instead of the ID.
 */
export function findDraftItem(
  draft: Draft,
  idOrName: string
): DraftLine | undefined {
  const id = idOrName.trim().toLowerCase();
  const name = id.replace(/_/g, " ");

  return draft.items.find((item) => {
    const itemName = item.name.toLowerCase();
    return (
      item.menu_item_id.toLowerCase() === id ||
      itemName === name ||
      itemName.includes(name) ||
      name.includes(itemName)
    );
  });
}

/**
 * Resolves a menu item by UUID or by dish name. Name matching avoids sending
 * non-UUID strings to a uuid column, which Postgres rejects (error 22P02).
 */
export async function lookupMenuItem(
  tenantId: string,
  idOrName: string
): Promise<MenuItem | null> {
  const value = idOrName.trim();
  const query = db()
    .from("agent_menu_items")
    .select("id, name, price, is_available")
    .eq("restaurant_id", tenantId);

  const { data, error } = UUID_PATTERN.test(value)
    ? await query.eq("id", value).limit(1)
    : await query.ilike("name", `%${escapeLikePattern(value.replace(/_/g, " "))}%`).limit(1);

  if (error) {
    throw new Error(`Menu item lookup failed: ${error.message}`);
  }

  const row = data?.[0];
  return row
    ? {
        id: row.id,
        name: row.name,
        price: Number(row.price),
        is_available: row.is_available === true,
      }
    : null;
}

/** Escapes LIKE wildcards so a dish name is matched literally. */
function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, (char) => `\\${char}`);
}
