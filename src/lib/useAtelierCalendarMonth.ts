"use client";

import { useEffect, useState } from "react";
import type { CalendarDay, CalendarMonth, CalendarThresholds } from "./atelierCalendar";

type CalendarData = { days: CalendarDay[]; thresholds: CalendarThresholds };
type Result = { key: string; data: CalendarData; error?: never } | { key: string; data?: never; error: string };

export function useAtelierCalendarMonth({ year, month }: CalendarMonth) {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<Result>();
  const query = `year=${year}&month=${month}`;
  const key = `${query}:${attempt}`;
  useEffect(() => {
    const request = new AbortController();
    fetch(`/api/atelier/calendar?${query}`, { cache: "no-store", signal: request.signal })
      .then(async response => {
        const body = await response.json();
        if (!response.ok || !body.success) throw new Error(body.error || "دریافت تقویم ممکن نشد.");
        if (!request.signal.aborted) setResult({ key, data: body.calendar });
      })
      .catch(error => {
        if (!request.signal.aborted) {
          setResult({ key, error: error instanceof Error ? error.message : "دریافت تقویم ممکن نشد." });
        }
      });
    return () => request.abort();
  }, [key, query]);
  const current = result?.key === key ? result : undefined;
  return { data: current?.data, error: current?.error, retry: () => setAttempt(value => value + 1) };
}
