import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { BashOutput } from "@openhands/typescript-client";
import AcpService from "#/api/acp-service/acp-service.api";

// Capture the command the service runs and control the BashOutput it sees.
const executeCommand = vi.hoisted(() => vi.fn());
const discoverModels = vi.hoisted(() => vi.fn());
vi.mock("@openhands/typescript-client/clients", () => ({
  BashClient: class {
    executeCommand = executeCommand;
  },
  ACPClient: class {
    discoverModels = discoverModels;
  },
}));
vi.mock("#/api/agent-server-client-options", () => ({
  getAgentServerClientOptions: () => ({
    host: "http://localhost",
    workingDir: "/",
  }),
}));

function bashOutput(partial: Partial<BashOutput>): BashOutput {
  return {
    id: "1",
    timestamp: "2026-01-01T00:00:00Z",
    command_id: "c1",
    order: 0,
    exit_code: 0,
    stdout: null,
    stderr: null,
    kind: "BashOutput",
    ...partial,
  } as BashOutput;
}

beforeEach(() => vi.clearAllMocks());

describe("AcpService.getAuthStatus", () => {
  describe("claude-code (claude auth status --json)", () => {
    it("runs the right command and maps loggedIn:true → authenticated", async () => {
      executeCommand.mockResolvedValue(
        bashOutput({
          stdout: JSON.stringify({ loggedIn: true, authMethod: "claude.ai" }),
        }),
      );
      await expect(AcpService.getAuthStatus("claude-code")).resolves.toBe(
        "authenticated",
      );
      expect(executeCommand).toHaveBeenCalledWith(
        "claude auth status --json",
        undefined,
        expect.any(Number),
      );
    });

    it("maps loggedIn:false (even with a non-zero exit) → unauthenticated", async () => {
      executeCommand.mockResolvedValue(
        bashOutput({
          stdout: JSON.stringify({ loggedIn: false }),
          exit_code: 1,
        }),
      );
      await expect(AcpService.getAuthStatus("claude-code")).resolves.toBe(
        "unauthenticated",
      );
    });

    it("→ unknown when the CLI is missing (exit 127, no JSON on stdout)", async () => {
      // The "no available ACP process / CLI not installed" path.
      executeCommand.mockResolvedValue(
        bashOutput({
          exit_code: 127,
          stderr: "env: claude: No such file or directory",
        }),
      );
      await expect(AcpService.getAuthStatus("claude-code")).resolves.toBe(
        "unknown",
      );
    });
  });

  describe("codex (codex login status)", () => {
    it("→ authenticated even though the CLI writes to stderr", async () => {
      executeCommand.mockResolvedValue(
        bashOutput({ stderr: "Logged in using ChatGPT\n" }),
      );
      await expect(AcpService.getAuthStatus("codex")).resolves.toBe(
        "authenticated",
      );
    });

    it("→ unauthenticated on 'Not logged in'", async () => {
      executeCommand.mockResolvedValue(
        bashOutput({ stderr: "Not logged in\n" }),
      );
      await expect(AcpService.getAuthStatus("codex")).resolves.toBe(
        "unauthenticated",
      );
    });

    it("→ unknown when the CLI is missing", async () => {
      executeCommand.mockResolvedValue(
        bashOutput({ exit_code: 127, stderr: "codex: command not found" }),
      );
      await expect(AcpService.getAuthStatus("codex")).resolves.toBe("unknown");
    });

    it("reads a saved auth.json when only codex-acp is installed", async () => {
      executeCommand.mockResolvedValue(bashOutput({}));
      await AcpService.getAuthStatus("codex");
      const command = executeCommand.mock.calls[0][0] as string;
      const codexHome = mkdtempSync(join(tmpdir(), "codex-probe-"));
      // A PATH without a codex binary, as in an image with only codex-acp.
      const probe = () =>
        execFileSync("sh", ["-c", command], {
          env: { PATH: "/usr/bin:/bin", CODEX_HOME: codexHome },
        }).toString();

      executeCommand.mockResolvedValue(bashOutput({ stdout: probe() }));
      await expect(AcpService.getAuthStatus("codex")).resolves.toBe("unknown");
      writeFileSync(join(codexHome, "auth.json"), "{}");
      executeCommand.mockResolvedValue(bashOutput({ stdout: probe() }));
      await expect(AcpService.getAuthStatus("codex")).resolves.toBe(
        "authenticated",
      );
    });
  });

  describe("gemini-cli (credentials file check)", () => {
    it("→ authenticated when the creds file is present", async () => {
      executeCommand.mockResolvedValue(bashOutput({ stdout: "present\n" }));
      await expect(AcpService.getAuthStatus("gemini-cli")).resolves.toBe(
        "authenticated",
      );
      // Probes the OAuth creds file, not a (nonexistent) gemini status command.
      expect(executeCommand.mock.calls[0][0]).toContain("oauth_creds.json");
    });

    it("→ unauthenticated when the creds file is absent", async () => {
      executeCommand.mockResolvedValue(bashOutput({ stdout: "absent\n" }));
      await expect(AcpService.getAuthStatus("gemini-cli")).resolves.toBe(
        "unauthenticated",
      );
    });
  });

  describe("antigravity (agy login --status)", () => {
    const probe = (agy: string | null) => {
      const bin = mkdtempSync(join(tmpdir(), "agy-probe-"));
      if (agy !== null) {
        writeFileSync(join(bin, "agy"), `#!/bin/sh\n${agy}\n`);
        chmodSync(join(bin, "agy"), 0o755);
      }
      return execFileSync("sh", ["-c", executeCommand.mock.calls[0][0]], {
        env: { PATH: `${bin}:/usr/bin:/bin` },
      }).toString();
    };

    it("reads the exit status of agy's own check", async () => {
      executeCommand.mockResolvedValue(bashOutput({ stdout: "absent\n" }));
      await expect(AcpService.getAuthStatus("antigravity")).resolves.toBe(
        "unauthenticated",
      );
      expect(probe("exit 0")).toBe("present\n");
      expect(probe("exit 1")).toBe("absent\n");
      // Without agy nothing is printed, which classifies as unknown.
      expect(probe(null)).toBe("");
      executeCommand.mockResolvedValue(bashOutput({ stdout: "" }));
      await expect(AcpService.getAuthStatus("antigravity")).resolves.toBe(
        "unknown",
      );
    });
  });

  describe("pi (auth.json entry or registry api key)", () => {
    it("→ authenticated when a credential is present", async () => {
      executeCommand.mockResolvedValue(bashOutput({ stdout: "present\n" }));
      await expect(AcpService.getAuthStatus("pi")).resolves.toBe(
        "authenticated",
      );
    });

    it("reports pi's seeded empty auth.json as absent", async () => {
      executeCommand.mockResolvedValue(bashOutput({ stdout: "absent\n" }));
      await AcpService.getAuthStatus("pi");
      const command = executeCommand.mock.calls[0][0] as string;
      const agentDir = mkdtempSync(join(tmpdir(), "pi-probe-"));
      const probe = (env: Record<string, string> = {}) =>
        execFileSync("sh", ["-c", command], {
          env: {
            PATH: process.env.PATH,
            PI_CODING_AGENT_DIR: agentDir,
            ...env,
          },
        })
          .toString()
          .trim();

      expect(probe()).toBe("absent");
      writeFileSync(join(agentDir, "auth.json"), "{}");
      expect(probe()).toBe("absent");
      expect(probe({ ANTHROPIC_API_KEY: "sk-ant-test" })).toBe("present");
      writeFileSync(
        join(agentDir, "auth.json"),
        JSON.stringify({ anthropic: { type: "api_key", key: "k" } }),
      );
      expect(probe()).toBe("present");
    });

    it("→ unauthenticated when no credential is present", async () => {
      executeCommand.mockResolvedValue(bashOutput({ stdout: "absent\n" }));
      await expect(AcpService.getAuthStatus("pi")).resolves.toBe(
        "unauthenticated",
      );
    });
  });

  it("→ unknown for an unprobeable provider, without running any command", async () => {
    await expect(AcpService.getAuthStatus("openhands")).resolves.toBe(
      "unknown",
    );
    expect(executeCommand).not.toHaveBeenCalled();
  });
});

describe("AcpService.discoverModels", () => {
  it("sends the built-in agent and the saved secrets by reference", async () => {
    discoverModels.mockResolvedValue({ current_model_id: "default" });

    await expect(
      AcpService.discoverModels("claude-code", ["ANTHROPIC_API_KEY"]),
    ).resolves.toEqual({ current_model_id: "default" });

    expect(discoverModels).toHaveBeenCalledWith({
      agent_settings: { agent_kind: "acp", acp_server: "claude-code" },
      secrets: {
        ANTHROPIC_API_KEY: expect.objectContaining({
          kind: "LookupSecret",
          url: "/api/settings/secrets/ANTHROPIC_API_KEY",
        }),
      },
    });
  });

  it("includes acp_command and acp_args when provided for a custom ACP server", async () => {
    discoverModels.mockResolvedValue({ current_model_id: "my-model" });

    await AcpService.discoverModels("custom", ["MY_KEY"], {
      command: ["my-acp", "--stdio"],
      args: ["--verbose"],
    });

    expect(discoverModels).toHaveBeenCalledWith({
      agent_settings: {
        agent_kind: "acp",
        acp_server: "custom",
        acp_command: ["my-acp", "--stdio"],
        acp_args: ["--verbose"],
      },
      secrets: {
        MY_KEY: expect.objectContaining({
          kind: "LookupSecret",
          url: "/api/settings/secrets/MY_KEY",
        }),
      },
    });
  });

  it("omits empty command and args arrays from the discovery payload", async () => {
    discoverModels.mockResolvedValue({ current_model_id: "default" });

    await AcpService.discoverModels("claude-code", [], {
      command: [],
      args: [],
    });

    expect(discoverModels).toHaveBeenCalledWith({
      agent_settings: { agent_kind: "acp", acp_server: "claude-code" },
      secrets: undefined,
    });
  });
});
