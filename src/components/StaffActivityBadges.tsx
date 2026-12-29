"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { ActivityCounts, ActivityReadTimes, ActivitySection } from "@/lib/staffActivitySections";

type ActivitySnapshot = { counts: ActivityCounts; asOf?: string; available: boolean };

function readTimes(key: string): ActivityReadTimes {
  try {
    return JSON.parse(localStorage.getItem(key) ?? "{}") ?? {};
  } catch {
    return {};
  }
}

export function useStaffActivity(token: string | undefined, userId: string | undefined, active: ActivitySection) {
  const [counts, setCounts] = useState<ActivityCounts>({});
  const [available, setAvailable] = useState<boolean | null>(null);
  const asOf = useRef<string>(undefined);
  const seen = useRef<ActivityReadTimes>({});
  const key = userId && `smartdine-staff-activity:${userId}`;

  const markRead = useCallback((section: ActivitySection) => {
    if (!key || !asOf.current) return;
    seen.current = { ...readTimes(key), ...seen.current, [section]: asOf.current };
    try {
      localStorage.setItem(key, JSON.stringify(seen.current));
    } catch {
      // In-memory read state still works for this visit.
    }
    setCounts(previous => ({ ...previous, [section]: 0 }));
  }, [key]);

  useEffect(() => {
    asOf.current = undefined;
    seen.current = key ? readTimes(key) : {};
  }, [key]);

  useEffect(() => {
    if (!key || !token) return;
    const controller = new AbortController();
    let refreshing = false;

    async function refresh() {
      if (refreshing || document.visibilityState !== "visible") return;
      refreshing = true;
      try {
        const params = new URLSearchParams({ ...seen.current, ...readTimes(key!) });
        const response = await fetch(`/api/staff/activity?${params}`, {
          headers: { Authorization: `Bearer ${token}` },
          cache: "no-store", signal: controller.signal,
        });
        if (!response.ok) return;
        const snapshot: ActivitySnapshot = await response.json();
        if (controller.signal.aborted) return;
        asOf.current = snapshot.asOf;
        setAvailable(snapshot.available);
        setCounts(snapshot.counts);
        markRead(active);
      } catch {
        // Keep the last counts during a temporary connection failure.
      } finally {
        refreshing = false;
      }
    }

    markRead(active);
    void refresh();
    const timer = window.setInterval(() => void refresh(), 5000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [key, token, active, markRead]);

  return { counts, available, markRead };
}

export function ActivityBadge({ count }: { count: number }) {
  return <span
    className={`ml-2 inline-flex min-w-5 items-center justify-center rounded-full px-1.5 py-0.5 text-xs font-semibold ${count ? "bg-amber-200 text-amber-950" : "bg-gray-100 text-gray-600"}`}
    aria-label={`${count} unread updates`}
  >{count > 99 ? "99+" : count}</span>;
}
