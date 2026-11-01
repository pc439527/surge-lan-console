import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useSurgeClientState } from "@/app/surge-client-context";
import { surgeKeys } from "@/lib/surge-keys";
import type { SurgeClient } from "@/api/surge-client";

const instances = new WeakMap<SurgeClient, number>();
let serial = 0;
export function useMacScope() {
  const state = useSurgeClientState();
  const client = state.client;
  if (client && !instances.has(client)) instances.set(client, ++serial);
  const identity = client ? instances.get(client)! : 0;
  return { ...state, scope: `${state.connectionId ?? "demo"}:${identity}`, identity,
    enabled: !!client && !state.missingKey && state.connection?.platform !== "ios" && state.connection?.platform !== "tvos" };
}
export function useMacQuery<T>(resource: string, read: (client: SurgeClient, signal: AbortSignal) => Promise<T>) {
  const state = useMacScope();
  const qc = useQueryClient();
  const queryKey = [...surgeKeys.root(state.connectionId), "mac", state.identity, resource];
  const query = useQuery({ queryKey, queryFn: ({ signal }) => read(state.client!, signal), enabled: state.enabled,
    retry: false, staleTime: Infinity, gcTime: 15 * 60_000, refetchOnWindowFocus: false, refetchOnReconnect: false });
  const refresh = async () => {
    state.client?.resetMacCapabilities();
    await query.refetch();
  };
  const invalidate = () => qc.invalidateQueries({ queryKey });
  return { ...query, refresh, invalidate, enabled: state.enabled };
}
