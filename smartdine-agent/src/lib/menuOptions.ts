import "server-only";
import { db } from "./db";

export async function menuOptions(itemIds: string[]) {
  if (!itemIds.length) return [];
  const { data, error } = await db().from("agent_menu_item_options").select("id,menu_item_id,label,kind,price")
    .in("menu_item_id", itemIds).order("label");
  if (error && !["PGRST205", "42P01"].includes(error.code)) throw error;
  return (data ?? []).map(option => ({ ...option, price: Number(option.price) }));
}

export async function resolveOptions(itemId: string, requested: unknown, offeredOptions?: Awaited<ReturnType<typeof menuOptions>>) {
  if (!Array.isArray(requested) || requested.length > 8 ||
    requested.some(label => typeof label !== "string" || !label.trim())) return null;
  const offered = offeredOptions ?? await menuOptions([itemId]);
  const selected = [];
  for (const label of new Set<string>(requested.map(label => label.trim().toLowerCase()))) {
    const match = offered.find(option => option.menu_item_id === itemId && option.label.toLowerCase() === label);
    if (!match) return null;
    selected.push({ id: match.id, label: match.label, price: match.price });
  }
  if (selected.some(o => o.label.toLowerCase() === "no cheese") && selected.some(o => o.label.toLowerCase() === "extra cheese")) return null;
  return selected.sort((a, b) => a.id.localeCompare(b.id));
}
