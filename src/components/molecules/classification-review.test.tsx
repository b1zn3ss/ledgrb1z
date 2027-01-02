// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ClassificationReview } from "./classification-review";
import type { ReviewReply } from "@/lib/ai/chat/review-contract";

const transaction = { number: 1, name: "Corner Store", amountCents: -1234, currency: "USD", date: "2026-12-01" };
const previewId = "a".repeat(32);
const reply: ReviewReply = {
  version: 1, turn: null, text: "", handled: true, expired: false, writesEnabled: true, categories: [],
  review: {
    key: "b".repeat(32), status: "exhausted", retrying: false, coverageIncomplete: false, pagesScanned: 1, seen: 2,
    totalUnreviewed: 2, counts: { recommended: 1, uncertain: 1, abstained: 0, failed: 0, unavailable: 0, applied: 0 },
    page: 1, pageCount: 1, detail: null, approval: null,
    rows: [
      { ...transaction, outcome: "recommended", merchant: null, category: "Groceries", selectable: true,
        reason: "Matches prior spending.", evidence: "Verified merchant history" },
      { ...transaction, number: 2, name: "Cafe", outcome: "uncertain", merchant: null, category: "Food",
        selectable: true, reason: "Limited history", evidence: "No previous matches" },
    ],
  },
};

afterEach(cleanup);

it("selects suggested transactions for a preview while leaving uncertain rows unselected", () => {
  const run = vi.fn().mockResolvedValue(null);
  render(<ClassificationReview reply={reply} busy={false} run={run} />);
  expect(screen.queryByRole("button", { name: /apply/i })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Select suggested on page" }));
  fireEvent.click(screen.getByRole("button", { name: "Preview (1)" }));
  expect(run).toHaveBeenCalledExactlyOnceWith({ action: "prepare", items: [{ number: 1, categoryId: null }] });
  expect(screen.getAllByText("Supporting evidence")).toHaveLength(2);
});

it("binds apply and cancel to a server preview and disables a second action while busy", () => {
  const run = vi.fn().mockResolvedValue(null);
  const pending: ReviewReply = { ...reply, review: {
    ...reply.review!, approval: { id: previewId, state: "ready", assignments: [
      { ...transaction, category: "Groceries", group: "Food", status: null, decisionId: null },
    ] },
  } };
  const { rerender } = render(<ClassificationReview reply={pending} busy={false} run={run} />);
  const card = screen.getByRole("region", { name: "Classification review" });
  fireEvent.click(within(card).getByRole("button", { name: "Apply classification" }));
  expect(run).toHaveBeenCalledWith({ action: "apply", previewId });
  fireEvent.click(within(card).getByRole("button", { name: "Cancel" }));
  expect(run).toHaveBeenCalledWith({ action: "cancel_preview", previewId });
  rerender(<ClassificationReview reply={pending} busy run={run} />);
  expect((within(card).getByRole("button", { name: "Apply classification" }) as HTMLButtonElement).disabled).toBe(true);
});

it("offers replay for uncertain write outcomes without offering a fresh apply", () => {
  const run = vi.fn().mockResolvedValue(null);
  render(<ClassificationReview reply={{ ...reply, review: {
    ...reply.review!, approval: { id: previewId, state: "retry", assignments: [
      { ...transaction, category: "Groceries", group: "Food", status: null, decisionId: null },
    ] },
  } }} busy={false} run={run} />);
  expect(screen.queryByRole("button", { name: "Apply classification" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Retry same batch" }));
  expect(run).toHaveBeenCalledExactlyOnceWith({ action: "retry", previewId });
});
