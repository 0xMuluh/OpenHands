import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithProviders } from "test-utils";
import { AcpSubscriptionSignIn } from "#/components/features/settings/acp-subscription-sign-in";
import type { AcpLoginState } from "#/api/acp-service/acp-login";

const login = vi.hoisted(() => ({
  available: true,
  state: { state: "idle" } as AcpLoginState,
  busy: false,
  error: null as string | null,
  start: vi.fn(),
  submitCode: vi.fn(),
  cancel: vi.fn(),
}));
vi.mock("#/hooks/use-acp-login", () => ({
  useAcpLogins: (logins: string[]) => ({
    available: login.available,
    logins: logins.map((id) => ({ ...login, login: id })),
  }),
}));

function renderSignIn(providerKey: string, authStatus = "unauthenticated") {
  return renderWithProviders(
    <AcpSubscriptionSignIn
      providerKey={providerKey}
      providerName={providerKey}
      authStatus={authStatus as "unauthenticated" | "authenticated"}
      testIdPrefix="t"
    />,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  login.available = true;
  login.state = { state: "idle" };
  login.submitCode.mockResolvedValue(undefined);
});

describe("AcpSubscriptionSignIn", () => {
  it("offers the sign-in and starts it", async () => {
    renderSignIn("codex");
    await userEvent.click(screen.getByTestId("t-sign-in-start"));
    expect(login.start).toHaveBeenCalledOnce();
  });

  it("shows Codex's link and one-time code", () => {
    login.state = {
      state: "waiting",
      url: "https://auth.openai.com/codex/device",
      userCode: "ABCD-EF123",
      needsCode: false,
    };
    renderSignIn("codex");
    expect(screen.getByTestId("t-sign-in-code")).toHaveTextContent(
      "ABCD-EF123",
    );
    expect(screen.getByTestId("t-sign-in-link")).toHaveAttribute(
      "href",
      "https://auth.openai.com/codex/device",
    );
    expect(screen.queryByTestId("t-sign-in-start")).not.toBeInTheDocument();
    expect(screen.getByTestId("t-sign-in-cancel")).toBeInTheDocument();
  });

  it("sends Google's code and refuses one that is not a code", async () => {
    login.state = {
      state: "waiting",
      url: "https://accounts.google.com/o/oauth2/v2/auth?x=1",
      userCode: null,
      needsCode: true,
    };
    renderSignIn("gemini-cli");
    const input = screen.getByTestId("t-sign-in-code-input");

    await userEvent.type(input, "not a code");
    await userEvent.click(screen.getByTestId("t-sign-in-submit"));
    expect(login.submitCode).not.toHaveBeenCalled();

    await userEvent.clear(input);
    await userEvent.type(input, "4/0AbCdEfGhIjKl");
    await userEvent.click(screen.getByTestId("t-sign-in-submit"));
    expect(login.submitCode).toHaveBeenCalledWith("4/0AbCdEfGhIjKl");
  });

  it("tells Gemini CLI users which Google accounts its sign-in takes", () => {
    renderSignIn("gemini-cli");
    expect(screen.getByTestId("t-sign-in-note")).toHaveTextContent(
      "SETTINGS$ACP_LOGIN_GEMINI_CLI_NOTE",
    );
    renderSignIn("antigravity");
    expect(screen.getAllByTestId("t-sign-in-note")).toHaveLength(1);
  });

  it("offers Antigravity Sign in with Google and takes the page address Google lands on", async () => {
    renderSignIn("antigravity");
    expect(screen.getByTestId("t-sign-in-start")).toHaveTextContent(
      "SETTINGS$ACP_LOGIN_GOOGLE_BUTTON",
    );
    login.state = {
      state: "waiting",
      url: "https://accounts.google.com/o/oauth2/auth?x=1",
      userCode: null,
      needsCode: true,
    };
    renderSignIn("antigravity");
    const callback =
      "https://antigravity.google/oauth-callback?state=s&code=4%2F0AbCdEfGhIjKl";
    await userEvent.type(screen.getByTestId("t-sign-in-code-input"), callback);
    await userEvent.click(screen.getByTestId("t-sign-in-submit"));
    expect(login.submitCode).toHaveBeenCalledWith(callback);
  });

  it("says when the last sign-in failed", () => {
    login.state = { state: "failed" };
    renderSignIn("gemini-cli");
    expect(screen.getByTestId("t-sign-in-failed")).toBeInTheDocument();
    expect(screen.getByTestId("t-sign-in-start")).toBeInTheDocument();
  });

  it("renders nothing once signed in, or where the sign-in is not available", () => {
    const { container, unmount } = renderSignIn("codex", "authenticated");
    expect(container).toBeEmptyDOMElement();
    unmount();

    login.available = false;
    expect(renderSignIn("codex").container).toBeEmptyDOMElement();
  });

  it("offers OpenCode its ChatGPT, GitHub Copilot and SuperGrok sign-ins, also once signed in", async () => {
    renderSignIn("opencode", "authenticated");
    expect(
      screen.getByTestId("t-sign-in-opencode-chatgpt-start"),
    ).toHaveTextContent("SETTINGS$ACP_LOGIN_CHATGPT_BUTTON");
    expect(
      screen.getByTestId("t-sign-in-opencode-copilot-start"),
    ).toHaveTextContent("SETTINGS$ACP_LOGIN_COPILOT_BUTTON");
    expect(
      screen.getByTestId("t-sign-in-opencode-supergrok-start"),
    ).toHaveTextContent("SETTINGS$ACP_LOGIN_SUPERGROK_BUTTON");
    await userEvent.click(
      screen.getByTestId("t-sign-in-opencode-copilot-start"),
    );
    expect(login.start).toHaveBeenCalledOnce();
  });
});
