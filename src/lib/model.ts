import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { startTransition, useCallback, useEffect, useState } from "react";
import { toast } from "sonner";

/** Mirrors the Rust `ModelState` enum (tag "state"). */
export type ModelState =
  | { state: "missing" }
  | { state: "paused"; done: number }
  | { state: "downloading"; done: number }
  | { state: "installed" }
  | { state: "ready" };

/** What a package is for: "translation" loads into the engine, "ocr" is used in place. */
export type ModelKind = "translation" | "ocr";

/** One downloadable model package; `size` is the full package size in bytes. */
export type VariantStatus = { key: string; label: string; kind: ModelKind; size: number } & ModelState;

/** `model_download` rejects with this when it was cancelled; the pause it caused is the whole story. */
const CANCELLED = "cancelled: download cancelled";

/** Drops one variant's load error, keeping the object identity when there was none. */
function withoutLoadError(prev: Record<string, string>, key: string) {
  if (!(key in prev)) return prev;
  const next = { ...prev };
  delete next[key];
  return next;
}

/** Drops one variant's loading flag, keeping the set identity when it was absent. */
function withoutLoading(prev: ReadonlySet<string>, key: string) {
  if (!prev.has(key)) return prev;
  const next = new Set(prev);
  next.delete(key);
  return next;
}

/** Mirrors the model registry and carries out the downloads, pauses, loads and removals the UI asks for. */
export function useModel() {
  const [statuses, setStatuses] = useState<VariantStatus[] | null>(null);
  const [loadErrors, setLoadErrors] = useState<Record<string, string>>({});
  const [loadingKeys, setLoadingKeys] = useState<ReadonlySet<string>>(new Set());

  const refresh = useCallback(async () => {
    const next = await invoke<VariantStatus[]>("model_status");
    setStatuses(next);
    return next;
  }, []);

  const load = useCallback(
    async (key: string) => {
      setLoadingKeys((prev) => new Set(prev).add(key));
      try {
        await invoke("model_load", { key });
        setLoadErrors((prev) => withoutLoadError(prev, key));
      } catch (e) {
        setLoadErrors((prev) => ({ ...prev, [key]: String(e) }));
      } finally {
        setLoadingKeys((prev) => withoutLoading(prev, key));
      }
      await refresh();
    },
    [refresh],
  );

  const download = useCallback(
    async (key: string) => {
      try {
        await invoke("model_download", { key });
      } catch (e) {
        if (e !== CANCELLED) toast.error(String(e));
      }
      await refresh();
    },
    [refresh],
  );

  const cancel = useCallback((key: string) => invoke<boolean>("model_cancel", { key }), []);

  const remove = useCallback(
    async (key: string) => {
      try {
        await invoke("model_remove", { key });
      } catch (e) {
        toast.error(String(e));
        return;
      }
      setLoadErrors((prev) => withoutLoadError(prev, key));
      await refresh();
    },
    [refresh],
  );

  const retryLoad = useCallback((key: string) => setLoadErrors((prev) => withoutLoadError(prev, key)), []);

  useEffect(() => {
    refresh();
    const unlisten = listen<{ key: string; done: number; total: number }>(
      "model://progress",
      ({ payload }) =>
        // Progress arrives many times a second; mark the coalesced update
        // non-urgent so streaming chunks never block a click.
        startTransition(() =>
          setStatuses(
            (prev) =>
              prev?.map((s) =>
                s.key === payload.key ? { ...s, state: "downloading", done: payload.done } : s,
              ) ?? prev,
          ),
        ),
    );
    return () => {
      unlisten.then((f) => f());
    };
  }, [refresh]);

  // An installed model loads as soon as the app sees it, so translating works from the
  // first try. Only the first such variant is tried, and only when nothing is ready
  // An installed translation model loads as soon as the app sees it, so
  // translating works from the first try. Only the first such variant is
  // tried, and only when nothing is ready yet, so a failed load (recorded in
  // loadErrors) never retries in a loop. OCR packages need no load step.
  const ready = statuses?.some((s) => s.state === "ready") ?? false;
  useEffect(() => {
    if (ready) return;
    const candidate = statuses?.find(
      (s) => s.state === "installed" && s.kind === "translation" && !(s.key in loadErrors),
    );
    if (candidate) load(candidate.key);
  }, [statuses, ready, loadErrors, load]);

  return { statuses, ready, loadErrors, loadingKeys, download, cancel, remove, load, retryLoad };
}

export type Model = ReturnType<typeof useModel>;