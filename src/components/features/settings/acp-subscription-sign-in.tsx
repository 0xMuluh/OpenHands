import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ExternalLink, Loader2 } from "lucide-react";
import { BrandButton } from "#/components/features/settings/brand-button";
import { SettingsInput } from "#/components/features/settings/settings-input";
import { CopyToClipboardButton } from "#/components/shared/buttons/copy-to-clipboard-button";
import { Typography } from "#/ui/typography";
import { I18nKey } from "#/i18n/declaration";
import {
  acpLoginsFor,
  isValidGoogleCode,
  needsPastedCode,
  type AcpLogin,
} from "#/api/acp-service/acp-login";
import { useAcpLogins, type AcpLoginControl } from "#/hooks/use-acp-login";
import type { AcpAuthStatus } from "#/hooks/query/use-acp-auth-status";
import { copyToClipboard } from "#/utils/copy-to-clipboard";

const BUTTONS: Record<AcpLogin, I18nKey> = {
  codex: I18nKey.SETTINGS$ACP_LOGIN_CHATGPT_BUTTON,
  "gemini-cli": I18nKey.SETTINGS$ACP_LOGIN_GOOGLE_BUTTON,
  "opencode-chatgpt": I18nKey.SETTINGS$ACP_LOGIN_CHATGPT_BUTTON,
  "opencode-copilot": I18nKey.SETTINGS$ACP_LOGIN_COPILOT_BUTTON,
  "opencode-supergrok": I18nKey.SETTINGS$ACP_LOGIN_SUPERGROK_BUTTON,
  antigravity: I18nKey.SETTINGS$ACP_LOGIN_GOOGLE_BUTTON,
};

/** A line under the description for providers whose sign-in suits only some accounts. */
const NOTES: Partial<Record<string, I18nKey>> = {
  "gemini-cli": I18nKey.SETTINGS$ACP_LOGIN_GEMINI_CLI_NOTE,
};

/**
 * "Sign in with ChatGPT / Google / GitHub Copilot / SuperGrok" for Codex, Gemini CLI,
 * OpenCode and Antigravity on a local backend: runs the provider's own sign-in on the
 * agent-server host (see {@link useAcpLogins}) and shows the link and code it
 * prints, so a login can be made where nobody can open a terminal on that
 * host. Renders nothing for other providers, on cloud backends, and once the
 * provider is signed in. OpenCode offers one button per subscription and keeps
 * them while it is signed in, since a second subscription can be added.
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
  const { available, logins } = useAcpLogins(acpLoginsFor(providerKey));

  if (!available) return null;
  const single = logins.length === 1;
  const shown = logins.filter(({ state }) => {
    if (state.state === "done") return false;
    const running = state.state === "starting" || state.state === "waiting";
    return running || !single || authStatus !== "authenticated";
  });
  if (shown.length === 0) return null;
  const note = NOTES[providerKey];

  return (
    <section
      data-testid={`${testIdPrefix}-sign-in`}
      className="flex flex-col gap-3 rounded-xl border border-border bg-surface-raised p-4 text-sm"
    >
      <Typography.Paragraph size="sm" leading="5" className="text-tertiary-alt">
        {t(I18nKey.SETTINGS$ACP_LOGIN_DESCRIPTION, { provider: providerName })}
      </Typography.Paragraph>
      {note && (
        <Typography.Paragraph
          size="sm"
          leading="5"
          className="text-tertiary-alt"
          testId={`${testIdPrefix}-sign-in-note`}
        >
          {t(note)}
        </Typography.Paragraph>
      )}
      {shown.map((control) => (
        <AcpLoginBlock
          key={control.login}
          control={control}
          testId={
            single
              ? `${testIdPrefix}-sign-in`
              : `${testIdPrefix}-sign-in-${control.login}`
          }
        />
      ))}
    </section>
  );
}

function AcpLoginBlock({
  control,
  testId,
}: {
  control: AcpLoginControl;
  testId: string;
}) {
  const { t } = useTranslation("openhands");
  const [code, setCode] = useState("");
  const [codeRejected, setCodeRejected] = useState(false);
  const [copied, setCopied] = useState(false);
  const { state, login } = control;
  const running = state.state === "starting" || state.state === "waiting";

  const submit = async () => {
    if (!isValidGoogleCode(login, code)) {
      setCodeRejected(true);
      return;
    }
    setCodeRejected(false);
    await control.submitCode(code);
    setCode("");
  };

  const copyCode = async (userCode: string) => {
    setCopied(await copyToClipboard(userCode));
  };

  return (
    <>
      {state.state === "failed" && (
        <span data-testid={`${testId}-failed`} className="text-danger">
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
          data-testid={`${testId}-challenge`}
          className="flex flex-col gap-2 rounded-lg border border-border-subtle p-3"
        >
          <span>
            {t(
              needsPastedCode(login)
                ? I18nKey.SETTINGS$ACP_LOGIN_GOOGLE_INSTRUCTIONS
                : I18nKey.SETTINGS$ACP_LOGIN_DEVICE_INSTRUCTIONS,
            )}
          </span>
          {state.userCode && (
            <div className="flex items-center gap-2 rounded-lg bg-surface-deep px-3 py-2 font-mono text-base font-semibold text-contrast">
              <span
                data-testid={`${testId}-code`}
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
            data-testid={`${testId}-link`}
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
                testId={`${testId}-code-input`}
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
            testId={`${testId}-start`}
            type="button"
            variant="primary"
            isDisabled={control.busy}
            onClick={() => control.start()}
          >
            {t(BUTTONS[login])}
          </BrandButton>
        )}
        {state.state === "waiting" && state.needsCode && (
          <BrandButton
            testId={`${testId}-submit`}
            type="button"
            variant="primary"
            isDisabled={control.busy || code.trim() === ""}
            onClick={submit}
          >
            {t(I18nKey.SETTINGS$ACP_LOGIN_SUBMIT)}
          </BrandButton>
        )}
        {running && (
          <BrandButton
            testId={`${testId}-cancel`}
            type="button"
            variant="tertiary"
            isDisabled={control.busy}
            onClick={() => control.cancel()}
          >
            {t(I18nKey.BUTTON$CANCEL)}
          </BrandButton>
        )}
      </div>

      {control.error && <span className="text-danger">{control.error}</span>}
    </>
  );
}
