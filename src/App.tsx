import {
  addTransitionType,
  startTransition,
  useState,
  ViewTransition,
} from "react";
import { CameraIcon, LanguagesIcon, SettingsIcon } from "lucide-react";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Toaster } from "@/components/ui/sonner";
import { LanguagePicker } from "@/components/LanguagePicker";
import { PhotoPane } from "@/components/PhotoPane";
import { SettingsPane } from "@/components/SettingsPane";
import { TranslatePane } from "@/components/TranslatePane";

import { usePersistedState } from "@/lib/persist";
import { useModel } from "@/lib/model";

const TABS = [
  { value: "text", label: "文本翻译", icon: LanguagesIcon },
  { value: "photo", label: "拍照翻译", icon: CameraIcon },
  { value: "settings", label: "设置", icon: SettingsIcon },
] as const;

type TabValue = (typeof TABS)[number]["value"];

export default function App() {
  const [tab, setTab] = useState<TabValue>("text");
  const [target, setTarget] = usePersistedState("target", "English");
  const model = useModel();

  return (
    <Tabs
      value={tab}
      onValueChange={(v) =>
        startTransition(() => {
          addTransitionType("tab-switch");
          setTab(v as TabValue);
        })
      }
      className="flex h-dvh flex-col"
    >
      {tab !== "settings" && (
        <ViewTransition enter="fade-in" exit="fade-out" default="none">
          <header className="flex items-center justify-between gap-4 px-4 pb-1 pt-3">
            <h1 className="text-lg font-semibold">
              {tab === "text" ? "文本翻译" : "拍照翻译"}
            </h1>
            <div className="flex items-center gap-2">
              <Label htmlFor="target" className="text-muted-foreground">
                译成
              </Label>
              <LanguagePicker target={target} onTarget={setTarget} />
            </div>
          </header>
        </ViewTransition>
      )}

      {/* Tab region: a tagged `tab-switch` update cross-fades the panes;
          all other transitions (download progress, busy flips) stay silent. */}
      <ViewTransition
        update={{ "tab-switch": "fade", default: "none" }}
        default="none"
      >
        <div className="flex min-h-0 flex-1 flex-col">
          <TabsContent
            value="text"
            className="min-h-0 flex-1 px-4 pb-2 data-[state=inactive]:hidden"
            forceMount
          >
            <TranslatePane target={target} ready={model.ready} />
          </TabsContent>
          <TabsContent
            value="photo"
            className="min-h-0 flex-1 px-4 pb-2 data-[state=inactive]:hidden"
            forceMount
          >
            <PhotoPane
              target={target}
              ocr={model.statuses?.find((s) => s.kind === "ocr") ?? null}
            />
          </TabsContent>
          <TabsContent value="settings" className="min-h-0 flex-1">
            <SettingsPane model={model} />
          </TabsContent>
        </div>
      </ViewTransition>

      <TabsList className="w-full justify-around border-t bg-background h-[calc(3.5rem+env(safe-area-inset-bottom))] pb-[env(safe-area-inset-bottom)]">
        {TABS.map(({ value, label, icon: Icon }) => (
          <TabsTrigger
            key={value}
            value={value}
            className="flex flex-col gap-0.5 py-1 text-xs data-[state=active]:text-foreground"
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
