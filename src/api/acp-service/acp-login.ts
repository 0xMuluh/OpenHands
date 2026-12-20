import { BashClient } from "@openhands/typescript-client/clients";
import { getAcpProvider as getClientAcpProvider } from "@openhands/typescript-client";
import { getAgentServerClientOptions } from "../agent-server-client-options";

/**
 * Subscription sign-in for ACP providers on the agent-server host, for
 * backends where nobody can open a terminal on that host (e.g. an agent-server
 * in a remote job). The provider's own CLI runs its own sign-in inside a tmux
 * session, so the flow can outlive a page reload, and Canvas only reads the
 * link (and code) it prints and, for Gemini, types back the code Google shows.
 *
 * - Codex: ``codex login --device-auth`` prints a link and a one-time code and
 *   writes ``~/.codex/auth.json`` once the user approves it.
 * - Gemini CLI: started with ``NO_BROWSER=true`` it prints a Google link and
 *   asks for the code Google shows. It runs with ``GEMINI_CLI_HOME`` pointing
 *   at a scratch home, so a cancelled sign-in never changes the real
 *   ``~/.gemini``; once the scratch home holds ``oauth_creds.json`` it is copied
 *   in and Google sign-in becomes the selected auth type.
 */

export const ACP_LOGIN_PROVIDERS = ["codex", "gemini-cli"] as const;
export type AcpLoginProvider = (typeof ACP_LOGIN_PROVIDERS)[number];

export function supportsAcpLogin(
  providerKey: string | null | undefined,
): providerKey is AcpLoginProvider {
  return (ACP_LOGIN_PROVIDERS as readonly string[]).includes(providerKey ?? "");
}

/** The Codex CLI that runs the device sign-in (the ACP registry only pins the
 * ``codex-acp`` wrapper, which has no login command); its ``auth.json`` is what
 * ``codex-acp`` reads. */
export const CODEX_CLI_PACKAGE = "@openai/codex@0.179.0";
const GEMINI_CLI_FALLBACK_PACKAGE = "@google/gemini-cli@0.46.0";

/** The Gemini CLI the agent itself launches, so the sign-in matches it. */
export function geminiCliPackage(): string {
  const command = getClientAcpProvider("gemini-cli")?.default_command ?? [];
  return (
    command.find((part) => part.startsWith("@google/gemini-cli@")) ??
    GEMINI_CLI_FALLBACK_PACKAGE
  );
}

const SOCKET = "acp-login";
const COMMAND_TIMEOUT_SECONDS = 20;
/** Google authorization codes are URL-safe tokens such as ``4/0Ab…``. */
const GEMINI_CODE_PATTERN = /^[A-Za-z0-9/_.-]{10,512}$/;

const session = (provider: AcpLoginProvider) => `acp-login-${provider}`;
const stateDir = (provider: AcpLoginProvider) =>
  `"$HOME/.cache/acp-login/${provider}"`;
const tmux = `tmux -L ${SOCKET}`;

// Merges ``security.auth.selectedType`` into Gemini's settings and refuses a
// file it cannot parse (it may hold comments) rather than overwrite it.
const SELECT_GOOGLE_LOGIN =
  'node -e \'const fs=require("fs"),p=process.argv[1];let s={};' +
  'if(fs.existsSync(p)){s=JSON.parse(fs.readFileSync(p,"utf8"))}' +
  "s.security=s.security||{};s.security.auth=s.security.auth||{};" +
  's.security.auth.selectedType="oauth-personal";' +
  'fs.writeFileSync(p,JSON.stringify(s,null,2)+"\\n")\'';

/** The script the tmux session runs (exported for tests). */
export function runScript(provider: AcpLoginProvider): string {
  const s = stateDir(provider);
  if (provider === "codex") {
    return [
      `npx -y ${CODEX_CLI_PACKAGE} login --device-auth`,
      `if [ $? -eq 0 ]; then echo done > ${s}/status; else echo failed > ${s}/status; fi`,
      "sleep 900",
    ].join("\n");
  }
  const home = `${s}/home`;
  return [
    `mkdir -p ${home}/.gemini && chmod 700 ${home}`,
    `echo '{"security":{"auth":{"selectedType":"oauth-personal"}}}' > ${home}/.gemini/settings.json`,
    "(",
    `  while [ ! -s ${home}/.gemini/oauth_creds.json ]; do sleep 1; done; sleep 1`,
    '  mkdir -p "$HOME/.gemini" &&',
    `  cp ${home}/.gemini/oauth_creds.json "$HOME/.gemini/oauth_creds.json" &&`,
    '  chmod 600 "$HOME/.gemini/oauth_creds.json" &&',
    `  { [ ! -f ${home}/.gemini/google_accounts.json ] || cp ${home}/.gemini/google_accounts.json "$HOME/.gemini/"; } &&`,
    `  ${SELECT_GOOGLE_LOGIN} "$HOME/.gemini/settings.json"`,
    `  if [ $? -eq 0 ]; then echo done > ${s}/status; else echo failed > ${s}/status; fi`,
    `  rm -rf ${home}`,
    `  ${tmux} kill-session -t ${session(provider)}`,
    ") &",
    "watcher=$!",
    `(cd ${home} && NO_BROWSER=true GEMINI_CLI_HOME=${home} npx -y ${geminiCliPackage()} --skip-trust)`,
    // Gemini ended: let the watcher finish a login it saved, else it failed.
    `if [ -s ${home}/.gemini/oauth_creds.json ]; then wait $watcher; else kill $watcher 2>/dev/null; echo failed > ${s}/status; fi`,
    "sleep 900",
  ].join("\n");
}

/** Shell command that (re)starts the sign-in in a detached tmux session. */
export function startCommand(provider: AcpLoginProvider): string {
  const s = stateDir(provider);
  return [
    "command -v tmux >/dev/null 2>&1 || { echo ACP_LOGIN_NO_TMUX; exit 1; }",
    `${tmux} kill-session -t ${session(provider)} 2>/dev/null`,
    `rm -rf ${s} && mkdir -p ${s} && chmod 700 ${s}`,
    `cat > ${s}/run.sh <<'ACP_LOGIN_SCRIPT'\n${runScript(provider)}\nACP_LOGIN_SCRIPT`,
    `${tmux} new-session -d -s ${session(provider)} -x 500 -y 80 sh ${s}/run.sh`,
    "echo ACP_LOGIN_STARTED",
  ].join("\n");
}

/** Shell command that prints the session's screen and the sign-in result. */
export function readCommand(provider: AcpLoginProvider): string {
  const s = stateDir(provider);
  return [
    `${tmux} capture-pane -J -p -S -200 -t ${session(provider)} 2>/dev/null`,
    `echo "ACP_LOGIN_STATUS:$(cat ${s}/status 2>/dev/null)"`,
    `${tmux} has-session -t ${session(provider)} 2>/dev/null && echo ACP_LOGIN_ALIVE`,
  ].join("\n");
}

/** Shell command that stops the sign-in and removes its scratch files. */
export function cancelCommand(provider: AcpLoginProvider): string {
  return `${tmux} kill-session -t ${session(provider)} 2>/dev/null; rm -rf ${stateDir(provider)}`;
}

export function isValidGeminiCode(code: string): boolean {
  return GEMINI_CODE_PATTERN.test(code.trim());
}

/** Shell command that types Google's code into the waiting Gemini sign-in. */
export function submitCodeCommand(code: string): string {
  const trimmed = code.trim();
  if (!isValidGeminiCode(trimmed)) throw new Error("invalid code");
  const target = session("gemini-cli");
  return `${tmux} send-keys -t ${target} -l '${trimmed}' && ${tmux} send-keys -t ${target} Enter`;
}

export type AcpLoginState =
  | { state: "starting" }
  | {
      state: "waiting";
      url: string;
      userCode: string | null;
      needsCode: boolean;
    }
  | { state: "done" }
  | { state: "failed" }
  | { state: "idle" };

const LINKS: Record<AcpLoginProvider, RegExp> = {
  codex: /https:\/\/auth\.openai\.com\/codex\/device\S*/,
  "gemini-cli": /https:\/\/accounts\.google\.com\/o\/oauth2\/\S+/,
};

/** Reads what {@link readCommand} printed. */
export function parseLoginScreen(
  provider: AcpLoginProvider,
  output: string,
): AcpLoginState {
  const status = /ACP_LOGIN_STATUS:(\w*)/.exec(output)?.[1] ?? "";
  if (status === "done") return { state: "done" };
  if (status === "failed") return { state: "failed" };
  if (!output.includes("ACP_LOGIN_ALIVE")) return { state: "idle" };
  if (provider === "gemini-cli" && /Failed to authenticate/.test(output)) {
    return { state: "failed" };
  }
  const url = LINKS[provider].exec(output)?.[0];
  if (!url) return { state: "starting" };
  if (provider === "codex") {
    const userCode = /\b[A-Z0-9]{4}-[A-Z0-9]{4,6}\b/.exec(output)?.[0] ?? null;
    return userCode
      ? { state: "waiting", url, userCode, needsCode: false }
      : { state: "starting" };
  }
  return {
    state: "waiting",
    url,
    userCode: null,
    needsCode: output.includes("Enter the authorization code"),
  };
}

function text(out: { stdout?: string | null; stderr?: string | null }) {
  return `${out.stdout ?? ""}\n${out.stderr ?? ""}`;
}

class AcpLoginService {
  private static bash() {
    return new BashClient(getAgentServerClientOptions());
  }

  static async start(provider: AcpLoginProvider): Promise<void> {
    const out = await this.bash().executeCommand(
      startCommand(provider),
      undefined,
      COMMAND_TIMEOUT_SECONDS,
    );
    if (!text(out).includes("ACP_LOGIN_STARTED")) {
      throw new Error(
        text(out).includes("ACP_LOGIN_NO_TMUX")
          ? "tmux is not installed on the agent server"
          : "the sign-in did not start",
      );
    }
  }

  static async read(provider: AcpLoginProvider): Promise<AcpLoginState> {
    const out = await this.bash().executeCommand(
      readCommand(provider),
      undefined,
      COMMAND_TIMEOUT_SECONDS,
    );
    return parseLoginScreen(provider, text(out));
  }

  static async submitCode(code: string): Promise<void> {
    await this.bash().executeCommand(
      submitCodeCommand(code),
      undefined,
      COMMAND_TIMEOUT_SECONDS,
    );
  }

  static async cancel(provider: AcpLoginProvider): Promise<void> {
    await this.bash().executeCommand(
      cancelCommand(provider),
      undefined,
      COMMAND_TIMEOUT_SECONDS,
    );
  }
}

export default AcpLoginService;
