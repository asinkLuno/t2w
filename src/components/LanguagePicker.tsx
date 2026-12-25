import { useState } from "react";
import { ChevronDownIcon, LanguagesIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { LANGUAGES, languageLabel, type Language } from "@/lib/languages";
import { useCustomLanguages } from "@/lib/custom";

const chip = (active: boolean) =>
  cn(
    "rounded-full border px-3 py-1.5 text-sm transition-colors",
    active
      ? "border-foreground bg-secondary text-secondary-foreground"
      : "border-input text-muted-foreground",
  );

/**
 * The target-language picker: curated common languages as chips, plus free-form
 * input — translation is a prompt fill-in, so any language name works.
 */
export function LanguagePicker({
  target,
  onTarget,
}: {
  target: Language;
  onTarget: (lang: Language) => void;
}) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const { custom, add, remove } = useCustomLanguages();

  const pick = (name: Language) => {
    onTarget(name);
    setDraft("");
    setOpen(false);
  };

  // Curated chips filter as you type; a query matching nothing curated falls
  // through to the custom row. Enter (or that row) submits the typed text.
  const q = draft.trim();
  const curated = q
    ? LANGUAGES.filter(
        ([en, zh]) => zh.includes(q) || en.toLowerCase().includes(q.toLowerCase()),
      )
    : LANGUAGES;
  const saved = q ? custom.filter((name) => name.includes(q)) : custom;
  const unmatched = q && curated.length === 0 && saved.length === 0;

  const submit = () => {
    // Enter resolves the typed text in order: an exact curated match (either
    // script) uses its English prompt name; a query matching nothing picks up
    // the raw text as a custom language; a single curated hit wins over a
    // partial match; with several, the chips are the way to choose.
    const exact = LANGUAGES.find(
      ([en, zh]) => en.toLowerCase() === q.toLowerCase() || zh === q,
    );
    if (exact) return pick(exact[0]);
    if (unmatched) {
      add(q);
      return pick(q);
    }
    if (curated.length === 1) pick(curated[0][0]);
  };
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button id="target" variant="outline" className="max-w-40 gap-1.5">
          <LanguagesIcon className="size-4 shrink-0 text-muted-foreground" />
          <span className="truncate">{languageLabel(target)}</span>
          <ChevronDownIcon className="size-4 shrink-0 text-muted-foreground" />
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[80dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>选择目标语言</DialogTitle>
          <DialogDescription>
            从常用语言里选，或输入任意语言名称。
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={(e) => e.preventDefault()}>
          <Input
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder="如：文言文、Sanskrit…"
            aria-label="目标语言"
            enterKeyHint="done"
            onKeyDown={(e) => {
              if (e.key === "Enter") submit();
            }}
          />
        </form>
        {unmatched && (
          <Button variant="secondary" className="w-full justify-start" onClick={submit}>
            翻译成「{q}」
          </Button>
        )}
        {curated.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {curated.map(([name, chinese]) => (
              <button
                key={name}
                type="button"
                aria-pressed={target === name}
                onClick={() => pick(name)}
                className={chip(target === name)}
              >
                {chinese}
              </button>
            ))}
          </div>
        )}
        {saved.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {saved.map((name) => (
              <div key={name} className="relative">
                <button
                  type="button"
                  aria-pressed={target === name}
                  onClick={() => pick(name)}
                  className={cn(chip(target === name), "pr-8")}
                >
                  {name}
                </button>
                <button
                  type="button"
                  aria-label={`删除${name}`}
                  onClick={() => remove(name)}
                  className="absolute top-1/2 right-1.5 -translate-y-1/2 text-muted-foreground"
                >
                  <XIcon className="size-3.5" />
                </button>
              </div>
            ))}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
