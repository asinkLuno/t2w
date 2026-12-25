import { useCallback, useEffect, useRef, useState } from "react";

const PREFIX = "t2w.";
// 流式输出逐 token 更新、输入逐键更新——落盘做尾随防抖，避免高频写 localStorage。
const WRITE_DELAY_MS = 250;

/** State that survives restarts, kept in localStorage as a plain string. */
export function usePersistedState(key: string, initial: string) {
  const [value, setValue] = useState<string>(() => {
    try {
      return localStorage.getItem(PREFIX + key) ?? initial;
    } catch {
      return initial;
    }
  });

  const pending = useRef<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const flush = useCallback(() => {
    if (timer.current !== null) {
      clearTimeout(timer.current);
      timer.current = null;
    }
    if (pending.current !== null) {
      try {
        localStorage.setItem(PREFIX + key, pending.current);
      } catch {
        // Storage full or unavailable — the state still worked for this session.
      }
      pending.current = null;
    }
  }, [key]);

  const set = useCallback(
    (next: string | ((prev: string) => string)) => {
      setValue((prev) => {
        const value = typeof next === "function" ? next(prev) : next;
        pending.current = value;
        if (timer.current !== null) clearTimeout(timer.current);
        timer.current = setTimeout(flush, WRITE_DELAY_MS);
        return value;
      });
    },
    [flush],
  );

  // 卸载时把没来得及落盘的最后一次更新写掉。
  useEffect(() => flush, [flush]);

  return [value, set] as const;
}
