import { useEffect, useState, type ReactNode } from "react";
import { getVersion } from "@tauri-apps/api/app";
import { Loader2Icon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import type { Model, VariantStatus } from "@/lib/model";

const size = (bytes: number) => (bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.round(bytes / 1e6)} MB`);

/** 一个模型变体的下载、加载状态与对应操作。 */
function VariantRow({ model, variant }: { model: Model; variant: VariantStatus }) {
  const { loadErrors, loadingKeys } = model;
  const loadError = loadErrors[variant.key];
  const loading = loadingKeys.has(variant.key);
  const [confirmClear, setConfirmClear] = useState(false);
  const clearable =
    variant.state === "installed" || variant.state === "ready" || variant.state === "paused";

  let text: string;
  let action: ReactNode = null;
  let progress: number | null = null;

  switch (variant.state) {
    case "missing":
      text = "尚未下载，下载后可完全离线使用";
      action = (
        <Button size="sm" onClick={() => model.download(variant.key)}>
          下载
        </Button>
      );
      break;
    case "paused":
      progress = (variant.done / variant.size) * 100;
      text = `已下载 ${Math.floor(progress)}%，已暂停`;
      action = (
        <Button size="sm" onClick={() => model.download(variant.key)}>
          继续下载
        </Button>
      );
      break;
    case "downloading":
      progress = (variant.done / variant.size) * 100;
      text = `正在下载 ${Math.floor(progress)}%`;
      action = (
        <Button size="sm" variant="outline" onClick={() => model.cancel(variant.key)}>
          暂停
        </Button>
      );
      break;
    case "installed":
      if (loadError) {
        text = `加载失败：${loadError}`;
        action = (
          <Button size="sm" variant="outline" onClick={() => model.retryLoad(variant.key)}>
            重试
          </Button>
        );
      } else if (loading) {
        text = "正在加载模型…";
      } else if (variant.kind === "ocr") {
        text = "已下载，可在拍照翻译中使用";
      } else {
        text = "已下载";
        action = (
          <Button size="sm" variant="outline" onClick={() => model.load(variant.key)}>
            使用
          </Button>
        );
      }
      break;
    case "ready":
      text = "已就绪，可完全离线使用";
      break;
  }

  return (
    <div className="flex flex-col gap-1.5 rounded-lg border px-3 py-2.5">
      <div className="flex items-center justify-between gap-3">
        <span className="text-sm font-medium">{variant.label}</span>
        <span className="text-xs text-muted-foreground">{size(variant.size)}</span>
      </div>
      <div className="flex items-center gap-3">
        {progress !== null && <Progress value={progress} className="w-24" />}
        {loading && variant.state === "installed" && (
          <Loader2Icon className="size-4 animate-spin text-muted-foreground" />
        )}
        <span className="flex-1 text-sm text-muted-foreground">{text}</span>
        {action}
        {clearable && (
          <Dialog open={confirmClear} onOpenChange={setConfirmClear}>
            <DialogTrigger asChild>
              <Button size="sm" variant="outline">清除</Button>
            </DialogTrigger>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>清除「{variant.label}」？</DialogTitle>
                <DialogDescription>
                  {variant.state === "paused"
                    ? `删除已下载的部分文件，之后需要重新下载才能${variant.kind === "ocr" ? "识别图片" : "翻译"}。`
                    : `删除本机模型文件，之后需要重新下载才能${variant.kind === "ocr" ? "识别图片" : "翻译"}。`}
                </DialogDescription>
              </DialogHeader>
              <DialogFooter>
                <DialogClose asChild>
                  <Button variant="outline">取消</Button>
                </DialogClose>
                <Button
                  variant="destructive"
                  onClick={async () => {
                    await model.remove(variant.key);
                    setConfirmClear(false);
                  }}
                >
                  清除
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        )}
      </div>
    </div>
  );
}

/** 翻译与识图模型各包的下载与加载状态，以及推进它们的那些动作。 */
function ModelSection({ model }: { model: Model }) {
  const { statuses } = model;
  const translations = statuses?.filter((s) => s.kind === "translation") ?? null;
  const ocr = statuses?.find((s) => s.kind === "ocr") ?? null;

  return (
    <>
      <section className="border-b px-4 py-4">
        <h2 className="mb-2 text-sm font-medium">翻译模型</h2>
        {translations === null ? (
          <p className="text-sm text-muted-foreground">正在检查模型…</p>
        ) : (
          <div className="flex flex-col gap-2">
            {translations.map((variant) => (
              <VariantRow key={variant.key} model={model} variant={variant} />
            ))}
          </div>
        )}
        <p className="mt-2 text-xs text-muted-foreground">
          翻译由本机模型（Hy-MT2-1.8B）完成，任何内容都不会上传。
        </p>
      </section>
      <section className="border-b px-4 py-4">
        <h2 className="mb-2 text-sm font-medium">识图模型</h2>
        {ocr === null ? (
          <p className="text-sm text-muted-foreground">正在检查模型…</p>
        ) : (
          <VariantRow model={model} variant={ocr} />
        )}
        <p className="mt-2 text-xs text-muted-foreground">
          图片文字由本机模型（PaddleOCR）识别，任何内容都不会上传。
        </p>
      </section>
    </>
  );
}

export function SettingsPane({ model }: { model: Model }) {
  const [version, setVersion] = useState<string | null>(null);

  useEffect(() => {
    getVersion().then(setVersion).catch(() => setVersion(null));
  }, []);

  return (
    <div className="h-full overflow-y-auto">
      <ModelSection model={model} />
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