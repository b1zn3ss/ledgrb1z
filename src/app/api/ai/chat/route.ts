import {
  streamText,
  convertToModelMessages,
  UIMessage,
  isStepCount,
  toUIMessageStream,
  createUIMessageStreamResponse,
  createUIMessageStream,
} from "ai";
import { getSession, getHouseholdId } from "@/lib/auth/session";
import { guardDemoMode } from "@/lib/demo-mode";
import { getAiConfig, createAiModel } from "@/lib/ai/config";
import { financialTools } from "@/lib/ai/chat/tools";
import { reviewChatAccess, sameOriginJson, sendReviewTurn } from "@/lib/ai/chat/review-server";
import type { ReviewReply } from "@/lib/ai/chat/review-contract";
import { buildSystemPrompt } from "@/lib/ai/chat/system-prompt";

export const maxDuration = 150;

type ReviewMessage = UIMessage<unknown, { review: ReviewReply }>;

export async function POST(request: Request) {
  const session = await getSession();
  if (!session) {
    return Response.json({ error: "Not authenticated" }, { status: 401 });
  }

  const blocked = await guardDemoMode(session.user.id);
  if (blocked) {
    return Response.json(blocked, { status: 403 });
  }

  const body = await request.json().catch(() => null);
  if (!Array.isArray(body?.messages)) return Response.json({ error: "Invalid chat request." }, { status: 400 });
  const { messages }: { messages: UIMessage[] } = body;
  const config = getAiConfig();
  const access = await reviewChatAccess();
  if (access && typeof body.id === "string" && body.id.length >= 1 && body.id.length <= 128 &&
      body.trigger !== "regenerate-message" && messages.at(-1)?.role === "user") {
    if (!sameOriginJson(request)) return Response.json({ error: "Invalid chat origin." }, { status: 403 });
    const history = messages.slice(-20).flatMap((message) =>
      (message.role === "user" || message.role === "assistant") && Array.isArray(message.parts)
        ? [{ role: message.role, content: message.parts.flatMap((part) =>
          part?.type === "text" && typeof part.text === "string" ? [part.text] : []).join("\n") }]
        : [],
    );
    const replyTo = typeof body.reviewReplyTo === "string" && /^[0-9a-f]{32}$/.test(body.reviewReplyTo)
      ? body.reviewReplyTo : undefined;
    try {
      const result = await sendReviewTurn(access, session.user.id, body.id, {
        action: "message", messages: history, replyTo, delegateOther: Boolean(config),
      });
      if (result.status === 200 && result.reply.handled) {
        const reply = result.reply;
        return createUIMessageStreamResponse({
          stream: createUIMessageStream<ReviewMessage>({
            execute({ writer }) {
              writer.write({ type: "start" });
              writer.write({ type: "data-review", data: reply, transient: true });
              writer.write({ type: "text-start", id: "review-answer" });
              writer.write({ type: "text-delta", id: "review-answer", delta: reply.text });
              writer.write({ type: "text-end", id: "review-answer" });
              writer.write({ type: "finish" });
            },
          }),
        });
      }
      if (result.status === 409 || (result.status !== 200 && replyTo)) {
        return Response.json({ error: "The review assistant is busy or unavailable. Check the review before retrying." },
          { status: result.status });
      }
    } catch {
      if (replyTo) return Response.json({ error: "The review assistant is unavailable." }, { status: 502 });
    }
  }

  const model = createAiModel();

  if (!config || !model) {
    return Response.json(
      { error: "AI not configured. Set AI_PROVIDER and AI_MODEL in your .env file." },
      { status: 400 },
    );
  }


  const householdId = await getHouseholdId();
  const tools = config.toolCalling ? financialTools(householdId) : undefined;

  const result = streamText({
    model,
    instructions: await buildSystemPrompt(householdId),
    messages: await convertToModelMessages(messages),
    ...(tools ? { tools, stopWhen: isStepCount(5) } : {}),
    abortSignal: request.signal,
  });

  return createUIMessageStreamResponse({
    stream: toUIMessageStream({ stream: result.stream, tools }),
  });
}
