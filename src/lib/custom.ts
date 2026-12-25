import { useCallback, useEffect, useState } from "react";

const KEY = "t2w.custom-languages";

const load = (): string[] => {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(saved)
      ? saved.filter((name): name is string => typeof name === "string")
      : [];
  } catch {
    return [];
  }
};

/** Custom target languages typed by the user, kept in localStorage so they survive restarts. */
export function useCustomLanguages() {
  const [custom, setCustom] = useState<string[]>(load);

  // 持久化放在 effect 而非 setState 的 updater 里：updater 必须是纯函数（StrictMode
  // 下会双调用），副作用一律放到 commit 之后。
  useEffect(() => {
    localStorage.setItem(KEY, JSON.stringify(custom));
  }, [custom]);

  const add = useCallback((name: string) => {
    setCustom((prev) => (prev.includes(name) ? prev : [...prev, name]));
  }, []);
  const remove = useCallback((name: string) => {
    setCustom((prev) => prev.filter((n) => n !== name));
  }, []);

  return { custom, add, remove };
}
