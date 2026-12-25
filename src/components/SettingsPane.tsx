import { useEffect, useState, type ReactNode } from "react";
import { getVersion } from "@tauri-apps/api/app";
import { Loader2Icon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { FavoriteLanguages } from "@/components/FavoriteLanguages";
import { type Language } from "@/lib/languages";
import type { Model } from "@/lib/model";

const size = (bytes: number) => `${(bytes / 1e9).toFixed(1)} GB`;

/** 翻译模型的下载与加载状态，以及推进它的那个动作。 */
function ModelSection({ model }: { model: Model }) {
  const { status, loadError, download, cancel, retryLoad } = model;

  let text: string;
  let action: ReactNode = null;
  let progress: number | null = null;

  switch (status?.state) {
    case undefined:
      text = "正在检查翻译模型…";
      break;
    case "missing":
      text = `尚未下载（${size(status.total)}），下载后可完全离线使用`;
      action = <Button size="sm" onClick={download}>下载</Button>;
      break;
    case "paused":
      progress = (status.done / status.total) * 100;
      text = `已下载 ${Math.floor(progress)}%，已暂停`;
      action = <Button size="sm" onClick={download}>继续下载</Button>;
      break;
    case "downloading":
      progress = (status.done / status.total) * 100;
      text = `正在下载 ${Math.floor(progress)}%`;
      action = (
        <Button size="sm" variant="outline" onClick={cancel}>
          暂停
        </Button>
      );
      break;
    case "installed":
      if (loadError) {
        text = `加载失败：${loadError}`;
        action = (
          <Button size="sm" variant="outline" onClick={retryLoad}>
            重试
          </Button>
        );
      } else {
        text = "正在加载模型…";
      }
      break;
    case "ready":
      text = "已就绪，可完全离线使用";
      break;
  }

  return (
    <section className="border-b px-4 py-4">
      <h2 className="mb-2 text-sm font-medium">翻译模型</h2>
      <div className="flex items-center gap-3">
        {progress !== null && <Progress value={progress} className="w-24" />}
        {status?.state === "installed" && !loadError && (
          <Loader2Icon className="size-4 animate-spin text-muted-foreground" />
        )}
        <span className="flex-1 text-sm text-muted-foreground">{text}</span>
        {action}
      </div>
      <p className="mt-2 text-xs text-muted-foreground">
        翻译由本机模型（Hy-MT2-1.8B）完成，任何内容都不会上传。
      </p>
    </section>
  );
}

export function SettingsPane({
  model,
  favorites,
  toggle,
}: {
  model: Model;
  favorites: Set<Language>;
  toggle: (lang: Language) => void;
}) {
  const [version, setVersion] = useState<string | null>(null);

  useEffect(() => {
    getVersion().then(setVersion).catch(() => setVersion(null));
  }, []);

  return (
    <div className="h-full overflow-y-auto">
      <ModelSection model={model} />
      <FavoriteLanguages favorites={favorites} toggle={toggle} />
      <section className="px-4 py-4">
        <h2 className="mb-2 text-sm font-medium">关于</h2>
        <div className="flex items-center justify-between text-sm">
          <span className="text-muted-foreground">版本</span>
          <span>{version ?? "…"}</span>
        </div>
      </section>
    </div>
  );
}
