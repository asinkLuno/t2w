import { useEffect, useRef, useState } from "react";
import { StarIcon } from "lucide-react";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Toaster } from "@/components/ui/sonner";
import { ModelBar } from "@/components/ModelBar";
import { PhotoPane } from "@/components/PhotoPane";
import { TranslatePane } from "@/components/TranslatePane";
import { cn } from "@/lib/utils";
import { LANGUAGES, type Language } from "@/lib/languages";
import { useFavorites } from "@/lib/favorites";
import { useModel } from "@/lib/model";

const LONG_PRESS_MS = 500;
const LONG_PRESS_SLOP = 10;

/**
 * One language row. Mouse/pen: hover reveals a star you can click to favorite.
 * Touch: long-press toggles the favorite; a plain tap selects the language.
 */
function LanguageOption({
  name,
  chinese,
  favorited,
  onToggle,
  onLongPress,
}: {
  name: Language;
  chinese: string;
  favorited: boolean;
  onToggle: (lang: Language) => void;
  onLongPress: () => void;
}) {
  const pressTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longPressed = useRef(false);
  const pressStart = useRef({ x: 0, y: 0 });
  const starPointer = useRef("mouse");

  useEffect(
    () => () => {
      if (pressTimer.current !== null) clearTimeout(pressTimer.current);
    },
    [],
  );

  const clearPressTimer = () => {
    if (pressTimer.current !== null) {
      clearTimeout(pressTimer.current);
      pressTimer.current = null;
    }
  };

  const star = (
    <span
      role="button"
      aria-label={favorited ? `取消收藏${chinese}` : `收藏${chinese}`}
      title={favorited ? "取消收藏" : "收藏"}
      className={cn(
        "pointer-events-auto ml-auto mr-3 flex transition-opacity duration-150",
        favorited
          ? "opacity-100"
          : "opacity-0 group-hover/item:opacity-100 group-focus/item:opacity-100",
      )}
      onPointerDown={(e) => {
        starPointer.current = e.pointerType;
        // Mouse/pen: keep the row from selecting. Touch falls through so the
        // row can run its long-press timer.
        if (e.pointerType !== "touch") {
          e.preventDefault();
          e.stopPropagation();
        }
      }}
      onPointerUp={(e) => {
        // Radix selects mouse presses on pointerup — block it over the star.
        if (e.pointerType !== "touch") e.stopPropagation();
      }}
      onClick={(e) => {
        // Touch taps fall through and select the language; on touch you
        // favorite via long-press instead.
        if (starPointer.current === "touch") return;
        e.preventDefault();
        e.stopPropagation();
        onToggle(name);
      }}
    >
      <StarIcon
        className={cn(
          "size-4",
          favorited ? "fill-current text-foreground" : "text-muted-foreground",
        )}
      />
    </span>
  );

  return (
    <SelectItem
      value={name}
      className="group/item [-webkit-touch-callout:none]"
      trailing={star}
      onContextMenu={(e) => e.preventDefault()}
      onPointerDown={(e) => {
        if (e.pointerType !== "touch") return;
        longPressed.current = false;
        pressStart.current = { x: e.clientX, y: e.clientY };
        pressTimer.current = setTimeout(() => {
          pressTimer.current = null;
          longPressed.current = true;
          onToggle(name);
          onLongPress();
        }, LONG_PRESS_MS);
      }}
      onPointerMove={(e) => {
        if (pressTimer.current === null || e.pointerType !== "touch") return;
        const dx = e.clientX - pressStart.current.x;
        const dy = e.clientY - pressStart.current.y;
        if (dx * dx + dy * dy > LONG_PRESS_SLOP * LONG_PRESS_SLOP)
          clearPressTimer();
      }}
      onPointerUp={clearPressTimer}
      onPointerCancel={clearPressTimer}
      onClick={(e) => {
        // Touch selects on click — swallow it after a long-press so the
        // dropdown stays open.
        if (longPressed.current) {
          e.preventDefault();
          longPressed.current = false;
        }
      }}
    >
      {chinese}
    </SelectItem>
  );
}

export default function App() {
  const [target, setTarget] = useState<Language>("English");
  const model = useModel();
  const { favorites, toggle } = useFavorites();
  // Set when a touch long-press toggles a favorite; the release click that
  // follows is swallowed at the content level — the row may have jumped to/from
  // the 收藏 group, so the click can retarget to whatever row is under the finger.
  const suppressClick = useRef(false);
  const [open, setOpen] = useState(false);
  // Radix opens the list scrolled to the selected item, hiding the 收藏 group
  // above it — favorites are only useful if they are visible on open, so jump
  // to the top once Radix has done its own scroll-into-view.
  useEffect(() => {
    if (!open) return;
    let raf2 = 0;
    const raf1 = requestAnimationFrame(() => {
      raf2 = requestAnimationFrame(() => {
        document
          .querySelector("[data-radix-select-viewport]")
          ?.scrollTo({ top: 0 });
      });
    });
    return () => {
      cancelAnimationFrame(raf1);
      cancelAnimationFrame(raf2);
    };
  }, [open]);
  const option = ([name, chinese]: readonly [Language, string]) => (
    <LanguageOption
      key={name}
      name={name}
      chinese={chinese}
      favorited={favorites.has(name)}
      onToggle={toggle}
      onLongPress={() => {
        suppressClick.current = true;
      }}
    />
  );

  return (
    <Tabs defaultValue="text" className="flex h-screen flex-col">
      <div className="flex items-center justify-between gap-4 border-b px-4 py-2">
        <TabsList>
          <TabsTrigger value="text">文本翻译</TabsTrigger>
          <TabsTrigger value="photo">拍照翻译</TabsTrigger>
        </TabsList>
        <div className="flex items-center gap-2">
          <Label htmlFor="target" className="text-muted-foreground">
            译成
          </Label>
          <Select
            value={target}
            onValueChange={(v) => setTarget(v as Language)}
            open={open}
            onOpenChange={setOpen}
          >
            <SelectTrigger id="target" className="w-32">
              <SelectValue />
            </SelectTrigger>
            <SelectContent
              onPointerDownCapture={() => {
                suppressClick.current = false;
              }}
              onClickCapture={(e) => {
                if (suppressClick.current) {
                  e.preventDefault();
                  e.stopPropagation();
                  suppressClick.current = false;
                }
              }}
            >
              {favorites.size > 0 && (
                <>
                  <SelectGroup>
                    <SelectLabel>收藏</SelectLabel>
                    {LANGUAGES.filter(([name]) => favorites.has(name)).map(option)}
                  </SelectGroup>
                  <SelectSeparator />
                </>
              )}
              {LANGUAGES.filter(([name]) => !favorites.has(name)).map(option)}
            </SelectContent>
          </Select>
        </div>
      </div>

      <TabsContent value="text" className="min-h-0 flex-1 p-4">
        <TranslatePane target={target} ready={model.status?.state === "ready"} />
      </TabsContent>
      <TabsContent value="photo" className="min-h-0 flex-1 p-4">
        <PhotoPane target={target} />
      </TabsContent>

      <ModelBar model={model} />
      <Toaster position="top-center" />
    </Tabs>
  );
}
