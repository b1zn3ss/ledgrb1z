// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ClassificationReview } from "./classification-review";
import { reviewReply, reviewRequest, type ReviewReply } from "@/lib/ai/chat/review-contract";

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

it("keeps selections across pages and previews more than one write batch", () => {
  const run = vi.fn().mockResolvedValue(null);
  const resultPage = (page: number): ReviewReply => ({
    ...reply, review: {
      ...reply.review!, page, pageCount: 3, rows: Array.from({ length: 10 }, (_, index) => ({
        ...reply.review!.rows[0], number: (page - 1) * 10 + index + 1,
      })),
    },
  });
  const { rerender } = render(<ClassificationReview reply={resultPage(1)} busy={false} run={run} />);
  for (const page of [1, 2, 3]) {
    rerender(<ClassificationReview reply={resultPage(page)} busy={false} run={run} />);
    fireEvent.click(screen.getByRole("button", { name: "Select suggested on page" }));
  }
  fireEvent.click(screen.getByRole("button", { name: "Preview (30)" }));
  const command = reviewRequest.parse({ conversation: "test-chat", command: run.mock.calls[0][0] }).command;
  expect(command).toEqual({ action: "prepare", items: Array.from({ length: 30 }, (_, index) => ({
    number: index + 1, categoryId: null,
  })) });
});

it("shows a partial conflict and opens a new preview for the retained assignments", () => {
  const run = vi.fn().mockResolvedValue(null);
  const bulk = reviewReply.parse({ ...reply, review: {
    ...reply.review!, query: { matched: 28, eligible: 27, protected: 1, unassigned: 0 },
    approval: { id: null, remainingId: previewId, state: "conflict", batchCount: 2,
      assignments: Array.from({ length: 27 }, (_, index) => ({
        ...transaction, number: index + 1, category: "Salary", group: "Income",
        status: index < 25 ? "applied" : null, decisionId: index < 25 ? `decision-${index}` : null,
        execution: index < 25 ? "confirmed" : index === 25 ? "blocked" : "pending",
      })),
    },
  } });
  render(<ClassificationReview reply={bulk} busy={false} run={run} />);
  expect(screen.getByText("Classifications partially completed")).toBeTruthy();
  expect(screen.getByText("25 of 27 confirmed · 2 batches")).toBeTruthy();
  expect(screen.getByText("1 protected or ineligible")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Preview remaining assignments" }));
  expect(run).toHaveBeenCalledExactlyOnceWith({ action: "remaining", previewId });
});
