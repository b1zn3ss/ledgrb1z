import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { POST } from "./route";

const mocks = vi.hoisted(() => ({
  stream: vi.fn(), model: vi.fn(), household: vi.fn(), tools: { searchTransactions: {} },
}));
vi.mock("@/lib/auth/session", () => ({
  getSession: async () => ({ user: { id: "member" } }),
  getHouseholdId: mocks.household,
}));
vi.mock("@/lib/demo-mode", () => ({ guardDemoMode: async () => null }));
vi.mock("@/lib/ai/provider", () => ({ createUserModel: mocks.model }));
vi.mock("@/lib/ai/chat/tools", () => ({ financialTools: () => mocks.tools }));
vi.mock("@/lib/ai/chat/system-prompt", () => ({ buildSystemPrompt: async () => "Existing finance instructions" }));
vi.mock("ai", async (importOriginal) => ({
  ...await importOriginal<typeof import("ai")>(),
  streamText: mocks.stream,
  toUIMessageStream: () => new ReadableStream({ start: (controller) => controller.close() }),
}));

const fetchHarness = vi.fn();
const request = (overrides: { id?: string; trigger?: string; reviewReplyTo?: string; text?: string } = {}) => new Request("https://ledgr.example/api/ai/chat", {
  method: "POST", headers: { "Content-Type": "application/json", Origin: "https://ledgr.example" },
  body: JSON.stringify({
    id: "test-chat", ...overrides, messages: [{ id: "user-turn", role: "user", parts: [
      { type: "text", text: overrides.text ?? "How much did I spend this month?" },
    ] }],
  }),
});

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("FINANCE_HARNESS_URL", "http://harness.internal:8000");
  vi.stubEnv("FINANCE_HARNESS_API_KEY", "test-server-key");
  vi.stubEnv("FINANCE_TOOL_HOUSEHOLD_ID", "household");
  vi.stubEnv("AI_PROVIDER", "custom");
  vi.stubEnv("AI_MODEL", "finance-assistant");
  vi.stubEnv("AI_BASE_URL", "http://HARNESS.internal:8000/v1/");
  vi.stubEnv("AI_API_KEY", "test-server-key");
  vi.stubEnv("AI_TOOL_CALLING", "true");
  vi.stubGlobal("fetch", fetchHarness);
  mocks.household.mockResolvedValue("household");
  mocks.model.mockReturnValue("existing-model");
  mocks.stream.mockReturnValue({ stream: {} });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

function reviewReply(handled: boolean) {
  return Response.json({
    version: 1, turn: "a".repeat(32), text: "**Spending this month: $40**", handled,
    review: null, expired: false, writesEnabled: true, categories: [],
  });
}

it("answers ordinary finance questions through native chat when the custom provider is the same harness", async () => {
  fetchHarness.mockResolvedValue(reviewReply(true));
  const response = await POST(request());
  expect(response.status).toBe(200);
  const stream = await response.text();
  expect(stream).toContain('"type":"data-review"');
  expect(stream).toContain("**Spending this month: $40**");
  expect(stream).not.toContain("test-server-key");
  expect(fetchHarness).toHaveBeenCalledOnce();
  const [url, options] = fetchHarness.mock.calls[0];
  expect(url.href).toBe("http://harness.internal:8000/v1/native-chat");
  expect(JSON.parse(options.body)).toMatchObject({ action: "message", delegateOther: false, owner: "member" });
  expect(mocks.model).not.toHaveBeenCalled();
});

it.each([
  ["same service", "http://harness.internal:8000", "household"],
  ["ordinary-only harness", "", "household"],
  ["missing household configuration", "http://harness.internal:8000", ""],
])("rejects ordinary harness chat outside the authorized household (%s)", async (_, url, configuredHousehold) => {
  vi.stubEnv("FINANCE_HARNESS_URL", url);
  vi.stubEnv("FINANCE_TOOL_HOUSEHOLD_ID", configuredHousehold);
  mocks.household.mockResolvedValue("different-household");
  expect((await POST(request())).status).toBe(403);
  expect(fetchHarness).not.toHaveBeenCalled();
  expect(mocks.model).not.toHaveBeenCalled();
});

it("blocks a shared harness fallback when native chat cannot accept the turn", async () => {
  expect((await POST(request({ trigger: "regenerate-message" }))).status).toBe(400);
  expect(fetchHarness).not.toHaveBeenCalled();
  fetchHarness.mockResolvedValue(reviewReply(false));
  expect((await POST(request())).status).toBe(502);
  expect(fetchHarness).toHaveBeenCalledOnce();
  expect(mocks.model).not.toHaveBeenCalled();
});

it("does not bypass missing native credentials via the shared custom provider", async () => {
  vi.stubEnv("FINANCE_HARNESS_API_KEY", "");
  expect((await POST(request())).status).toBe(502);
  expect(fetchHarness).not.toHaveBeenCalled();
  expect(mocks.model).not.toHaveBeenCalled();
});

it.each([409, 500])("does not replay a failed native review or approval as ordinary chat (%s)", async (status) => {
  fetchHarness.mockResolvedValue(new Response(null, { status }));
  const response = await POST(request({ text: "Apply these changes." }));
  expect(response.status).toBe(status === 409 ? 409 : 502);
  expect(fetchHarness).toHaveBeenCalledOnce();
  expect(mocks.model).not.toHaveBeenCalled();
});

it("does not delegate to a separate provider when native chat times out", async () => {
  vi.stubEnv("AI_BASE_URL", "https://separate.example/v1");
  vi.stubEnv("AI_MODEL", "separate-model");
  fetchHarness.mockRejectedValue(new Error("upstream timeout"));
  expect((await POST(request({ text: "Review my queue." }))).status).toBe(502);
  expect(fetchHarness).toHaveBeenCalledOnce();
  expect(mocks.model).not.toHaveBeenCalled();
});

it("delegates after a successful handoff to a separate provider on another path of the same origin", async () => {
  vi.stubEnv("AI_BASE_URL", "http://harness.internal:8000/separate/v1");
  vi.stubEnv("AI_MODEL", "separate-model");
  fetchHarness.mockResolvedValue(reviewReply(false));
  expect((await POST(request())).status).toBe(200);
  expect(fetchHarness).toHaveBeenCalledOnce();
  expect(JSON.parse(fetchHarness.mock.calls[0][1].body)).toMatchObject({ delegateOther: true });
  expect(mocks.stream).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    model: "existing-model", tools: mocks.tools, instructions: "Existing finance instructions",
  }));
});

it("keeps the separate provider available to households outside the native harness", async () => {
  vi.stubEnv("AI_BASE_URL", "https://separate.example/v1");
  vi.stubEnv("AI_MODEL", "separate-model");
  mocks.household.mockResolvedValue("different-household");
  expect((await POST(request())).status).toBe(200);
  expect(fetchHarness).not.toHaveBeenCalled();
  expect(mocks.model).toHaveBeenCalledOnce();
});
