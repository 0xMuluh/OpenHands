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
 * - OpenCode: ``opencode auth login`` with the provider and method given, so it
 *   asks nothing, prints a device link and code (ChatGPT Plus/Pro, GitHub
 *   Copilot or SuperGrok) and saves the login in OpenCode's ``auth.json``.
 * - Antigravity: ``agy login --no-browser`` prints a Google link and asks for
 *   the code Google shows (or the whole page address it lands on); ``agy login
 *   --status`` then tells whether the login was saved.
 */

/** One sign-in Canvas can run; a provider may offer several. */
export const ACP_LOGINS = [
  "codex",
  "gemini-cli",
  "opencode-chatgpt",
  "opencode-copilot",
  "opencode-supergrok",
  "antigravity",
] as const;
export type AcpLogin = (typeof ACP_LOGINS)[number];

const PROVIDER_LOGINS: Record<string, readonly AcpLogin[]> = {
  codex: ["codex"],
  "gemini-cli": ["gemini-cli"],
  opencode: ["opencode-chatgpt", "opencode-copilot", "opencode-supergrok"],
  antigravity: ["antigravity"],
};

/** The sign-ins offered for an ACP provider (``acp_server``), in button order. */
export function acpLoginsFor(
  providerKey: string | null | undefined,
): readonly AcpLogin[] {
  return PROVIDER_LOGINS[providerKey ?? ""] ?? [];
}

export function supportsAcpLogin(
  providerKey: string | null | undefined,
): boolean {
  return acpLoginsFor(providerKey).length > 0;
}

/** The Codex CLI that runs the device sign-in (the ACP registry only pins the
 * ``codex-acp`` wrapper, which has no login command); its ``auth.json`` is what
 * ``codex-acp`` reads. */
export const CODEX_CLI_PACKAGE = "@openai/codex@0.179.0";
const GEMINI_CLI_FALLBACK_PACKAGE = "@google/gemini-cli@0.46.0";
const OPENCODE_FALLBACK_PACKAGE = "opencode-ai@1.18.23";

/** The package the agent itself launches, so the sign-in matches it. */
function registryPackage(
  provider: string,
  prefix: string,
  fallback: string,
): string {
  const command = getClientAcpProvider(provider)?.default_command ?? [];
  return command.find((part) => part.startsWith(prefix)) ?? fallback;
}

export function geminiCliPackage(): string {
  return registryPackage(
    "gemini-cli",
    "@google/gemini-cli@",
    GEMINI_CLI_FALLBACK_PACKAGE,
  );
}

export function opencodePackage(): string {
  return registryPackage("opencode", "opencode-ai@", OPENCODE_FALLBACK_PACKAGE);
}

/** ``opencode auth login`` provider id and method label for each sign-in. */
const OPENCODE_LOGINS = {
  "opencode-chatgpt": {
    provider: "openai",
    method: "ChatGPT Pro/Plus (headless)",
  },
  "opencode-copilot": {
    provider: "github-copilot",
    method: "Login with GitHub Copilot",
  },
  "opencode-supergrok": {
    provider: "xai",
    method: "SuperGrok Subscription",
  },
} as const;

const SOCKET = "acp-login";
const COMMAND_TIMEOUT_SECONDS = 20;
/** Google authorization codes are URL-safe tokens such as ``4/0Ab…``. */
const GOOGLE_CODE_PATTERN = /^[A-Za-z0-9/_.-]{10,512}$/;
/** Antigravity also takes the whole address Google sends the browser back to. */
const ANTIGRAVITY_CALLBACK_PATTERN =
  /^https:\/\/antigravity\.google\/oauth-callback\?[A-Za-z0-9/_.~%&=+-]{10,2048}$/;

/** The sign-ins that wait for a code pasted back from Google, and the line
 * each prints once it waits for it. */
const CODE_PROMPTS: Partial<Record<AcpLogin, string>> = {
  "gemini-cli": "Enter the authorization code",
  antigravity: "Paste the authorization code",
};

export function needsPastedCode(login: AcpLogin): boolean {
  return login in CODE_PROMPTS;
}

const session = (login: AcpLogin) => `acp-login-${login}`;
const stateDir = (login: AcpLogin) => `"$HOME/.cache/acp-login/${login}"`;
const OPENCODE_AUTH_FILE =
  '"${XDG_DATA_HOME:-$HOME/.local/share}/opencode/auth.json"';
const tmux = `tmux -L ${SOCKET}`;

// Merges ``security.auth.selectedType`` into Gemini's settings and refuses a
// file it cannot parse (it may hold comments) rather than overwrite it.
const SELECT_GOOGLE_LOGIN =
  'node -e \'const fs=require("fs"),p=process.argv[1];let s={};' +
  'if(fs.existsSync(p)){s=JSON.parse(fs.readFileSync(p,"utf8"))}' +
  "s.security=s.security||{};s.security.auth=s.security.auth||{};" +
  's.security.auth.selectedType="oauth-personal";' +
  'fs.writeFileSync(p,JSON.stringify(s,null,2)+"\\n")\'';

// Prints OpenCode's saved login for one provider (empty when there is none),
// so the script can tell a new login from one saved earlier: ``opencode auth
// login`` exits 0 even when the authorization fails.
const OPENCODE_ENTRY =
  'node -e \'const fs=require("fs");let a={};' +
  'try{a=JSON.parse(fs.readFileSync(process.argv[1],"utf8"))}catch{}' +
  'const e=a[process.argv[2]];process.stdout.write(e?JSON.stringify(e):"")\'';

function opencodeScript(login: keyof typeof OPENCODE_LOGINS): string {
  const s = stateDir(login);
  const { provider, method } = OPENCODE_LOGINS[login];
  const lines = [
    `before=$(${OPENCODE_ENTRY} ${OPENCODE_AUTH_FILE} ${provider})`,
  ];
  if (provider === "github-copilot") {
    // Copilot first asks GitHub.com or Enterprise; GitHub.com is the default.
    lines.push(
      "(",
      `  until ${tmux} capture-pane -p -t ${session(login)} | grep -q "deployment type"; do sleep 1; done`,
      `  ${tmux} send-keys -t ${session(login)} Enter`,
      ") &",
    );
  }
  lines.push(
    `(cd ${s} && npx -y ${opencodePackage()} auth login -p ${provider} -m '${method}')`,
    `after=$(${OPENCODE_ENTRY} ${OPENCODE_AUTH_FILE} ${provider})`,
    `if [ -n "$after" ] && [ "$after" != "$before" ]; then echo done > ${s}/status; else echo failed > ${s}/status; fi`,
    "sleep 900",
  );
  return lines.join("\n");
}

/** The script the tmux session runs (exported for tests). */
export function runScript(provider: AcpLogin): string {
  const s = stateDir(provider);
  if (provider in OPENCODE_LOGINS) {
    return opencodeScript(provider as keyof typeof OPENCODE_LOGINS);
  }
  if (provider === "antigravity") {
    return [
      `(cd ${s} && agy login --no-browser)`,
      `if agy login --status >/dev/null 2>&1; then echo done > ${s}/status; else echo failed > ${s}/status; fi`,
      "sleep 900",
    ].join("\n");
  }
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
export function startCommand(provider: AcpLogin): string {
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
export function readCommand(provider: AcpLogin): string {
  const s = stateDir(provider);
  return [
    `${tmux} capture-pane -J -p -S -200 -t ${session(provider)} 2>/dev/null`,
    `echo "ACP_LOGIN_STATUS:$(cat ${s}/status 2>/dev/null)"`,
    `${tmux} has-session -t ${session(provider)} 2>/dev/null && echo ACP_LOGIN_ALIVE`,
  ].join("\n");
}

/** Shell command that stops the sign-in and removes its scratch files. */
export function cancelCommand(provider: AcpLogin): string {
  return `${tmux} kill-session -t ${session(provider)} 2>/dev/null; rm -rf ${stateDir(provider)}`;
}

export function isValidGoogleCode(login: AcpLogin, code: string): boolean {
  const trimmed = code.trim();
  return (
    GOOGLE_CODE_PATTERN.test(trimmed) ||
    (login === "antigravity" && ANTIGRAVITY_CALLBACK_PATTERN.test(trimmed))
  );
}

/** Shell command that types Google's code into the waiting sign-in. */
export function submitCodeCommand(login: AcpLogin, code: string): string {
  const trimmed = code.trim();
  if (!needsPastedCode(login) || !isValidGoogleCode(login, trimmed)) {
    throw new Error("invalid code");
  }
  const target = session(login);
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

const OPENCODE_LINK = /(?<=Go to: )https:\/\/\S+/;
const GOOGLE_LINK = /https:\/\/accounts\.google\.com\/o\/oauth2\/\S+/;
const OPENCODE_CODE = /enter code: ([A-Za-z0-9-]{4,})/i;

const LINKS: Record<AcpLogin, RegExp> = {
  codex: /https:\/\/auth\.openai\.com\/codex\/device\S*/,
  "gemini-cli": GOOGLE_LINK,
  // OpenCode prints "Go to: <link>" and then "… enter code: <code>".
  "opencode-chatgpt": OPENCODE_LINK,
  "opencode-copilot": OPENCODE_LINK,
  "opencode-supergrok": OPENCODE_LINK,
  antigravity: GOOGLE_LINK,
};

/** Reads what {@link readCommand} printed. */
export function parseLoginScreen(
  provider: AcpLogin,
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
  if (!needsPastedCode(provider)) {
    const userCode =
      provider === "codex"
        ? (/\b[A-Z0-9]{4}-[A-Z0-9]{4,6}\b/.exec(output)?.[0] ?? null)
        : (OPENCODE_CODE.exec(output)?.[1] ?? null);
    return userCode
      ? { state: "waiting", url, userCode, needsCode: false }
      : { state: "starting" };
  }
  return {
    state: "waiting",
    url,
    userCode: null,
    needsCode: output.includes(CODE_PROMPTS[provider] as string),
  };
}

function text(out: { stdout?: string | null; stderr?: string | null }) {
  return `${out.stdout ?? ""}\n${out.stderr ?? ""}`;
}

class AcpLoginService {
  private static bash() {
    return new BashClient(getAgentServerClientOptions());
  }

  static async start(provider: AcpLogin): Promise<void> {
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

  static async read(provider: AcpLogin): Promise<AcpLoginState> {
    const out = await this.bash().executeCommand(
      readCommand(provider),
      undefined,
      COMMAND_TIMEOUT_SECONDS,
    );
    return parseLoginScreen(provider, text(out));
  }

  static async submitCode(login: AcpLogin, code: string): Promise<void> {
    await this.bash().executeCommand(
      submitCodeCommand(login, code),
      undefined,
      COMMAND_TIMEOUT_SECONDS,
    );
  }

  static async cancel(provider: AcpLogin): Promise<void> {
    await this.bash().executeCommand(
      cancelCommand(provider),
      undefined,
      COMMAND_TIMEOUT_SECONDS,
    );
  }
}

export default AcpLoginService;
