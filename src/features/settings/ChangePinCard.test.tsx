import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CoreApiError } from "@/lib/core-api";

const { mockCoreApi } = vi.hoisted(() => ({
  mockCoreApi: {
    changePassword: vi.fn(),
  },
}));

vi.mock("@/lib/core-api", async () => {
  const actual = await vi.importActual<typeof import("@/lib/core-api")>("@/lib/core-api");
  return { ...actual, coreApi: mockCoreApi };
});

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { toast } from "sonner";
import { ChangePinCard } from "./ChangePinCard";

function renderCard() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <ChangePinCard />
    </QueryClientProvider>,
  );
}

function fill(value: string, label: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

describe("ChangePinCard", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCoreApi.changePassword.mockResolvedValue({ ok: true });
  });

  it("keeps the submit gated until all client checks pass", () => {
    renderCard();
    const submit = screen.getByRole("button", { name: "修改密码" });
    expect(submit).toBeDisabled();

    fill("1234", "当前数据密码");
    fill("abcd", "新数据密码");
    fill("abcd", "确认新数据密码");
    expect(submit).toBeDisabled();
    expect(screen.getByText("PIN 需为 4–8 位数字。")).toBeInTheDocument();

    fill("5678", "新数据密码");
    fill("5679", "确认新数据密码");
    expect(submit).toBeDisabled();
    expect(screen.getByText("两次输入的新密码不一致。")).toBeInTheDocument();

    fill("5678", "确认新数据密码");
    expect(submit).toBeEnabled();
  });

  it("submits through the confirm dialog, toasts and clears the fields", async () => {
    renderCard();
    fill("1234", "当前数据密码");
    fill("5678", "新数据密码");
    fill("5678", "确认新数据密码");
    fireEvent.click(screen.getByRole("button", { name: "修改密码" }));

    // Dialog gates the actual call.
    expect(mockCoreApi.changePassword).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "确认修改" }));

    await waitFor(() => expect(mockCoreApi.changePassword).toHaveBeenCalledWith("1234", "5678"));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("数据密码已更新，现有会话保持有效"));
    await waitFor(() => {
      expect(screen.getByLabelText("当前数据密码")).toHaveValue("");
      expect(screen.getByLabelText("新数据密码")).toHaveValue("");
      expect(screen.getByLabelText("确认新数据密码")).toHaveValue("");
    });
  });

  it("keeps the dialog open with an inline error on 401 (retry, never lockout)", async () => {
    mockCoreApi.changePassword.mockRejectedValue(new CoreApiError("invalid_password", 401, "密码不正确。"));
    renderCard();
    fill("9999", "当前数据密码");
    fill("5678", "新数据密码");
    fill("5678", "确认新数据密码");
    fireEvent.click(screen.getByRole("button", { name: "修改密码" }));
    fireEvent.click(screen.getByRole("button", { name: "确认修改" }));

    expect(await screen.findByText("当前密码不正确")).toBeInTheDocument();
    expect(toast.error).not.toHaveBeenCalled();
    // Entered values survive so the user can fix only the wrong field.
    expect(screen.getByLabelText("新数据密码")).toHaveValue("5678");
    expect(screen.getByRole("button", { name: "确认修改" })).toBeInTheDocument();
  });

  it("surfaces other failures via toast and closes the dialog", async () => {
    mockCoreApi.changePassword.mockRejectedValue(new CoreApiError("weak_password", 400, "新密码强度不足。"));
    renderCard();
    fill("1234", "当前数据密码");
    fill("5678", "新数据密码");
    fill("5678", "确认新数据密码");
    fireEvent.click(screen.getByRole("button", { name: "修改密码" }));
    fireEvent.click(screen.getByRole("button", { name: "确认修改" }));

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("新密码强度不足。"));
    await waitFor(() => expect(screen.queryByRole("button", { name: "确认修改" })).not.toBeInTheDocument());
  });
});
