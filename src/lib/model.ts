import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";

export type ModelStatus =
  | { state: "missing"; total: number }
  | { state: "paused"; done: number; total: number }
  | { state: "downloading"; done: number; total: number }
  | { state: "installed" }
  | { state: "ready" };

/** `model_download` rejects with this when it was cancelled; the pause it caused is the whole story. */
const CANCELLED = "cancelled: download cancelled";

/** Mirrors the model's state and carries out the download, pause and load the UI asks for. */
export function useModel() {
  const [status, setStatus] = useState<ModelStatus | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    const next = await invoke<ModelStatus>("model_status");
    setStatus(next);
    return next;
  }, []);

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      await invoke("model_load");
    } catch (e) {
      setLoadError(String(e));
      return;
    }
    await refresh();
  }, [refresh]);

  useEffect(() => {
    refresh();
    const unlisten = listen<{ done: number; total: number }>("model://progress", ({ payload }) =>
      setStatus({ state: "downloading", ...payload }),
    );
    return () => {
      unlisten.then((f) => f());
    };
  }, [refresh]);

  // A downloaded model is loaded as soon as the app sees it, so translating works
  // from the first try; the dep is the primitive state name, not the status object,
  // so download-progress ticks don't re-run this.
  useEffect(() => {
    if (status?.state === "installed" && loadError === null) load();
  }, [status?.state, loadError, load]);

  const download = useCallback(async () => {
    try {
      await invoke("model_download");
    } catch (e) {
      if (e !== CANCELLED) toast.error(String(e));
    }
    await refresh();
  }, [refresh]);

  const cancel = useCallback(() => invoke<boolean>("model_cancel"), []);

  const remove = useCallback(async () => {
    try {
      await invoke("model_remove");
      setLoadError(null);
    } catch (e) {
      toast.error(String(e));
    }
    await refresh();
  }, [refresh]);


  const retryLoad = useCallback(() => setLoadError(null), []);
  return { status, loadError, download, cancel, remove, retryLoad };
}

export type Model = ReturnType<typeof useModel>;
