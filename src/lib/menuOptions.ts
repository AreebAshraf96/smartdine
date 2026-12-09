import { supabase } from "@/lib/supabase";

export type MenuOption = { id: string; menu_item_id: string; label: string; kind: "extra" | "remove"; price: number };

export async function loadMenuOptions(itemIds: string[]): Promise<MenuOption[]> {
  if (!itemIds.length) return [];
  const { data, error } = await supabase.from("menu_item_options")
    .select("id,menu_item_id,label,kind,price").in("menu_item_id", itemIds).order("label");
  if (error && !["42P01", "PGRST205"].includes(error.code)) throw error;
  return (data ?? []).map(option => ({ ...option, price: Number(option.price) }));
}
