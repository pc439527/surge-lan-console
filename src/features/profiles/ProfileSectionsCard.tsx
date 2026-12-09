import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import CodeMirror from "@uiw/react-codemirror";
import { StreamLanguage } from "@codemirror/language";
import { properties } from "@codemirror/legacy-modes/mode/properties";
import { FileCode2, Loader2, Lock, Pencil, RefreshCw, Save } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/Card";
import { Drawer, DrawerBody, DrawerContent, DrawerDescription, DrawerHeader, DrawerTitle } from "@/components/ui/Drawer";
import { Skeleton } from "@/components/ui/Skeleton";
import { DataEmpty, ErrorStateView } from "@/components/data-state";
import { useSurgeClientState } from "@/app/surge-client-context";
import { SurgeError } from "@/api/errors";
import type { ProfileSectionSummary } from "@/api/types";
import { coreApi } from "@/lib/core-api";
import { surgeKeys } from "@/lib/surge-keys";
import { surgeDarkTheme, surgeLightTheme } from "@/lib/codemirror-theme";
import { useResolvedTheme } from "@/lib/theme";

/**
 * Profile Sections browser & safe optimistic-lock editor
 * (GET /v1/profiles/sections, GET/POST /v1/profiles/section — Mac 6.11+ / iOS & tvOS 6.1+).
 */
export function ProfileSectionsCard() {
  const { client, connectionId } = useSurgeClientState();
  const [editing, setEditing] = useState<ProfileSectionSummary | null>(null);

  const sectionsQuery = useQuery({
    queryKey: surgeKeys.profileSections(connectionId),
    queryFn: ({ signal }) => client!.getProfileSections(signal),
    enabled: !!client && typeof client.getProfileSections === "function",
    staleTime: 30_000,
    retry: false,
  });

  if (!client || typeof client.getProfileSections !== "function") return null;

  const unsupported = sectionsQuery.error instanceof SurgeError && sectionsQuery.error.kind === "unsupported";
  if (unsupported) return null;

  const sections = sectionsQuery.data ?? [];

  return (
    <>
      <Card>
        <CardHeader className="flex-row flex-wrap items-start justify-between gap-4">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <FileCode2 className="h-4 w-4 text-text-secondary" />
              <CardTitle>配置分节编辑</CardTitle>
              <Badge variant="muted">{sections.length} 个分节</Badge>
            </div>
            <p className="mt-1 text-xs text-text-tertiary">
              支持按分节安全修改并携带 revision 乐观锁校验（保留 #!include 文件结构与注释；保存前由 Surge 校验整份配置并自动重载）。
            </p>
          </div>
          <Button
            size="sm"
            variant="secondary"
            disabled={sectionsQuery.isFetching}
            onClick={() => void sectionsQuery.refetch()}
          >
            <RefreshCw className={`h-3.5 w-3.5 ${sectionsQuery.isFetching ? "animate-spin" : ""}`} />
            刷新分节
          </Button>
        </CardHeader>
        <CardContent>
          {sectionsQuery.isPending ? (
            <div className="space-y-2">
              <Skeleton className="h-12 w-full" />
              <Skeleton className="h-12 w-full" />
            </div>
          ) : sectionsQuery.isError ? (
            <ErrorStateView error={sectionsQuery.error} api="/v1/profiles/sections" compact onRetry={() => void sectionsQuery.refetch()} />
          ) : sections.length === 0 ? (
            <DataEmpty title="未返回配置分节" description="当前设备未列出可浏览的配置分节。" compact />
          ) : (
            <div className="grid gap-2 md:grid-cols-2 xl:grid-cols-3">
              {sections.map((section) => {
                const editable = section.editable !== false;
                return (
                  <div
                    key={section.name}
                    className="flex min-w-0 items-start justify-between gap-3 rounded-[12px] border border-border/60 bg-surface-tertiary/45 p-3"
                  >
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="truncate font-mono text-xs font-semibold text-text-primary">[{section.name}]</span>
                        <Badge variant={editable ? "success" : "muted"}>
                          {editable ? "可编辑" : "只读"}
                        </Badge>
                      </div>
                      {section.file && (
                        <p className="truncate font-mono text-[11px] text-text-tertiary" title={section.file}>
                          {section.file}
                        </p>
                      )}
                      {!editable && section.readonlyReason && (
                        <p className="line-clamp-2 text-[11px] text-text-tertiary">{section.readonlyReason}</p>
                      )}
                    </div>
                    <Button
                      size="sm"
                      variant={editable ? "secondary" : "ghost"}
                      className="shrink-0"
                      onClick={() => setEditing(section)}
                    >
                      {editable ? <Pencil className="h-3.5 w-3.5" /> : <Lock className="h-3.5 w-3.5" />}
                      {editable ? "编辑" : "查看"}
                    </Button>
                  </div>
                );
              })}
            </div>
          )}
        </CardContent>
      </Card>

      {editing && (
        <ProfileSectionEditorDrawer
          sectionName={editing.name}
          readOnly={editing.editable === false}
          readonlyReason={editing.readonlyReason ?? undefined}
          onClose={() => setEditing(null)}
        />
      )}
    </>
  );
}

export function ProfileSectionEditorDrawer({
  sectionName,
  readOnly = false,
  readonlyReason,
  onClose,
}: {
  sectionName: string;
  readOnly?: boolean;
  readonlyReason?: string;
  onClose: () => void;
}) {
  const { client, connectionId } = useSurgeClientState();
  const queryClient = useQueryClient();
  const resolvedTheme = useResolvedTheme();
  const [draft, setDraft] = useState("");
  const [revision, setRevision] = useState<string | undefined>(undefined);
  const [dirty, setDirty] = useState(false);

  const sectionQuery = useQuery({
    queryKey: surgeKeys.profileSection(connectionId, sectionName),
    queryFn: ({ signal }) => client!.getProfileSection(sectionName, signal),
    enabled: !!client && typeof client.getProfileSection === "function",
    staleTime: 0,
    retry: false,
  });

  useEffect(() => {
    if (sectionQuery.data) {
      setDraft(sectionQuery.data.content);
      setRevision(sectionQuery.data.revision);
      setDirty(false);
    }
  }, [sectionQuery.data]);

  const effectiveReadOnly = readOnly || sectionQuery.data?.editable === false;

  const saveMutation = useMutation({
    mutationFn: async () => {
      const result = await client!.saveProfileSection(sectionName, draft, revision);
      if (connectionId) {
        try {
          await coreApi.captureProfileSnapshot(connectionId);
        } catch {
          // Non-fatal: profile save succeeded on Surge even if history snapshot failed.
        }
      }
      return result;
    },
    onSuccess: async (result) => {
      if (result.revision) setRevision(result.revision);
      setDirty(false);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: surgeKeys.profile(connectionId) }),
        queryClient.invalidateQueries({ queryKey: surgeKeys.profileSections(connectionId) }),
        queryClient.invalidateQueries({ queryKey: surgeKeys.rules(connectionId) }),
        queryClient.invalidateQueries({ queryKey: ["core", "profile-history", connectionId] }),
      ]);
      toast.success(result.changed === false ? `[${sectionName}] 内容无变化` : `[${sectionName}] 已保存并重新加载`);
    },
    onError: (error) => {
      toast.error(error instanceof SurgeError ? error.message : "保存分节失败（请检查语法或刷新最新 revision）");
    },
  });

  return (
    <Drawer open onOpenChange={(open) => { if (!open && !saveMutation.isPending) onClose(); }}>
      <DrawerContent side="right" className="w-[min(760px,100vw)]">
        <DrawerHeader className="pr-12">
          <div className="flex flex-wrap items-center gap-2">
            <DrawerTitle className="font-mono">[{sectionName}]</DrawerTitle>
            <Badge variant={effectiveReadOnly ? "muted" : "info"}>
              {effectiveReadOnly ? "只读" : "可编辑"}
            </Badge>
            {revision && (
              <Badge variant="muted" className="font-mono text-[11px]">
                rev {revision.slice(0, 12)}
              </Badge>
            )}
          </div>
          <DrawerDescription>
            {sectionQuery.data?.file
              ? `文件：${sectionQuery.data.file} · 仅编辑该分节行（不含分节头 [${sectionName}]）`
              : `来源：/v1/profiles/section?name=${sectionName}`}
          </DrawerDescription>
          {readonlyReason && (
            <p className="mt-1 text-xs text-warning">{readonlyReason}</p>
          )}
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="secondary"
              disabled={sectionQuery.isFetching || saveMutation.isPending}
              onClick={() => void sectionQuery.refetch()}
            >
              <RefreshCw className={`h-3.5 w-3.5 ${sectionQuery.isFetching ? "animate-spin" : ""}`} />
              重新读取
            </Button>
            {!effectiveReadOnly && (
              <Button
                size="sm"
                disabled={!dirty || saveMutation.isPending || sectionQuery.isPending}
                onClick={() => saveMutation.mutate()}
              >
                {saveMutation.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
                校验并保存重载
              </Button>
            )}
          </div>
        </DrawerHeader>
        <DrawerBody className="p-0">
          {sectionQuery.isPending ? (
            <div className="p-5">
              <Skeleton className="h-[460px] w-full" />
            </div>
          ) : sectionQuery.isError ? (
            <div className="p-5">
              <ErrorStateView
                error={sectionQuery.error}
                api="/v1/profiles/section"
                compact
                onRetry={() => void sectionQuery.refetch()}
              />
            </div>
          ) : (
            <CodeMirror
              value={draft}
              onChange={(value) => {
                setDraft(value);
                setDirty(true);
              }}
              readOnly={effectiveReadOnly || saveMutation.isPending}
              extensions={[StreamLanguage.define(properties)]}
              height="clamp(420px, calc(100vh - 240px), 780px)"
              theme={resolvedTheme === "dark" ? surgeDarkTheme : surgeLightTheme}
              basicSetup={{ lineNumbers: true, foldGutter: false, highlightActiveLine: true }}
              style={{
                fontSize: 12,
                fontFamily: "SFMono-Regular, Menlo, Monaco, Consolas, monospace",
                color: "var(--text-primary)",
                backgroundColor: "transparent",
              }}
            />
          )}
        </DrawerBody>
      </DrawerContent>
    </Drawer>
  );
}
