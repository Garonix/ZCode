import { useMemo, useState, useEffect, useRef } from "react";
import { Loader2Icon, SearchIcon, CheckSquareIcon, SquareIcon } from "lucide-react";
import { Button } from "@/components/ui/button.js";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog.js";
import { Input } from "@/components/ui/input.js";
import { Checkbox } from "@/components/ui/checkbox.js";
import { ScrollArea } from "@/components/ui/scroll-area.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { cn } from "@/components/lib/utils.js";

export type RemoteModelsImportMode = "append" | "replace";

export interface FetchRemoteModelsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  discoveredModels: string[];
  existingModelIds: ReadonlySet<string>;
  removableExistingModelIds?: ReadonlySet<string>;
  onImport: (selectedModelIds: string[], mode: RemoteModelsImportMode) => Promise<void>;
  isImporting?: boolean;
}

function buildInitialSelection(
  discoveredModels: readonly string[],
  existingModelIds: ReadonlySet<string>,
  mode: RemoteModelsImportMode,
): Set<string> {
  if (mode === "replace") {
    return new Set(discoveredModels);
  }
  const initialSelected = new Set<string>();
  for (const modelId of discoveredModels) {
    if (!existingModelIds.has(modelId)) {
      initialSelected.add(modelId);
    }
  }
  return initialSelected;
}

export function FetchRemoteModelsDialog({
  open,
  onOpenChange,
  discoveredModels,
  existingModelIds,
  removableExistingModelIds = existingModelIds,
  onImport,
  isImporting = false,
}: FetchRemoteModelsDialogProps) {
  const { intl, locale } = useZCodeIntl();
  const isZh = locale.toLowerCase().startsWith("zh");
  const [searchQuery, setSearchQuery] = useState("");
  const [mode, setMode] = useState<RemoteModelsImportMode>("append");
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const prevOpenRef = useRef(false);
  const prevDiscoveredRef = useRef(discoveredModels);

  // 仅在弹窗新打开或探测结果刷新时初始化选择状态，避免父组件重渲染打断勾选。
  useEffect(() => {
    const justOpened = open && !prevOpenRef.current;
    const discoveredChanged = prevDiscoveredRef.current !== discoveredModels;
    prevOpenRef.current = open;
    prevDiscoveredRef.current = discoveredModels;
    if (open && (justOpened || discoveredChanged)) {
      setSearchQuery("");
      setMode("append");
      setSelectedIds(buildInitialSelection(discoveredModels, existingModelIds, "append"));
    }
  }, [open, discoveredModels, existingModelIds]);

  const handleModeChange = (nextMode: RemoteModelsImportMode) => {
    if (nextMode === mode) return;
    setMode(nextMode);
    setSelectedIds(buildInitialSelection(discoveredModels, existingModelIds, nextMode));
  };

  const filteredModels = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    if (!query) return discoveredModels;
    return discoveredModels.filter((id) => id.toLowerCase().includes(query));
  }, [discoveredModels, searchQuery]);

  const toggleSelect = (modelId: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(modelId)) {
        next.delete(modelId);
      } else {
        next.add(modelId);
      }
      return next;
    });
  };

  const handleSelectAllFiltered = () => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      for (const id of filteredModels) {
        if (mode === "replace" || !existingModelIds.has(id)) {
          next.add(id);
        }
      }
      return next;
    });
  };

  const handleDeselectAll = () => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      for (const id of filteredModels) {
        next.delete(id);
      }
      return next;
    });
  };

  const selectedCount = selectedIds.size;

  const diffSummary = useMemo(() => {
    const addedCount = Array.from(selectedIds).filter((id) => !existingModelIds.has(id)).length;
    const keptCount = Array.from(selectedIds).filter((id) => existingModelIds.has(id)).length;
    const removedModels =
      mode === "replace"
        ? Array.from(removableExistingModelIds).filter((id) => !selectedIds.has(id))
        : [];
    return { addedCount, keptCount, removedModels };
  }, [existingModelIds, mode, removableExistingModelIds, selectedIds]);

  const handleConfirmImport = async () => {
    if (selectedCount === 0 || isImporting) return;
    await onImport(Array.from(selectedIds), mode);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg overflow-hidden sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{isZh ? "自动探测可用模型" : "Discovered Models"}</DialogTitle>
          <DialogDescription className="sr-only">
            {isZh
              ? "从远端接口探测并批量导入或替换模型列表"
              : "Import or replace models discovered from remote provider"}
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-3 py-2">
          {/* 模式切换：增量追加 vs 一键替换 */}
          <div className="inline-flex w-full rounded-lg border border-input-border bg-input/60 p-1">
            <button
              type="button"
              onClick={() => handleModeChange("append")}
              className={cn(
                "flex-1 rounded-md px-3 py-1.5 text-xs font-medium transition-colors",
                mode === "append"
                  ? "bg-background text-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              {isZh ? "增量添加新模型" : "Append new"}
            </button>
            <button
              type="button"
              onClick={() => handleModeChange("replace")}
              className={cn(
                "flex-1 rounded-md px-3 py-1.5 text-xs font-medium transition-colors",
                mode === "replace"
                  ? "bg-background text-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              {isZh ? "替换为探测列表" : "Replace list"}
            </button>
          </div>

          {/* 替换模式差量提示（保留交集已有配置与别名，仅移除缺失的本地个人模型） */}
          {mode === "replace" ? (
            <div className="rounded-md border border-border bg-surface/60 px-3 py-2 text-xs text-foreground-subtle">
              <div>
                {isZh
                  ? `新增 ${diffSummary.addedCount} · 保留 ${diffSummary.keptCount} 个已有配置（含别名与参数） · 移除 ${diffSummary.removedModels.length} 个本地过期模型`
                  : `+${diffSummary.addedCount} new · keep ${diffSummary.keptCount} configured (aliases & settings preserved) · -${diffSummary.removedModels.length} removed`}
              </div>
              {diffSummary.removedModels.length > 0 ? (
                <div
                  className="mt-1 truncate font-mono text-[11px] text-destructive"
                  title={diffSummary.removedModels.join(", ")}
                >
                  {isZh ? "将移除：" : "Will remove: "}
                  {diffSummary.removedModels.slice(0, 4).join(", ")}
                  {diffSummary.removedModels.length > 4
                    ? ` …(+${diffSummary.removedModels.length - 4})`
                    : ""}
                </div>
              ) : null}
            </div>
          ) : null}

          {/* 搜索与快捷批量选择 */}
          <div className="flex items-center gap-2">
            <div className="relative flex-1">
              <SearchIcon className="absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={isZh ? "搜索已探测到的模型…" : "Search models…"}
                className="pl-8"
              />
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={handleSelectAllFiltered}
              className="shrink-0 text-xs"
            >
              <CheckSquareIcon className="mr-1 size-3.5" />
              {mode === "replace"
                ? isZh
                  ? "全选"
                  : "Select all"
                : isZh
                  ? "全选新模型"
                  : "Select all new"}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={handleDeselectAll}
              className="shrink-0 text-xs"
            >
              <SquareIcon className="mr-1 size-3.5" />
              {isZh ? "全不选" : "Deselect all"}
            </Button>
          </div>

          {/* 模型列表 */}
          <div className="rounded-md border border-input-border bg-input/50">
            <ScrollArea className="h-64 px-2 py-1">
              {filteredModels.length === 0 ? (
                <div className="flex h-48 items-center justify-center text-sm text-muted-foreground">
                  {isZh ? "未找到匹配的模型" : "No matching models"}
                </div>
              ) : (
                <div className="space-y-1 p-1">
                  {filteredModels.map((modelId) => {
                    const isExisting = existingModelIds.has(modelId);
                    const isChecked = selectedIds.has(modelId);

                    return (
                      <div
                        key={modelId}
                        onClick={() => toggleSelect(modelId)}
                        className={cn(
                          "flex cursor-pointer items-center justify-between rounded px-2.5 py-1.5 text-sm transition-colors select-none",
                          isChecked
                            ? "bg-primary/10 text-foreground"
                            : "hover:bg-muted text-foreground/80",
                        )}
                      >
                        <div className="flex items-center gap-2.5 overflow-hidden">
                          <Checkbox
                            checked={isChecked}
                            onCheckedChange={() => toggleSelect(modelId)}
                            onClick={(e) => e.stopPropagation()}
                          />
                          <span
                            className={cn(
                              "truncate font-mono text-xs",
                              isExisting && mode === "append" && "text-muted-foreground",
                            )}
                            title={modelId}
                          >
                            {modelId}
                          </span>
                        </div>
                        {isExisting && (
                          <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                            {isZh ? "已存在" : "Existing"}
                          </span>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </ScrollArea>
          </div>
        </div>

        <DialogFooter className="gap-2 sm:gap-0">
          <Button
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={isImporting}
          >
            {intl.formatMessage({ id: "common.cancel" })}
          </Button>
          <Button
            type="button"
            variant="default"
            onClick={handleConfirmImport}
            disabled={selectedCount === 0 || isImporting}
          >
            {isImporting && <Loader2Icon className="mr-1.5 size-4 animate-spin" />}
            {mode === "replace"
              ? diffSummary.removedModels.length > 0
                ? isZh
                  ? `确认替换 (${selectedCount}，移除 ${diffSummary.removedModels.length})`
                  : `Replace (${selectedCount}, -${diffSummary.removedModels.length})`
                : isZh
                  ? `确认替换 (${selectedCount})`
                  : `Replace (${selectedCount})`
              : isZh
                ? `导入已选 (${selectedCount})`
                : `Import (${selectedCount})`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
