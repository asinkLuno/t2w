import { useState } from "react";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Toaster } from "@/components/ui/sonner";
import { ModelBar } from "@/components/ModelBar";
import { PhotoPane } from "@/components/PhotoPane";
import { TranslatePane } from "@/components/TranslatePane";
import { LANGUAGES, type Language } from "@/lib/languages";
import { useModel } from "@/lib/model";

export default function App() {
  const [target, setTarget] = useState<Language>("English");
  const model = useModel();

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
          <Select value={target} onValueChange={(v) => setTarget(v as Language)}>
            <SelectTrigger id="target" className="w-32">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {LANGUAGES.map(([name, chinese]) => (
                <SelectItem key={name} value={name}>
                  {chinese}
                </SelectItem>
              ))}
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
