import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  acpLoginsFor,
  geminiCliPackage,
  opencodePackage,
  isValidGeminiCode,
  parseLoginScreen,
  runScript,
  submitCodeCommand,
  supportsAcpLogin,
} from "#/api/acp-service/acp-login";

// What `codex login --device-auth` (0.179.0) prints, as tmux captures it.
const CODEX_SCREEN = `
Welcome to Codex [v0.179.0]
OpenAI's command-line coding agent

Follow these steps to sign in with ChatGPT using device code authorization:

1. Open this link in your browser and sign in to your account
   https://auth.openai.com/codex/device

2. Enter this one-time code (expires in 15 minutes)
   ABCD-EF123
ACP_LOGIN_STATUS:
ACP_LOGIN_ALIVE`;

// What the Gemini CLI (0.46.0) prints with NO_BROWSER=true.
const GEMINI_URL =
  "https://accounts.google.com/o/oauth2/v2/auth?redirect_uri=https%3A%2F%2Fcodeassist.google.com%2Fauthcode&access_type=offline&response_type=code&client_id=x";
const GEMINI_SCREEN = `Please visit the following URL to authorize the application:
${GEMINI_URL}
Enter the authorization code:
ACP_LOGIN_STATUS:
ACP_LOGIN_ALIVE`;

// What `opencode auth login -p … -m …` (1.18.23) prints for a device login.
const OPENCODE_CHATGPT_SCREEN = `┌  Add credential
│
●  Go to: https://auth.openai.com/codex/device
│
●  Enter code: ABCD-EF123
│
◒  Waiting for authorization...
ACP_LOGIN_STATUS:
ACP_LOGIN_ALIVE`;

const OPENCODE_COPILOT_SCREEN = `┌  Add credential
│
◇  Select GitHub deployment type
│  GitHub.com
│
●  Go to: https://github.com/login/device
│
●  Enter code: 1A2B-3C4D
│
◒  Waiting for authorization...
ACP_LOGIN_STATUS:
ACP_LOGIN_ALIVE`;

// xAI's device sign-in prints its own instructions line.
const OPENCODE_SUPERGROK_SCREEN = `┌  Add credential
│
●  Go to: https://accounts.x.ai/device?user_code=WXYZ-1234
│
●  Open https://accounts.x.ai/device on any device and enter code: WXYZ-1234
│
◒  Waiting for authorization...
ACP_LOGIN_STATUS:
ACP_LOGIN_ALIVE`;

describe("supportsAcpLogin", () => {
  it("covers Codex, Gemini CLI and OpenCode only", () => {
    expect(supportsAcpLogin("codex")).toBe(true);
    expect(supportsAcpLogin("gemini-cli")).toBe(true);
    expect(supportsAcpLogin("opencode")).toBe(true);
    expect(supportsAcpLogin("claude-code")).toBe(false);
    expect(supportsAcpLogin(undefined)).toBe(false);
  });

  it("offers OpenCode ChatGPT, GitHub Copilot and SuperGrok sign-ins", () => {
    expect(acpLoginsFor("opencode")).toEqual([
      "opencode-chatgpt",
      "opencode-copilot",
      "opencode-supergrok",
    ]);
    expect(acpLoginsFor("codex")).toEqual(["codex"]);
    expect(acpLoginsFor("pi")).toEqual([]);
  });

  it("signs in with the Gemini CLI and OpenCode the agent launches", () => {
    expect(geminiCliPackage()).toMatch(/^@google\/gemini-cli@\d/);
    expect(opencodePackage()).toMatch(/^opencode-ai@\d/);
  });
});

describe("parseLoginScreen", () => {
  it("reads Codex's link and one-time code", () => {
    expect(parseLoginScreen("codex", CODEX_SCREEN)).toEqual({
      state: "waiting",
      url: "https://auth.openai.com/codex/device",
      userCode: "ABCD-EF123",
      needsCode: false,
    });
  });

  it("reads Gemini's link and asks for Google's code", () => {
    expect(parseLoginScreen("gemini-cli", GEMINI_SCREEN)).toEqual({
      state: "waiting",
      url: GEMINI_URL,
      userCode: null,
      needsCode: true,
    });
  });

  it("reads OpenCode's ChatGPT link and code", () => {
    expect(
      parseLoginScreen("opencode-chatgpt", OPENCODE_CHATGPT_SCREEN),
    ).toEqual({
      state: "waiting",
      url: "https://auth.openai.com/codex/device",
      userCode: "ABCD-EF123",
      needsCode: false,
    });
  });

  it("reads OpenCode's GitHub Copilot link and code", () => {
    expect(
      parseLoginScreen("opencode-copilot", OPENCODE_COPILOT_SCREEN),
    ).toEqual({
      state: "waiting",
      url: "https://github.com/login/device",
      userCode: "1A2B-3C4D",
      needsCode: false,
    });
  });

  it("reads OpenCode's SuperGrok link and code", () => {
    expect(
      parseLoginScreen("opencode-supergrok", OPENCODE_SUPERGROK_SCREEN),
    ).toEqual({
      state: "waiting",
      url: "https://accounts.x.ai/device?user_code=WXYZ-1234",
      userCode: "WXYZ-1234",
      needsCode: false,
    });
  });

  it("is starting while the CLI has printed no link yet", () => {
    expect(
      parseLoginScreen(
        "codex",
        "Need to install the following packages\nACP_LOGIN_STATUS:\nACP_LOGIN_ALIVE",
      ),
    ).toEqual({ state: "starting" });
  });

  it("reports the result the session wrote, and idle without a session", () => {
    expect(parseLoginScreen("codex", "ACP_LOGIN_STATUS:done")).toEqual({
      state: "done",
    });
    expect(parseLoginScreen("gemini-cli", "ACP_LOGIN_STATUS:failed")).toEqual({
      state: "failed",
    });
    expect(parseLoginScreen("codex", "ACP_LOGIN_STATUS:")).toEqual({
      state: "idle",
    });
  });

  it("reports a refused Google code as failed", () => {
    expect(
      parseLoginScreen(
        "gemini-cli",
        `${GEMINI_SCREEN}\nFailed to authenticate with authorization code: invalid_grant`,
      ),
    ).toEqual({ state: "failed" });
  });
});

describe("submitCodeCommand", () => {
  it("types an authorization code into the Gemini session", () => {
    const command = submitCodeCommand(" 4/0AbCd-efG_h.ij ");
    expect(command).toContain(
      "send-keys -t acp-login-gemini-cli -l '4/0AbCd-efG_h.ij'",
    );
    expect(command).toContain("Enter");
  });

  it.each(["abc'; rm -rf ~; '", "4/0Ab $(id)", "short", ""])(
    "refuses %j",
    (code) => {
      expect(isValidGeminiCode(code)).toBe(false);
      expect(() => submitCodeCommand(code)).toThrow();
    },
  );
});

/** Runs a session script with stand-ins for npx, tmux and sleep. */
function runWithFakes(script: string, npx: string) {
  const root = mkdtempSync(join(tmpdir(), "acp-login-"));
  const home = join(root, "home");
  const bin = join(root, "bin");
  mkdirSync(home);
  mkdirSync(bin);
  const fake = (name: string, body: string) => {
    writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  };
  fake("npx", npx);
  // OpenCode's Copilot sign-in waits for its deployment-type question.
  fake(
    "tmux",
    'case "$*" in *capture-pane*) echo "Select GitHub deployment type";; esac',
  );
  // The scripts park for 15 minutes; the watcher polls every second.
  fake("sleep", '[ "$1" = 900 ] || /bin/sleep 0.05');
  const state = (provider: string) =>
    join(home, ".cache", "acp-login", provider);
  for (const provider of [
    "codex",
    "gemini-cli",
    "opencode-chatgpt",
    "opencode-copilot",
    "opencode-supergrok",
  ]) {
    mkdirSync(state(provider), { recursive: true });
  }
  execFileSync("sh", ["-c", script], {
    env: { PATH: `${bin}:${process.env.PATH}`, HOME: home },
    timeout: 20_000,
  });
  return { home, state };
}

describe("runScript", () => {
  it("Codex: records done when the device login succeeds", () => {
    const { state } = runWithFakes(runScript("codex"), "exit 0");
    expect(readFileSync(join(state("codex"), "status"), "utf8").trim()).toBe(
      "done",
    );
  });

  it("Codex: records failed when the device login fails", () => {
    const { state } = runWithFakes(runScript("codex"), "exit 1");
    expect(readFileSync(join(state("codex"), "status"), "utf8").trim()).toBe(
      "failed",
    );
  });

  it("Gemini: copies the login and selects Google sign-in, keeping other settings", () => {
    const npx = [
      'mkdir -p "$GEMINI_CLI_HOME/.gemini"',
      `echo '{"access_token":"a","refresh_token":"r"}' > "$GEMINI_CLI_HOME/.gemini/oauth_creds.json"`,
    ].join("\n");
    const script = [
      'mkdir -p "$HOME/.gemini"',
      `echo '{"ui":{"theme":"dark"},"security":{"auth":{"selectedType":"gemini-api-key"}}}' > "$HOME/.gemini/settings.json"`,
      runScript("gemini-cli"),
    ].join("\n");
    const { home, state } = runWithFakes(script, npx);

    expect(
      readFileSync(join(state("gemini-cli"), "status"), "utf8").trim(),
    ).toBe("done");
    expect(
      JSON.parse(
        readFileSync(join(home, ".gemini", "oauth_creds.json"), "utf8"),
      ),
    ).toEqual({ access_token: "a", refresh_token: "r" });
    expect(
      JSON.parse(readFileSync(join(home, ".gemini", "settings.json"), "utf8")),
    ).toEqual({
      ui: { theme: "dark" },
      security: { auth: { selectedType: "oauth-personal" } },
    });
    // The scratch home with the token is gone.
    expect(existsSync(join(state("gemini-cli"), "home"))).toBe(false);
  });

  it("Gemini: leaves ~/.gemini untouched when no login was made", () => {
    const script = [
      'mkdir -p "$HOME/.gemini"',
      `echo '{"security":{"auth":{"selectedType":"gemini-api-key"}}}' > "$HOME/.gemini/settings.json"`,
      runScript("gemini-cli"),
    ].join("\n");
    const { home, state } = runWithFakes(script, "exit 1");

    expect(
      readFileSync(join(state("gemini-cli"), "status"), "utf8").trim(),
    ).toBe("failed");
    expect(existsSync(join(home, ".gemini", "oauth_creds.json"))).toBe(false);
    expect(
      JSON.parse(readFileSync(join(home, ".gemini", "settings.json"), "utf8")),
    ).toEqual({ security: { auth: { selectedType: "gemini-api-key" } } });
  });

  const OPENCODE_AUTH = join(".local", "share", "opencode", "auth.json");
  const saveOpencodeLogin = (provider: string, access: string) =>
    [
      'mkdir -p "$HOME/.local/share/opencode"',
      `echo '{"${provider}":{"type":"oauth","access":"${access}","refresh":"r","expires":1}}' > "$HOME/.local/share/opencode/auth.json"`,
    ].join("\n");

  it.each([
    ["opencode-chatgpt", "openai"],
    ["opencode-copilot", "github-copilot"],
    ["opencode-supergrok", "xai"],
  ])("%s: records done when OpenCode saves a new login", (login, provider) => {
    const { home, state } = runWithFakes(
      runScript(login as "opencode-chatgpt"),
      saveOpencodeLogin(provider, "new"),
    );
    expect(readFileSync(join(state(login), "status"), "utf8").trim()).toBe(
      "done",
    );
    expect(
      JSON.parse(readFileSync(join(home, OPENCODE_AUTH), "utf8"))[provider]
        .access,
    ).toBe("new");
  });

  it("OpenCode: records failed when the login ends without a new one", () => {
    // `opencode auth login` exits 0 even when the authorization fails.
    const script = [
      saveOpencodeLogin("openai", "old"),
      runScript("opencode-chatgpt"),
    ].join("\n");
    const { state } = runWithFakes(script, "exit 0");
    expect(
      readFileSync(join(state("opencode-chatgpt"), "status"), "utf8").trim(),
    ).toBe("failed");
  });
});
