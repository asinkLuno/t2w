import type { ReactNode } from "react";
import { Loader2Icon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import type { Model } from "@/lib/model";

const size = (bytes: number) => `${(bytes / 1e9).toFixed(1)} GB`;

/** The model's state along the bottom edge, with the one action that moves it forward. */
export function ModelBar({ model }: { model: Model }) {
  const { status, loadError, download, cancel, retryLoad } = model;

  let text: ReactNode;
  let action: ReactNode = null;
  let progress: number | null = null;

  switch (status?.state) {
    case undefined:
      text = "正在检查翻译模型…";
      break;
    case "missing":
      text = `翻译模型尚未下载（${size(status.total)}），下载后可离线使用`;
      action = (
        <Button size="sm" onClick={download}>
          下载
        </Button>
      );
      break;
    case "paused":
      progress = (status.done / status.total) * 100;
      text = `已下载 ${Math.floor(progress)}%，已暂停`;
      action = (
        <Button size="sm" onClick={download}>
          继续下载
        </Button>
      );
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
        text = `模型加载失败：${loadError}`;
        action = (
          <Button size="sm" variant="outline" onClick={retryLoad}>
            重试
          </Button>
        );
      } else {
        text = (
          <>
            <Loader2Icon className="animate-spin" /> 正在加载模型…
          </>
        );
      }
      break;
    case "ready":
      text = "翻译模型已就绪，可离线使用";
      break;
  }

  return (
    <footer className="flex items-center gap-3 border-t px-4 py-2">
      {progress !== null && <Progress value={progress} className="w-32" />}
      <span className="flex-1 truncate text-sm text-muted-foreground">{text}</span>
      {action}
    </footer>
  );
}
