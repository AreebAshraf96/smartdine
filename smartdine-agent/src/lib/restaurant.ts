import "server-only";

import { db } from "./db";

export type Restaurant = {
  id: string;
  name: string;
  description: string | null;
  instructions: string | null;
  currency: string;
  isActive: boolean;
  deliveryFee: number;
  managerPhone: string | null;
  bankDetails: BankDetails | null;
  chat: {
    location: string | null;
    hours: string | null;
    offers: string | null;
    delivery: boolean;
    pickup: boolean;
    dineIn: boolean;
  };
};

export type BankDetails = {
  accountTitle: string;
  accountNumber: string;
  bankName: string;
};

const RESTAURANT_COLUMNS =
  "id,name,description,instructions,currency,is_active,delivery_fee,manager_phone,bank_title,bank_account,bank_name,chat_location,chat_hours,chat_offers,chat_delivery_enabled,chat_pickup_enabled,chat_dine_in_enabled";

function nonEmpty(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/**
 * Loads a restaurant's configuration. Payment details come only from the
 * database; there are deliberately no hardcoded fallbacks, so a misconfigured
 * restaurant can never direct customers to pay someone else.
 */
export async function getRestaurant(tenantId: string): Promise<Restaurant> {
  const { data, error } = await db()
    .from("agent_restaurants")
    .select(RESTAURANT_COLUMNS)
    .eq("id", tenantId)
    .maybeSingle();

  if (error) {
    throw new Error(`Restaurant lookup failed: ${error.message}`);
  }
  if (!data) {
    throw new Error(`No restaurant found for id ${tenantId}`);
  }

  const accountTitle = nonEmpty(data.bank_title);
  const accountNumber = nonEmpty(data.bank_account);
  const bankName = nonEmpty(data.bank_name);
  const deliveryFee = Number(data.delivery_fee);

  if (!Number.isFinite(deliveryFee) || deliveryFee < 0) {
    throw new Error(`Restaurant ${tenantId} has an invalid delivery fee`);
  }

  return {
    id: data.id,
    name: data.name,
    description: nonEmpty(data.description),
    instructions: nonEmpty(data.instructions),
    currency: nonEmpty(data.currency) ?? "PKR",
    isActive: data.is_active === true,
    deliveryFee,
    managerPhone: nonEmpty(data.manager_phone),
    chat: {
      location: nonEmpty(data.chat_location),
      hours: nonEmpty(data.chat_hours),
      offers: nonEmpty(data.chat_offers),
      delivery: data.chat_delivery_enabled,
      pickup: data.chat_pickup_enabled,
      dineIn: data.chat_dine_in_enabled,
    },
    bankDetails:
      accountTitle && accountNumber && bankName
        ? { accountTitle, accountNumber, bankName }
        : null,
  };
}

/** Looks up only the manager's WhatsApp number, e.g. for webhook alerts. */
export async function getManagerPhone(tenantId: string): Promise<string | null> {
  const { data, error } = await db()
    .from("agent_restaurants")
    .select("manager_phone")
    .eq("id", tenantId)
    .maybeSingle();

  if (error) {
    throw new Error(`Manager phone lookup failed: ${error.message}`);
  }
  return nonEmpty(data?.manager_phone);
}
