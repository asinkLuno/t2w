import { useCallback, useEffect, useRef, useState } from "react";
import { Channel, invoke } from "@tauri-apps/api/core";
import { readText, writeText } from "@tauri-apps/plugin-clipboard-manager";
import { CopyIcon, Loader2Icon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { languageLabel, type Language } from "@/lib/languages";
import { usePersistedState } from "@/lib/persist";

export function TranslatePane({ target, ready }: { target: Language; ready: boolean }) {
  const [source, setSource] = usePersistedState("source", "");
  const [result, setResult] = usePersistedState("result", "");
  const [busy, setBusy] = useState(false);
  const sourceRef = useRef<HTMLTextAreaElement>(null);
  // 流式输出时校验目标语言是否在生成中途被切换；切换后残余 token 不再上屏。
  const targetRef = useRef(target);
  useEffect(() => {
    targetRef.current = target;
  }, [target]);
  const translate = useCallback(async () => {
    const text = source.trim();
    if (!text || busy) return;
    setBusy(true);
    setResult("");
    const onToken = new Channel<string>();
    onToken.onmessage = (piece) => {
      if (targetRef.current === target) setResult((r) => r + piece);
    };
    try {
      await invoke("translate", { text, targetLang: target, onToken });
      setResult((r) => r.trim());
    } catch (e) {
      toast.error(String(e));
    } finally {
      setBusy(false);
    }
  }, [source, busy, target, setResult]);
  // 译文属于翻译时的目标语言；切换后留着只会误导，清空。Mount 时的同值比较让
  // 恢复的译文（与恢复的目标语言成对）不被这次初始运行清掉。清空走渲染期 state
  // 重置（react.dev "You Might Not Need an Effect"），切换当帧即清，不闪旧译文。
  const [prevTarget, setPrevTarget] = useState(target);
  if (prevTarget !== target) {
    setPrevTarget(target);
    setResult("");
  }
  const readClipboard = useCallback(async (): Promise<string | null> => {
    try {
      return await readText();
    } catch (e) {
      toast.error(String(e));
      return null;
    }
  }, []);
  const copy = useCallback(async () => {
    try {
      await writeText(result);
      toast.success("已复制译文");
    } catch (e) {
      toast.error(String(e));
    }
  }, [result]);
  // 清空后立刻聚焦输入框，方便接着输入。
  const clear = useCallback(() => {
    setSource("");
    requestAnimationFrame(() => sourceRef.current?.focus());
  }, [setSource]);
  // 在光标处插入剪贴板文本（输入框没有焦点时追加到末尾），粘贴后把光标落在插入文本之后。
  const paste = useCallback(async () => {
    const text = await readClipboard();
    if (!text) {
      if (text === "") toast.error("剪贴板为空");
      return;
    }
    const el = sourceRef.current;
    const focused = el && document.activeElement === el;
    const start = el && focused ? el.selectionStart : source.length;
    const end = el && focused ? el.selectionEnd : source.length;
    setSource(source.slice(0, start) + text + source.slice(end));
    requestAnimationFrame(() => {
      if (el) el.selectionStart = el.selectionEnd = start + text.length;
    });
  }, [readClipboard, source, setSource]);
  // 读取失败时保留原文不动；剪贴板为空则等价于清空。
  const clearAndPaste = useCallback(async () => {
    const text = await readClipboard();
    if (text === null) return;
    setSource(text);
    requestAnimationFrame(() => {
      const el = sourceRef.current;
      if (!el) return;
      el.focus();
      el.selectionStart = el.selectionEnd = text.length;
    });
  }, [readClipboard, setSource]);

  return (
    <div className="flex h-full flex-col gap-3">
      <div className="grid min-h-0 flex-1 grid-rows-[minmax(0,1fr)] gap-3 md:grid-cols-2">
        <div className="flex min-h-0 flex-col gap-1">
          <div className="flex justify-end gap-1">
            <Button variant="ghost" size="sm" onClick={clear} disabled={!source}>
              清空
            </Button>
            <Button variant="ghost" size="sm" onClick={paste}>
              粘贴
            </Button>
            <Button variant="ghost" size="sm" onClick={clearAndPaste}>
              清空并粘贴
            </Button>
          </div>
          <Textarea
            ref={sourceRef}
            value={source}
            onChange={(e) => setSource(e.target.value)}
            aria-label="原文"
            className="min-h-40 flex-1 resize-none text-base leading-relaxed"
          />
        </div>
        <div className="flex min-h-0 flex-col gap-1">
          <div className="flex justify-end">
            <Button variant="ghost" size="sm" onClick={copy} disabled={!result}>
              <CopyIcon /> 复制
            </Button>
          </div>
          <Textarea
            value={result}
            readOnly
            placeholder={`译文（${languageLabel(target)}）`}
            aria-label="译文"
            className="min-h-40 flex-1 resize-none text-base leading-relaxed"
          />
        </div>
      </div>
      <div className="flex items-center justify-between">
        <span className="text-sm text-muted-foreground">
          已输入 {source.length} 字
        </span>
        <div className="flex gap-2">
          <Button onClick={translate} disabled={!ready || !source.trim() || busy}>
            {busy && <Loader2Icon className="animate-spin" />}
            翻译
          </Button>
        </div>
      </div>
    </div>
  );
}
