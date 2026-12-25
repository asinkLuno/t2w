import { useCallback, useState } from "react";
import type { Language } from "@/lib/languages";

const KEY = "t2w.favorite-languages";

const load = (): Set<Language> => {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return new Set(
      Array.isArray(saved)
        ? saved.filter((name): name is Language => typeof name === "string")
        : [],
    );
  } catch {
    return new Set();
  }
};

/** Favorite target languages, kept in localStorage so they survive restarts. */
export function useFavorites() {
  const [favorites, setFavorites] = useState<Set<Language>>(load);

  const toggle = useCallback((lang: Language) => {
    setFavorites((prev) => {
      const next = new Set(prev);
      if (next.has(lang)) {
        next.delete(lang);
      } else {
        next.add(lang);
      }
      localStorage.setItem(KEY, JSON.stringify([...next]));
      return next;
    });
  }, []);

  return { favorites, toggle };
}
