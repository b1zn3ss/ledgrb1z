import { z } from "zod";

export const MAX_PREVIEW_ITEMS = 250;

const token = z.string().regex(/^[0-9a-f]{32}$/);
const count = z.number().int().nonnegative();
const number = z.number().int().min(1).max(9999);
const transaction = z.object({
  number, name: z.string(), date: z.string(), currency: z.string(),
  amountCents: z.number().int(),
});
const outcome = z.enum(["recommended", "uncertain", "abstained", "failed", "unavailable", "applied"]);
const matchDetails = {
  originalDescription: z.string().optional(),
  account: z.string().optional(),
  currentCategory: z.string().nullable().optional(),
  priorOutcome: z.enum(["recommended", "uncertain", "abstained", "failed", "not_evaluated", "protected"]).optional(),
};
const row = transaction.extend({
  ...matchDetails,
  merchant: z.string().nullable(), outcome, category: z.string().nullable(),
  reason: z.string().nullable(), evidence: z.string(), selectable: z.boolean(),
});
const assignment = transaction.extend({
  ...matchDetails,
  execution: z.enum(["confirmed", "blocked", "unknown", "pending"]).optional(),
  category: z.string(), group: z.string(), decisionId: z.string().nullable(),
  status: z.enum(["applied", "already_applied"]).nullable(),
});
const approval = z.object({
  id: token.nullable(),
  state: z.enum(["ready", "pending", "retry", "applied", "conflict", "cancelled"]),
  assignments: z.array(assignment).max(MAX_PREVIEW_ITEMS),
  remainingId: token.nullable().optional(),
  completed: count.optional(),
  blocked: count.optional(),
  batchCount: count.optional(),
}).refine((value) => {
  const active = ["ready", "pending", "retry"].includes(value.state);
  if (active !== (value.id !== null)) return false;
  if (active && value.assignments.length === 0) return false;
  if (value.remainingId && value.state !== "conflict") return false;
  if (value.assignments.some((item) => (item.status === null) !== (item.decisionId === null))) return false;
  if (value.state === "ready" && value.assignments.some((item) => item.status !== null)) return false;
  return value.state !== "applied" || (
    value.assignments.length > 0 && value.assignments.every((item) => item.status && item.decisionId)
  );
});

export const reviewReply = z.object({
  version: z.literal(1), turn: token.nullable(), text: z.string(), handled: z.boolean(),
  expired: z.boolean(), writesEnabled: z.boolean(),
  review: z.object({
    key: token, status: z.enum(["running", "paused", "cancelled", "stopped", "exhausted"]),
    retrying: z.boolean(), coverageIncomplete: z.boolean(), pagesScanned: count, seen: count, totalUnreviewed: count.nullable(),
    counts: z.record(outcome, count), page: number, pageCount: number,
    query: z.object({ matched: count, eligible: count, protected: count, unassigned: count }).nullable().optional(),
    detail: z.string().nullable(), rows: z.array(row).max(10), approval: approval.nullable(),
  }).nullable(),
  categories: z.array(z.object({
    id: z.string().min(1).max(256), name: z.string(), group: z.string(), isIncome: z.boolean(),
  })),
});

const conversation = z.string().min(1).max(128);
const action = z.discriminatedUnion("action", [
  z.strictObject({ action: z.enum(["status", "all", "continue", "cancel_review", "retry_review"]) }),
  z.strictObject({ action: z.literal("results"), page: number }),
  z.strictObject({ action: z.enum(["apply", "cancel_preview", "retry", "remaining"]), previewId: token }),
  z.strictObject({ action: z.literal("prepare"), items: z.array(z.strictObject({
    number, categoryId: z.string().min(1).max(256).nullable(),
  })).min(1).max(MAX_PREVIEW_ITEMS) }),
]);

export const reviewRequest = z.strictObject({ conversation, command: action });
export type ReviewReply = z.infer<typeof reviewReply>;
export type ReviewAction = z.infer<typeof action>;
export type ReviewTurn = ReviewAction | {
  action: "message";
  messages: { role: "user" | "assistant"; content: string }[];
  replyTo?: string;
  delegateOther: boolean;
};
