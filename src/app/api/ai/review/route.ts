import { getSession } from "@/lib/auth/session";
import { guardDemoMode } from "@/lib/demo-mode";
import { reviewRequest } from "@/lib/ai/chat/review-contract";
import { reviewChatAccess, sameOriginJson, sendReviewTurn } from "@/lib/ai/chat/review-server";

export async function POST(request: Request) {
  const session = await getSession();
  if (!session) return Response.json({ error: "Sign in to continue." }, { status: 401 });
  if (!sameOriginJson(request) || await guardDemoMode(session.user.id)) {
    return Response.json({ error: "Review actions are unavailable." }, { status: 403 });
  }
  const input = reviewRequest.safeParse(await request.json().catch(() => null));
  if (!input.success) return Response.json({ error: "Invalid review action." }, { status: 400 });
  const access = await reviewChatAccess();
  if (!access) return Response.json({ error: "Review chat is unavailable for this household." }, { status: 403 });
  try {
    const result = await sendReviewTurn(access, session.user.id, input.data.conversation, input.data.command);
    if (result.status === 200) return Response.json(result.reply, { headers: { "Cache-Control": "no-store" } });
    if (result.status === 409) return Response.json({ error: "A review request is still in progress." }, { status: 409 });
  } catch {
    // Machine credentials and upstream errors stay on the server.
  }
  return Response.json({ error: "Could not reach the finance assistant. Check the review before trying again." }, { status: 502 });
}
