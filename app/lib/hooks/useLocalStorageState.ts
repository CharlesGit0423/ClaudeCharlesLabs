"use client";

import { useCallback, useMemo, useSyncExternalStore } from "react";

const listeners = new Map<string, Set<() => void>>();

function emit(key: string) {
  listeners.get(key)?.forEach((l) => l());
}

function subscribe(key: string) {
  return (callback: () => void) => {
    if (!listeners.has(key)) listeners.set(key, new Set());
    const set = listeners.get(key)!;
    set.add(callback);
    return () => set.delete(callback);
  };
}

/**
 * JSON value persisted to localStorage, read via useSyncExternalStore so the
 * external-store read never needs a setState-in-effect on mount: the server
 * and the pre-hydration client render both use `fallback`, then hydration
 * swaps in the real stored value in the same pass React expects for
 * external stores.
 */
export function useLocalStorageState<T>(key: string, fallback: T) {
  const fallbackJson = useMemo(() => JSON.stringify(fallback), [fallback]);

  const getSnapshot = useCallback(() => {
    try {
      return localStorage.getItem(key) ?? fallbackJson;
    } catch {
      return fallbackJson;
    }
  }, [key, fallbackJson]);

  const getServerSnapshot = useCallback(() => fallbackJson, [fallbackJson]);

  const raw = useSyncExternalStore(subscribe(key), getSnapshot, getServerSnapshot);

  const value = useMemo(() => {
    try {
      return JSON.parse(raw) as T;
    } catch {
      return fallback;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [raw]);

  const setValue = useCallback(
    (next: T) => {
      try {
        localStorage.setItem(key, JSON.stringify(next));
      } catch {
        // storage unavailable (private browsing, quota) — state stays in-memory only
      }
      emit(key);
    },
    [key]
  );

  return [value, setValue] as const;
}
