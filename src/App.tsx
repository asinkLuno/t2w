import { useEffect, useState } from "react";
import { CameraIcon, LanguagesIcon, SettingsIcon } from "lucide-react";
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
import { PhotoPane } from "@/components/PhotoPane";
import { SettingsPane } from "@/components/SettingsPane";
import { TranslatePane } from "@/components/TranslatePane";
import { LANGUAGES, type Language } from "@/lib/languages";
import { useFavorites } from "@/lib/favorites";
import { useModel } from "@/lib/model";

const TABS = [
  { value: "text", label: "文本翻译", icon: LanguagesIcon },
  { value: "photo", label: "拍照翻译", icon: CameraIcon },
  { value: "settings", label: "设置", icon: SettingsIcon },
] as const;

type TabValue = (typeof TABS)[number]["value"];

export default function App() {
  const [tab, setTab] = useState<TabValue>("text");
  const [target, setTarget] = useState<Language>("English");
  const model = useModel();
  const { favorites, toggle } = useFavorites();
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

  const languageItem = ([name, chinese]: readonly [Language, string]) => (
    <SelectItem key={name} value={name}>
      {chinese}
    </SelectItem>
  );

  const targetSelect = (
    <Select
      value={target}
      onValueChange={(v) => setTarget(v as Language)}
      open={open}
      onOpenChange={setOpen}
    >
      <SelectTrigger id="target" className="w-32">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {favorites.size > 0 && (
          <>
            <SelectGroup>
              <SelectLabel>收藏</SelectLabel>
              {LANGUAGES.filter(([name]) => favorites.has(name)).map(
                languageItem,
              )}
            </SelectGroup>
            <SelectSeparator />
          </>
        )}
        {LANGUAGES.filter(([name]) => !favorites.has(name)).map(languageItem)}
      </SelectContent>
    </Select>
  );

  return (
    <Tabs
      value={tab}
      onValueChange={(v) => setTab(v as TabValue)}
      className="flex h-dvh flex-col"
    >
      {tab !== "settings" && (
        <header className="flex items-center justify-between gap-4 px-4 pb-1 pt-3">
          <h1 className="text-lg font-semibold">
            {tab === "text" ? "文本翻译" : "拍照翻译"}
          </h1>
          <div className="flex items-center gap-2">
            <Label htmlFor="target" className="text-muted-foreground">
              译成
            </Label>
            {targetSelect}
          </div>
        </header>
      )}

      <TabsContent value="text" className="min-h-0 flex-1 px-4 pb-2">
        <TranslatePane target={target} ready={model.status?.state === "ready"} />
      </TabsContent>
      <TabsContent value="photo" className="min-h-0 flex-1 px-4 pb-2">
        <PhotoPane target={target} />
      </TabsContent>
      <TabsContent value="settings" className="min-h-0 flex-1">
        <SettingsPane model={model} favorites={favorites} toggle={toggle} />
      </TabsContent>

      <TabsList className="h-14 w-full justify-around rounded-none border-t bg-background pb-[env(safe-area-inset-bottom)]">
        {TABS.map(({ value, label, icon: Icon }) => (
          <TabsTrigger
            key={value}
            value={value}
            className="flex flex-col gap-0.5 rounded-none py-1 text-xs data-[state=active]:bg-transparent data-[state=active]:text-foreground"
          >
            <Icon className="size-5" />
            {label}
          </TabsTrigger>
        ))}
      </TabsList>
      <Toaster position="top-center" />
    </Tabs>
  );
}
