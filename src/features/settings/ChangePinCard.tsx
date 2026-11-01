import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { KeyRound, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/Button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/Card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/Dialog";
import { Input } from "@/components/ui/Input";
import { CoreApiError, coreApi } from "@/lib/core-api";

// Same policy as the AuthGate setup pad (digits only, 4-8 chars).
const PIN_MIN = 4;
const PIN_MAX = 8;

function isPin(value: string): boolean {
  return new RegExp(`^\\d{${PIN_MIN},${PIN_MAX}}$`).test(value);
}

/**
 * Wave-4: 修改数据密码 (POST /api/auth/change-password). A wrong current PIN
 * (401) keeps the dialog open with an inline error so the user can retry —
 * the browser session stays valid and the user is never locked out.
 */
export function ChangePinCard() {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [inlineError, setInlineError] = useState<string | null>(null);

  const valid = isPin(current) && isPin(next) && next === confirm;

  const change = useMutation({
    mutationFn: () => coreApi.changePassword(current, next),
    onSuccess: () => {
      setConfirmOpen(false);
      setCurrent("");
      setNext("");
      setConfirm("");
      toast.success("数据密码已更新，现有会话保持有效");
    },
    onError: (error) => {
      if (error instanceof CoreApiError && error.status === 401) {
        // Retryable — keep the dialog and the entered values.
        setInlineError("当前密码不正确");
        return;
      }
      setConfirmOpen(false);
      toast.error(error instanceof CoreApiError ? error.message : "修改数据密码失败");
    },
  });

  const mismatch = confirm.length > 0 && next !== confirm;
  const formatHint = next.length > 0 && !isPin(next);

  return (
    <Card>
      <CardHeader>
        <CardTitle>修改数据密码</CardTitle>
        <p className="text-xs text-text-tertiary">用于解锁本地 SQLite 中的加密数据；修改后现有浏览器会话保持有效，下次解锁使用新密码。</p>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="grid gap-3 sm:grid-cols-3">
          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-text-secondary">当前密码</span>
            <Input
              type="password"
              inputMode="numeric"
              autoComplete="current-password"
              maxLength={PIN_MAX}
              value={current}
              onChange={(event) => setCurrent(event.target.value)}
              aria-label="当前数据密码"
            />
          </label>
          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-text-secondary">新密码</span>
            <Input
              type="password"
              inputMode="numeric"
              autoComplete="new-password"
              maxLength={PIN_MAX}
              value={next}
              onChange={(event) => setNext(event.target.value)}
              aria-label="新数据密码"
            />
          </label>
          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-text-secondary">确认新密码</span>
            <Input
              type="password"
              inputMode="numeric"
              autoComplete="new-password"
              maxLength={PIN_MAX}
              value={confirm}
              onChange={(event) => setConfirm(event.target.value)}
              aria-label="确认新数据密码"
              aria-invalid={mismatch}
            />
          </label>
        </div>
        <p className="min-h-4 text-[11px] text-warning" aria-live="polite">
          {formatHint ? `PIN 需为 ${PIN_MIN}–${PIN_MAX} 位数字。` : mismatch ? "两次输入的新密码不一致。" : ""}
        </p>
        <Button
          variant="secondary"
          disabled={!valid || change.isPending}
          onClick={() => {
            setInlineError(null);
            setConfirmOpen(true);
          }}
        >
          <KeyRound className="h-4 w-4" />
          修改密码
        </Button>
      </CardContent>

      <Dialog open={confirmOpen} onOpenChange={(open) => !change.isPending && setConfirmOpen(open)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>确认修改数据密码？</DialogTitle>
            <DialogDescription>
              修改后请牢记新密码；现有浏览器会话保持有效，其他已登录的浏览器下次操作时需重新解锁。
            </DialogDescription>
          </DialogHeader>
          {inlineError && (
            <div role="alert" className="rounded-sm border border-danger/20 bg-danger/5 px-3 py-2.5 text-sm text-danger">
              {inlineError}
            </div>
          )}
          <DialogFooter>
            <Button variant="ghost" disabled={change.isPending} onClick={() => setConfirmOpen(false)}>取消</Button>
            <Button disabled={change.isPending} onClick={() => change.mutate()}>
              {change.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <KeyRound className="h-4 w-4" />}
              确认修改
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
