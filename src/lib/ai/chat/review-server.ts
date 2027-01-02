import { getHouseholdId } from "@/lib/auth/session";
import type { ProviderConfig } from "@/lib/ai/provider";
import { reviewReply, type ReviewTurn } from "./review-contract";

function endpoint(baseUrl: string, path: string) {
  return new URL(path, `${baseUrl.replace(/\/+$/, "")}/`);
}

export function usesNativeHarness(config: ProviderConfig | null) {
  const baseUrl = process.env.FINANCE_HARNESS_URL;
  if (config?.aiProvider !== "custom" || !config.aiBaseUrl || !baseUrl) return false;
  try {
    const ordinary = endpoint(config.aiBaseUrl, "chat/completions");
    const harness = endpoint(baseUrl, "v1/chat/completions");
    return ordinary.origin === harness.origin && ordinary.pathname === harness.pathname;
  } catch {
    return false;
  }
}

export function isFinanceHarnessHousehold(householdId: string) {
  const configured = process.env.FINANCE_TOOL_HOUSEHOLD_ID?.trim();
  return Boolean(configured && householdId === configured);
}

export async function reviewChatAccess(householdId?: string) {
  const baseUrl = process.env.FINANCE_HARNESS_URL;
  const apiKey = process.env.FINANCE_HARNESS_API_KEY;
  if (!baseUrl || !apiKey || !isFinanceHarnessHousehold(householdId ?? await getHouseholdId())) return null;
  return { baseUrl, apiKey };
}

export function sameOriginJson(request: Request): boolean {
  if (request.headers.get("content-type")?.split(";")[0].trim() !== "application/json") return false;
  if (["cross-site", "same-site"].includes(request.headers.get("sec-fetch-site") ?? "")) return false;
  const origin = request.headers.get("origin");
  return !origin || origin === new URL(request.url).origin ||
    origin === process.env.BETTER_AUTH_URL?.replace(/\/$/, "");
}

export async function sendReviewTurn(
  access: NonNullable<Awaited<ReturnType<typeof reviewChatAccess>>>,
  owner: string, conversation: string, turn: ReviewTurn,
) {
  const response = await fetch(endpoint(access.baseUrl, "v1/native-chat"), {
    method: "POST",
    headers: { Authorization: `Bearer ${access.apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({ ...turn, owner, conversation }),
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(turn.action === "status" ? 8_000 : 150_000),
  });
  if (!response.ok) return { status: response.status === 409 ? 409 : 502 } as const;
  const result = reviewReply.safeParse(await response.json());
  return result.success ? { status: 200, reply: result.data } as const : { status: 502 } as const;
}
