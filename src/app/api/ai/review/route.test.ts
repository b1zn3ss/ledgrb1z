import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "./route";

const mocks = vi.hoisted(() => ({ session: vi.fn(), household: vi.fn(), demo: vi.fn() }));
vi.mock("@/lib/auth/session", () => ({ getSession: mocks.session, getHouseholdId: mocks.household }));
vi.mock("@/lib/demo-mode", () => ({ guardDemoMode: mocks.demo }));

const previewId = "a".repeat(32);
const fetchHarness = vi.fn();
function request(command: unknown, origin = "https://ledgr.example") {
  return new Request("https://ledgr.example/api/ai/review", {
    method: "POST", headers: { "Content-Type": "application/json", Origin: origin },
    body: JSON.stringify({ conversation: "browser-chat", command }),
  });
}

describe("native review proxy", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubEnv("FINANCE_HARNESS_URL", "http://harness.internal:8000");
    vi.stubEnv("FINANCE_HARNESS_API_KEY", "test-server-key");
    vi.stubEnv("FINANCE_TOOL_HOUSEHOLD_ID", "configured-household");
    vi.stubEnv("BETTER_AUTH_URL", "");
    vi.stubGlobal("fetch", fetchHarness);
    mocks.session.mockResolvedValue({ user: { id: "authenticated-user" } });
    mocks.household.mockResolvedValue("configured-household");
    mocks.demo.mockResolvedValue(null);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("rejects unauthenticated, wrong-household, demo and cross-origin writes before proxying", async () => {
    const apply = { action: "apply", previewId };
    mocks.session.mockResolvedValueOnce(null);
    expect((await POST(request(apply))).status).toBe(401);
    mocks.household.mockResolvedValueOnce("different-household");
    expect((await POST(request(apply))).status).toBe(403);
    mocks.demo.mockResolvedValueOnce({ error: "Read-only demo" });
    expect((await POST(request(apply))).status).toBe(403);
    expect((await POST(request(apply, "https://other.example"))).status).toBe(403);
    expect(fetchHarness).not.toHaveBeenCalled();
  });

  it("only forwards server-authenticated identity and a validated preview token", async () => {
    const body = { version: 1, text: "Applied", turn: null, handled: true, review: null,
      expired: false, writesEnabled: true, categories: [] };
    fetchHarness.mockResolvedValue(Response.json(body));
    expect((await POST(request({ action: "apply", previewId: "apply from generated markup" }))).status).toBe(400);
    expect((await POST(request({ action: "apply", previewId, owner: "other-user" }))).status).toBe(400);
    const response = await POST(request({ action: "apply", previewId }));
    expect(await response.json()).toEqual(body);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(fetchHarness).toHaveBeenCalledOnce();
    const [url, options] = fetchHarness.mock.calls[0];
    expect(url.href).toBe("http://harness.internal:8000/v1/native-chat");
    expect(options.headers.Authorization).toBe("Bearer test-server-key");
    expect(options.redirect).toBe("error");
    expect(JSON.parse(options.body)).toEqual({
      action: "apply", previewId, owner: "authenticated-user", conversation: "browser-chat",
    });
  });

  it("rejects invalid upstream replies and preserves a busy status", async () => {
    fetchHarness.mockResolvedValueOnce(Response.json({ text: "Confirm this", token: "private-upstream-data" }));
    const invalid = await POST(request({ action: "status" }));
    expect(invalid.status).toBe(502);
    expect(await invalid.text()).not.toContain("private-upstream-data");
    fetchHarness.mockResolvedValueOnce(new Response(null, { status: 409 }));
    expect((await POST(request({ action: "status" }))).status).toBe(409);
  });
});
