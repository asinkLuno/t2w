import { StarIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { LANGUAGES, type Language } from "@/lib/languages";

/** All languages as toggle chips: tap to favorite, tap again to unfavorite. */
export function FavoriteLanguages({
  favorites,
  toggle,
}: {
  favorites: Set<Language>;
  toggle: (lang: Language) => void;
}) {
  return (
    <section className="border-b px-4 py-4">
      <h2 className="text-sm font-medium">收藏语言</h2>
      <p className="mb-3 mt-1 text-xs text-muted-foreground">
        点亮的语言会排在「译成」列表的最前面。
      </p>
      <div className="flex flex-wrap gap-2">
        {LANGUAGES.map(([name, chinese]) => {
          const active = favorites.has(name);
          return (
            <button
              key={name}
              type="button"
              aria-pressed={active}
              onClick={() => toggle(name)}
              className={cn(
                "flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-sm transition-colors",
                active
                  ? "border-foreground bg-secondary text-secondary-foreground"
                  : "border-input text-muted-foreground",
              )}
            >
              <StarIcon
                className={cn("size-3.5", active && "fill-current")}
              />
              {chinese}
            </button>
          );
        })}
      </div>
    </section>
  );
}
