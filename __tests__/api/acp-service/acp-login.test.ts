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
  geminiCliPackage,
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

describe("supportsAcpLogin", () => {
  it("covers Codex and Gemini CLI only", () => {
    expect(supportsAcpLogin("codex")).toBe(true);
    expect(supportsAcpLogin("gemini-cli")).toBe(true);
    expect(supportsAcpLogin("claude-code")).toBe(false);
    expect(supportsAcpLogin(undefined)).toBe(false);
  });

  it("signs in with the Gemini CLI the agent launches", () => {
    expect(geminiCliPackage()).toMatch(/^@google\/gemini-cli@\d/);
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
  fake("tmux", "exit 0");
  // The scripts park for 15 minutes; the watcher polls every second.
  fake("sleep", '[ "$1" = 900 ] || /bin/sleep 0.05');
  const state = (provider: string) =>
    join(home, ".cache", "acp-login", provider);
  for (const provider of ["codex", "gemini-cli"]) {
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
});
