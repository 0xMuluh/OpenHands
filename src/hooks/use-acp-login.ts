import { useEffect, useState } from "react";
import { useQueries, useQueryClient } from "@tanstack/react-query";
import AcpLoginService, {
  type AcpLogin,
  type AcpLoginState,
} from "#/api/acp-service/acp-login";
import { useActiveBackend } from "#/contexts/active-backend-context";
import { ACP_MODEL_DISCOVERY_QUERY_KEYS } from "#/hooks/query/query-keys";

const POLL_MS = 2_000;

export interface AcpLoginControl {
  login: AcpLogin;
  state: AcpLoginState;
  busy: boolean;
  error: string | null;
  start: () => Promise<void>;
  submitCode: (code: string) => Promise<void>;
  cancel: () => Promise<void>;
}

/**
 * Drives the subscription sign-ins of an ACP provider (see
 * {@link AcpLoginService}) on a local backend, the only kind whose agent-server
 * host keeps the provider's login. Reads each sign-in screen once on mount, so
 * a sign-in started before a reload is picked up again, and every two seconds
 * while it runs. When one finishes, the login probe and the provider's model
 * list are fetched again.
 */
export function useAcpLogins(logins: readonly AcpLogin[]) {
  const active = useActiveBackend();
  const queryClient = useQueryClient();
  const available = active.backend.kind === "local" && logins.length > 0;
  const [errors, setErrors] = useState<Partial<Record<AcpLogin, string>>>({});
  const [busy, setBusy] = useState(false);

  const queries = useQueries({
    queries: logins.map((login) => ({
      queryKey: ["acp-login", active.backend.id, login],
      queryFn: () => AcpLoginService.read(login),
      enabled: available,
      refetchInterval: (q: { state: { data?: AcpLoginState } }) => {
        const state = q.state.data?.state;
        return state === "starting" || state === "waiting" ? POLL_MS : false;
      },
      refetchOnWindowFocus: false,
      retry: false,
    })),
  });

  const states: AcpLoginState[] = queries.map(
    (q) => q.data ?? { state: "idle" },
  );
  const anyDone = states.some((s) => s.state === "done");

  useEffect(() => {
    if (!anyDone) return;
    queryClient.invalidateQueries({ queryKey: ["acp-auth-status"] });
    queryClient.invalidateQueries({
      queryKey: ACP_MODEL_DISCOVERY_QUERY_KEYS.all,
    });
  }, [anyDone, queryClient]);

  const run = async (
    index: number,
    action: (login: AcpLogin) => Promise<void>,
  ) => {
    const login = logins[index];
    setBusy(true);
    setErrors((current) => ({ ...current, [login]: undefined }));
    try {
      await action(login);
      await queries[index].refetch();
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      setErrors((current) => ({ ...current, [login]: message }));
    } finally {
      setBusy(false);
    }
  };

  const controls: AcpLoginControl[] = logins.map((login, index) => ({
    login,
    state: states[index],
    busy,
    error: errors[login] ?? null,
    start: () => run(index, (l) => AcpLoginService.start(l)),
    submitCode: (code: string) =>
      run(index, (l) => AcpLoginService.submitCode(l, code)),
    cancel: () => run(index, (l) => AcpLoginService.cancel(l)),
  }));

  return { available, logins: controls };
}
