import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { CopyIcon, Loader2Icon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { languageName, type Language } from "@/lib/languages";

export function TranslatePane({ target, ready }: { target: Language; ready: boolean }) {
  const [source, setSource] = useState("");
  const [result, setResult] = useState("");
  const [busy, setBusy] = useState(false);

  const translate = useCallback(async () => {
    const text = source.trim();
    if (!text || busy) return;
    setBusy(true);
    try {
      setResult(await invoke<string>("translate", { text, targetLang: target }));
    } catch (e) {
      toast.error(String(e));
    } finally {
      setBusy(false);
    }
  }, [source, busy, target]);
  // 译文属于翻译时的目标语言；切换后留着只会误导，清空。
  useEffect(() => {
    setResult("");
  }, [target]);

  const copy = useCallback(async () => {
    await navigator.clipboard.writeText(result);
    toast.success("已复制译文");
  }, [result]);

  return (
    <div className="flex h-full flex-col gap-3">
      <div className="grid min-h-0 flex-1 grid-rows-[minmax(0,1fr)] gap-3 md:grid-cols-2">
        <Textarea
          value={source}
          onChange={(e) => setSource(e.target.value)}
          onKeyDown={(e) => {
            if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
              e.preventDefault();
              translate();
            }
          }}
          placeholder="输入要翻译的文字"
          aria-label="原文"
          className="h-full min-h-40 resize-none text-base leading-relaxed"
        />
        <Textarea
          value={result}
          readOnly
          placeholder={`译文（${languageName(target)}）`}
          aria-label="译文"
          className="h-full min-h-40 resize-none text-base leading-relaxed"
        />
      </div>
      <div className="flex items-center justify-between">
        <span className="text-sm text-muted-foreground">
          已输入 {source.length} 字，按 Ctrl + Enter 翻译
        </span>
        <div className="flex gap-2">
          {result && (
            <Button variant="ghost" onClick={copy}>
              <CopyIcon /> 复制
            </Button>
          )}
          <Button onClick={translate} disabled={!ready || !source.trim() || busy}>
            {busy && <Loader2Icon className="animate-spin" />}
            翻译
          </Button>
        </div>
      </div>
    </div>
  );
}
