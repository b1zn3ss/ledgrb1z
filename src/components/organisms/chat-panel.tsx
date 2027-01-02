"use client";

import { useChat } from "@ai-sdk/react";
import { DefaultChatTransport, type UIMessage } from "ai";
import { useEffect, useRef, useState } from "react";
import { ListChecks, LoaderCircle, X, Sparkles } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { ChatMessage } from "@/components/molecules/chat-message";
import { ChatInput } from "@/components/molecules/chat-input";
import { ChatEmptyState } from "@/components/molecules/chat-empty-state";
import { ClassificationReview } from "@/components/molecules/classification-review";
import { reviewReply, type ReviewAction, type ReviewReply } from "@/lib/ai/chat/review-contract";

interface Props {
  hasAiConfigured: boolean;
  hasReviewChat: boolean;
}

type ReviewMessage = UIMessage<unknown, { review: ReviewReply }>;
const transport = new DefaultChatTransport<ReviewMessage>({ api: "/api/ai/chat" });

async function fetchReview(conversation: string, command: ReviewAction, signal?: AbortSignal) {
  const response = await fetch("/api/ai/review", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ conversation, command }), signal,
  });
  if (!response.ok) throw new Error("Review request failed");
  return reviewReply.parse(await response.json());
}

export function ChatPanel({ hasAiConfigured, hasReviewChat }: Props) {
  const [isOpen, setIsOpen] = useState(false);
  const [review, setReview] = useState<ReviewReply | null>(null);
  const [action, setAction] = useState<ReviewAction["action"] | null>(null);
  const [actionError, setActionError] = useState(false);
  const [pollError, setPollError] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const busy = useRef(false);
  const generation = useRef(0);

  const { id, messages, sendMessage, status, error } = useChat<ReviewMessage>({
    transport,
    onData(part) {
      if (part.type !== "data-review") return;
      const result = reviewReply.safeParse(part.data);
      if (result.success) setReview(result.data);
    },
  });

  const isLoading = status === "submitted" || status === "streaming";
  const running = review?.review?.status === "running";

  useEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
  }, [messages]);

  useEffect(() => {
    if (!isOpen || !running) return;
    const controller = new AbortController();
    let polling = false;
    const timer = window.setInterval(async () => {
      if (busy.current || polling) return;
      const started = generation.current;
      polling = true;
      try {
        const result = await fetchReview(id, { action: "status" }, controller.signal);
        if (started === generation.current && !controller.signal.aborted) {
          setReview((current) => ({ ...result, text: current?.text ?? "" }));
          setPollError(false);
        }
      } catch {
        if (!controller.signal.aborted && started === generation.current) setPollError(true);
      } finally {
        polling = false;
      }
    }, 1800);
    return () => {
      controller.abort();
      window.clearInterval(timer);
    };
  }, [id, isOpen, running]);

  async function run(command: ReviewAction): Promise<ReviewReply | null> {
    if (busy.current) return null;
    busy.current = true;
    generation.current += 1;
    setAction(command.action);
    setActionError(false);
    setPollError(false);
    try {
      const result = await fetchReview(id, command);
      setReview(result);
      return result;
    } catch {
      setActionError(true);
      return null;
    } finally {
      setAction(null);
      busy.current = false;
    }
  }

  async function handleSend(text: string) {
    if (busy.current) return;
    busy.current = true;
    generation.current += 1;
    setActionError(false);
    try {
      await sendMessage({ text }, { body: { reviewReplyTo: review?.turn ?? undefined } });
    } finally {
      busy.current = false;
    }
  }

  return (
    <>
      <Button
        size="icon"
        onClick={() => setIsOpen((value) => !value)}
        aria-expanded={isOpen}
        aria-controls="ledgr-assistant"
        aria-label={isOpen ? "Close AI assistant" : "Open AI assistant"}
        className="fixed right-4 bottom-5 z-50 size-12 rounded-full shadow-lg sm:right-6 sm:bottom-6 sm:size-14"
      >
        {isOpen ? <X className="size-5" /> : <Sparkles className="size-5" />}
      </Button>

      <div
        id="ledgr-assistant"
        role="dialog"
        aria-label="Ledgr assistant"
        inert={!isOpen}
        className={cn(
          "fixed z-50 flex min-h-0 flex-col overflow-hidden rounded-2xl border bg-background shadow-2xl",
          "inset-x-3 bottom-20 max-h-[calc(100dvh-6rem)] sm:inset-x-auto sm:right-6 sm:bottom-24",
          hasReviewChat ? "sm:w-[min(34rem,calc(100vw-3rem))]" : "sm:w-[25rem]",
          isOpen ? "visible" : "invisible",
        )}
      >
        <div className="flex shrink-0 items-center justify-between gap-2 border-b px-3 py-2.5 sm:px-4">
          <div className="flex items-center gap-2">
            <div className="grid size-8 place-items-center rounded-lg bg-primary/10">
              <Sparkles className="size-4 text-primary" />
            </div>
            <h2 className="text-sm font-semibold">Ledgr AI</h2>
          </div>
          <div className="flex items-center gap-1">
            {hasReviewChat && (!review?.review || review.expired) && (
              <Button variant="outline" size="sm" disabled={Boolean(action) || isLoading}
                onClick={() => void run({ action: "all" })}><ListChecks /> Review queue</Button>
            )}
            <Button variant="ghost" size="icon-sm" aria-label="Close chat" onClick={() => setIsOpen(false)}>
              <X />
            </Button>
          </div>
        </div>

        <div ref={scrollRef} className="min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain p-3 sm:p-4">
          {messages.length === 0 && !review?.review && !action &&
            <ChatEmptyState onSuggest={handleSend} hasAiConfigured={hasAiConfigured} />}
          {messages.map((message) => <ChatMessage key={message.id} message={message} />)}
          {review?.review && <ClassificationReview key={review.review.key} reply={review}
            busy={Boolean(action) || isLoading || actionError} run={run} />}
          {review?.expired && <p role="status" className="text-sm text-muted-foreground">This review expired. Start a new review to continue.</p>}
          {(action || isLoading) && <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
            <LoaderCircle aria-hidden="true" className="size-4 animate-spin" />
            {action === "apply" ? "Applying classifications…" : action === "retry" ? "Checking the same batch…" : "Working…"}
          </p>}
          {actionError && <p role="alert" className="rounded-lg border border-destructive/30 p-3 text-sm">
            I couldn’t verify the latest request.{" "}
            <Button size="sm" variant="outline" onClick={() => void run({ action: "status" })}>Refresh review</Button>
          </p>}
          {pollError && <p role="status" className="text-sm text-muted-foreground">Review updates are temporarily delayed.</p>}
          {error && !isLoading && <p role="alert" className="text-sm text-destructive">Chat is temporarily unavailable. You can check or refresh the review.</p>}
          {review?.text && messages.at(-1)?.parts.every((part) => part.type !== "text" || part.text !== review.text) &&
            <p role="status" className="text-sm text-muted-foreground">{review.text}</p>}
        </div>

        <ChatInput onSend={handleSend} isLoading={isLoading || Boolean(action) || actionError} />
      </div>
    </>
  );
}
