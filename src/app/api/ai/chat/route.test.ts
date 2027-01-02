import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { POST } from "./route";

const mocks = vi.hoisted(() => ({ stream: vi.fn(), tools: { searchTransactions: {} } }));
vi.mock("@/lib/auth/session", () => ({
  getSession: async () => ({ user: { id: "member" } }),
  getHouseholdId: async () => "household",
}));
vi.mock("@/lib/demo-mode", () => ({ guardDemoMode: async () => null }));
vi.mock("@/lib/ai/config", () => ({
  getAiConfig: () => ({ toolCalling: true }),
  createAiModel: () => "existing-model",
}));
vi.mock("@/lib/ai/chat/tools", () => ({ financialTools: () => mocks.tools }));
vi.mock("@/lib/ai/chat/system-prompt", () => ({ buildSystemPrompt: async () => "Existing finance instructions" }));
vi.mock("ai", async (importOriginal) => ({
  ...await importOriginal<typeof import("ai")>(),
  streamText: mocks.stream,
  toUIMessageStream: () => new ReadableStream({ start: (controller) => controller.close() }),
}));

const fetchHarness = vi.fn();
const request = () => new Request("https://ledgr.example/api/ai/chat", {
  method: "POST", headers: { "Content-Type": "application/json", Origin: "https://ledgr.example" },
  body: JSON.stringify({ id: "test-chat", messages: [{ id: "user-turn", role: "user", parts: [
    { type: "text", text: "What about this?" },
  ] }] }),
});

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("FINANCE_HARNESS_URL", "http://harness.internal:8000");
  vi.stubEnv("FINANCE_HARNESS_API_KEY", "test-server-key");
  vi.stubEnv("FINANCE_TOOL_HOUSEHOLD_ID", "household");
  vi.stubGlobal("fetch", fetchHarness);
  mocks.stream.mockReturnValue({ stream: {} });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it("streams validated review data through a data part alongside ordinary assistant text", async () => {
  fetchHarness.mockResolvedValue(Response.json({
    version: 1, turn: "a".repeat(32), text: "**Preview for review**", handled: true,
    review: null, expired: false, writesEnabled: true, categories: [],
  }));
  const response = await POST(request());
  expect(response.status).toBe(200);
  const stream = await response.text();
  expect(stream).toContain('"type":"data-review"');
  expect(stream).toContain("**Preview for review**");
  expect(stream).not.toContain("test-server-key");
  expect(mocks.stream).not.toHaveBeenCalled();
});

it("uses the existing provider and tools when the review agent delegates ordinary chat", async () => {
  fetchHarness.mockResolvedValue(Response.json({
    version: 1, turn: null, text: "", handled: false, review: null, expired: false, writesEnabled: false, categories: [],
  }));
  expect((await POST(request())).status).toBe(200);
  expect(mocks.stream).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    model: "existing-model", tools: mocks.tools, instructions: "Existing finance instructions",
  }));
});
