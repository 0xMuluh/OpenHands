import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import AcpLoginService, {
  supportsAcpLogin,
  type AcpLoginProvider,
  type AcpLoginState,
} from "#/api/acp-service/acp-login";
import { useActiveBackend } from "#/contexts/active-backend-context";
import { ACP_MODEL_DISCOVERY_QUERY_KEYS } from "#/hooks/query/query-keys";

const POLL_MS = 2_000;

/**
 * Drives the subscription sign-in of an ACP provider (see
 * {@link AcpLoginService}) on a local backend, the only kind whose agent-server
 * host keeps the provider's login. Reads the sign-in screen once on mount, so a
 * sign-in started before a reload is picked up again, and every two seconds
 * while it runs. When it finishes, the login probe and the provider's model
 * list are fetched again.
 */
export function useAcpLogin(providerKey: string | null | undefined) {
  const active = useActiveBackend();
  const queryClient = useQueryClient();
  const provider = supportsAcpLogin(providerKey) ? providerKey : null;
  const available = active.backend.kind === "local" && provider !== null;
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const query = useQuery<AcpLoginState, Error>({
    queryKey: ["acp-login", active.backend.id, provider],
    queryFn: () =>
      provider
        ? AcpLoginService.read(provider)
        : Promise.resolve<AcpLoginState>({ state: "idle" }),
    enabled: available,
    refetchInterval: (q) => {
      const state = q.state.data?.state;
      return state === "starting" || state === "waiting" ? POLL_MS : false;
    },
    refetchOnWindowFocus: false,
    retry: false,
  });

  const state: AcpLoginState = query.data ?? { state: "idle" };

  useEffect(() => {
    if (state.state !== "done") return;
    queryClient.invalidateQueries({ queryKey: ["acp-auth-status"] });
    queryClient.invalidateQueries({
      queryKey: ACP_MODEL_DISCOVERY_QUERY_KEYS.all,
    });
  }, [state.state, queryClient]);

  const run = async (action: (p: AcpLoginProvider) => Promise<void>) => {
    if (!provider) return;
    setBusy(true);
    setError(null);
    try {
      await action(provider);
      await query.refetch();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return {
    available,
    state,
    busy,
    error,
    start: () => run((p) => AcpLoginService.start(p)),
    submitCode: (code: string) => run(() => AcpLoginService.submitCode(code)),
    cancel: () => run((p) => AcpLoginService.cancel(p)),
  };
}
