export const activitySections = [
  "orders", "calls", "stock", "analytics", "payments", "menu",
  "exceptions", "reconciliation", "support", "receipts", "qr",
] as const;

export type ActivitySection = typeof activitySections[number];
export type ActivityCounts = Partial<Record<ActivitySection, number>>;
export type ActivityReadTimes = Partial<Record<ActivitySection, string>>;
