import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ExternalLink, Loader2 } from "lucide-react";
import { BrandButton } from "#/components/features/settings/brand-button";
import { SettingsInput } from "#/components/features/settings/settings-input";
import { CopyToClipboardButton } from "#/components/shared/buttons/copy-to-clipboard-button";
import { Typography } from "#/ui/typography";
import { I18nKey } from "#/i18n/declaration";
import { isValidGeminiCode } from "#/api/acp-service/acp-login";
import { useAcpLogin } from "#/hooks/use-acp-login";
import type { AcpAuthStatus } from "#/hooks/query/use-acp-auth-status";
import { copyToClipboard } from "#/utils/copy-to-clipboard";

/**
 * "Sign in with ChatGPT / Google" for Codex and Gemini CLI on a local backend:
 * runs the provider's own sign-in on the agent-server host (see
 * {@link useAcpLogin}) and shows the link and code it prints, so a login can be
 * made where nobody can open a terminal on that host. Renders nothing for other
 * providers, on cloud backends, and once the provider is signed in.
 */
export function AcpSubscriptionSignIn({
  providerKey,
  providerName,
  authStatus,
  testIdPrefix,
}: {
  providerKey: string;
  providerName: string;
  authStatus: AcpAuthStatus;
  testIdPrefix: string;
}) {
  const { t } = useTranslation("openhands");
  const login = useAcpLogin(providerKey);
  const [code, setCode] = useState("");
  const [codeRejected, setCodeRejected] = useState(false);
  const [copied, setCopied] = useState(false);
  const { state } = login;

  if (!login.available || state.state === "done") return null;
  const running = state.state === "starting" || state.state === "waiting";
  if (authStatus === "authenticated" && !running) return null;

  const isCodex = providerKey === "codex";

  const submit = async () => {
    if (!isValidGeminiCode(code)) {
      setCodeRejected(true);
      return;
    }
    setCodeRejected(false);
    await login.submitCode(code);
    setCode("");
  };

  const copyCode = async (userCode: string) => {
    setCopied(await copyToClipboard(userCode));
  };

  return (
    <section
      data-testid={`${testIdPrefix}-sign-in`}
      className="flex flex-col gap-3 rounded-xl border border-border bg-surface-raised p-4 text-sm"
    >
      <Typography.Paragraph size="sm" leading="5" className="text-tertiary-alt">
        {t(I18nKey.SETTINGS$ACP_LOGIN_DESCRIPTION, { provider: providerName })}
      </Typography.Paragraph>

      {state.state === "failed" && (
        <span
          data-testid={`${testIdPrefix}-sign-in-failed`}
          className="text-danger"
        >
          {t(I18nKey.SETTINGS$ACP_LOGIN_FAILED)}
        </span>
      )}

      {state.state === "starting" && (
        <div className="flex items-center gap-2 text-tertiary-light">
          <Loader2 className="size-4 shrink-0 animate-spin" aria-hidden />
          <span>{t(I18nKey.SETTINGS$ACP_LOGIN_STARTING)}</span>
        </div>
      )}

      {state.state === "waiting" && (
        <div
          data-testid={`${testIdPrefix}-sign-in-challenge`}
          className="flex flex-col gap-2 rounded-lg border border-border-subtle p-3"
        >
          <span>
            {t(
              isCodex
                ? I18nKey.SETTINGS$ACP_LOGIN_DEVICE_INSTRUCTIONS
                : I18nKey.SETTINGS$ACP_LOGIN_GOOGLE_INSTRUCTIONS,
            )}
          </span>
          {state.userCode && (
            <div className="flex items-center gap-2 rounded-lg bg-surface-deep px-3 py-2 font-mono text-base font-semibold text-contrast">
              <span
                data-testid={`${testIdPrefix}-sign-in-code`}
                className="flex-1 select-all tracking-auth-code"
              >
                {state.userCode}
              </span>
              <CopyToClipboardButton
                isHidden={false}
                isDisabled={false}
                onClick={() => copyCode(state.userCode ?? "")}
                mode={copied ? "copied" : "copy"}
              />
            </div>
          )}
          <a
            data-testid={`${testIdPrefix}-sign-in-link`}
            href={state.url}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 text-sm text-accent underline"
          >
            {t(I18nKey.SETTINGS$SUBSCRIPTION_OPEN_LOGIN)}
            <ExternalLink size={14} aria-hidden />
          </a>
          {state.needsCode ? (
            <>
              <SettingsInput
                testId={`${testIdPrefix}-sign-in-code-input`}
                label={t(I18nKey.SETTINGS$ACP_LOGIN_CODE_LABEL)}
                type="text"
                value={code}
                onChange={setCode}
              />
              {codeRejected && (
                <span className="text-danger">
                  {t(I18nKey.SETTINGS$ACP_LOGIN_INVALID_CODE)}
                </span>
              )}
            </>
          ) : (
            <span className="text-warning">
              {t(I18nKey.SETTINGS$ACP_LOGIN_WAITING)}
            </span>
          )}
        </div>
      )}

      <div className="flex flex-wrap gap-2">
        {!running && (
          <BrandButton
            testId={`${testIdPrefix}-sign-in-start`}
            type="button"
            variant="primary"
            isDisabled={login.busy}
            onClick={() => login.start()}
          >
            {t(
              isCodex
                ? I18nKey.SETTINGS$ACP_LOGIN_CHATGPT_BUTTON
                : I18nKey.SETTINGS$ACP_LOGIN_GOOGLE_BUTTON,
            )}
          </BrandButton>
        )}
        {state.state === "waiting" && state.needsCode && (
          <BrandButton
            testId={`${testIdPrefix}-sign-in-submit`}
            type="button"
            variant="primary"
            isDisabled={login.busy || code.trim() === ""}
            onClick={submit}
          >
            {t(I18nKey.SETTINGS$ACP_LOGIN_SUBMIT)}
          </BrandButton>
        )}
        {running && (
          <BrandButton
            testId={`${testIdPrefix}-sign-in-cancel`}
            type="button"
            variant="tertiary"
            isDisabled={login.busy}
            onClick={() => login.cancel()}
          >
            {t(I18nKey.BUTTON$CANCEL)}
          </BrandButton>
        )}
      </div>

      {login.error && <span className="text-danger">{login.error}</span>}
    </section>
  );
}
