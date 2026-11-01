import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, MonitorSmartphone } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/Card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/Dialog";
import { Skeleton } from "@/components/ui/Skeleton";
import { ErrorStateView } from "@/components/data-state";
import { CoreApiError, coreApi, type CoreSession } from "@/lib/core-api";

const SESSIONS_KEY = ["core", "auth", "sessions"] as const;
// Session revocation is rare and manual — no polling; refetch after revoke.
const AUTH_STATE_KEY = ["core", "auth-state"] as const;

/**
 * Wave-4: 活动会话 (GET/DELETE /api/auth/sessions). Revoking the CURRENT
 * session locks this tab: the auth-state query is invalidated right away so
 * AuthGate re-locks immediately instead of waiting for the next window focus.
 */
export function SessionsCard() {
  const queryClient = useQueryClient();
  const sessions = useQuery({ queryKey: SESSIONS_KEY, queryFn: coreApi.listSessions, staleTime: 15_000 });
  const [revokeTarget, setRevokeTarget] = useState<CoreSession | null>(null);
  const revoke = useMutation({
    mutationFn: (session: CoreSession) => coreApi.revokeSession(session.sid),
    onSuccess: async (_result, session) => {
      setRevokeTarget(null);
      toast.success(session.current ? "当前会话已撤销" : "会话已撤销");
      await queryClient.invalidateQueries({ queryKey: SESSIONS_KEY });
      if (session.current) await queryClient.invalidateQueries({ queryKey: AUTH_STATE_KEY });
    },
    onError: (error) => toast.error(error instanceof CoreApiError ? error.message : "撤销会话失败"),
  });

  const rows = sessions.data?.sessions ?? [];

  return (
    <Card>
      <CardHeader>
        <CardTitle>活动会话</CardTitle>
        <p className="text-xs text-text-tertiary">当前持有数据密码解锁状态的浏览器会话；撤销后对应设备需重新输入数据 PIN。</p>
      </CardHeader>
      <CardContent className="divide-y divide-border/50 pt-1">
        {sessions.isLoading ? (
          <div className="space-y-2 py-1"><Skeleton className="h-12 w-full" /><Skeleton className="h-12 w-full" /></div>
        ) : sessions.isError ? (
          <ErrorStateView error={sessions.error} api="/api/auth/sessions" compact onRetry={() => sessions.refetch()} />
        ) : rows.length === 0 ? (
          <p className="py-4 text-center text-sm text-text-secondary">暂无活动会话。</p>
        ) : (
          rows.map((session) => (
            <div key={session.sid} className="flex items-center justify-between gap-3 py-3 first:pt-2 last:pb-2">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <MonitorSmartphone className="h-3.5 w-3.5 shrink-0 text-text-tertiary" aria-hidden="true" />
                  <span className="truncate font-mono text-xs text-text-primary">{session.ip || "未知来源"}</span>
                  {session.current && <Badge variant="info">当前</Badge>}
                </div>
                <p className="mt-0.5 text-[11px] text-text-tertiary">
                  创建 {new Date(session.createdAt).toLocaleString()} · 最近活跃 {new Date(session.lastSeenAt).toLocaleString()}
                </p>
              </div>
              <Button size="sm" variant="ghost" disabled={revoke.isPending} onClick={() => setRevokeTarget(session)} aria-label={`撤销 ${session.ip || "未知来源"} 的会话`}>
                撤销
              </Button>
            </div>
          ))
        )}
      </CardContent>

      <Dialog open={revokeTarget !== null} onOpenChange={(open) => !open && setRevokeTarget(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>撤销此会话？</DialogTitle>
            <DialogDescription>
              {revokeTarget?.current
                ? "这是当前标签页的会话：撤销后将立即锁定当前标签页，需要重新输入数据 PIN。"
                : "该设备上的会话将被立即撤销；如仍在使用，需要重新输入数据 PIN。"}
            </DialogDescription>
          </DialogHeader>
          {revokeTarget && (
            <p className="break-all rounded-[10px] bg-surface-tertiary/45 px-3 py-2 font-mono text-[11px] text-text-secondary">
              {revokeTarget.ip || "未知来源"} · 创建于 {new Date(revokeTarget.createdAt).toLocaleString()}
            </p>
          )}
          <DialogFooter>
            <Button variant="ghost" disabled={revoke.isPending} onClick={() => setRevokeTarget(null)}>取消</Button>
            <Button variant="destructive" disabled={revoke.isPending} onClick={() => revokeTarget && revoke.mutate(revokeTarget)}>
              {revoke.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
              确认撤销
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
