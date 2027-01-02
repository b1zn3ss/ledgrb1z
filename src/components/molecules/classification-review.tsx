"use client";

import { useState } from "react";
import { ChevronLeft, ChevronRight, ListChecks, LoaderCircle } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "@/components/ui/select";
import { MAX_PREVIEW_ITEMS, type ReviewAction, type ReviewReply } from "@/lib/ai/chat/review-contract";
import { centsToSignedDisplay } from "@/lib/money";

const labels = {
  recommended: "Suggested", uncertain: "Uncertain", abstained: "Abstained",
  failed: "Needs retry", unavailable: "Needs fresh review", applied: "Applied",
} as const;
const approvalTitles = {
  ready: "Ready to apply", pending: "Applying classifications", retry: "Write outcome pending",
  applied: "Classifications confirmed", conflict: "Review conflict", cancelled: "Preview discarded",
} as const;

function displayAmount(amount: number, currency: string): string {
  if (/^[A-Za-z]{3}$/.test(currency)) return centsToSignedDisplay(amount, currency);
  const sign = amount > 0 ? "+" : "";
  return `${sign}${(amount / 100).toFixed(2)} ${currency}`.trim();
}

interface Props {
  reply: ReviewReply;
  busy: boolean;
  run: (action: ReviewAction) => Promise<ReviewReply | null>;
}

export function ClassificationReview({ reply, busy, run }: Props) {
  const [selection, setSelection] = useState<Record<number, string | null>>({});
  const review = reply.review;
  if (!review) return null;
  const { approval, counts, query } = review;
  const completed = approval?.assignments.filter((item) => item.status !== null).length ?? 0;
  const remainingId = approval?.remainingId;
  const previewId = approval?.id;
  const running = review.status === "running";
  const editable = reply.writesEnabled && !running && approval?.state !== "retry";
  const selected = Object.entries(selection).map(([number, categoryId]) => ({ number: Number(number), categoryId }));
  const available = review.rows.filter((row) => row.selectable && row.outcome === "recommended");
  const selectedPage = available.length > 0 && available.every((row) => row.number in selection);
  const grouped = Map.groupBy(reply.categories, (category) => category.group);

  function choose(number: number, checked: boolean, categoryId: string | null = null) {
    setSelection((current) => {
      const next = { ...current };
      if (checked) next[number] = categoryId;
      else delete next[number];
      return next;
    });
  }

  function togglePage() {
    setSelection((current) => {
      const next = { ...current };
      for (const row of available) {
        if (selectedPage) delete next[row.number];
        else if (!(row.number in next)) next[row.number] = null;
      }
      return next;
    });
  }

  async function preview() {
    const result = await run({ action: "prepare", items: selected });
    if (result?.review?.approval?.state === "ready" && result.review.approval.id !== approval?.id) setSelection({});
  }

  return (
    <section aria-label="Classification review" className="min-w-0 space-y-3">
      <Card size="sm">
        <CardHeader>
          <CardTitle className="flex items-center gap-2"><ListChecks className="size-4" /> {query ? "Queue matches" : "Classification review"}</CardTitle>
          <CardDescription aria-live="polite">
            {running && <LoaderCircle aria-hidden="true" className="mr-1 inline size-3 animate-spin" />}
            {running ? (review.retrying ? "Retrying unresolved items" : "Review in progress") :
              query ? "Queue search complete" :
              review.status === "exhausted" ? (review.coverageIncomplete ? "Review ended with incomplete coverage" : "Queue review complete") :
                review.status === "stopped" ? "Review stopped" :
                  review.status === "cancelled" ? "Review cancelled" : "Review paused"}
            {" · "}{review.seen} checked
            {review.totalUnreviewed !== null && ` · ${review.totalUnreviewed} in queue`}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {query ? <div className="flex flex-wrap gap-1.5">
            <Badge variant="secondary">{query.matched} matched</Badge>
            <Badge variant="outline">{query.eligible} eligible</Badge>
            <Badge variant="outline">{query.protected} protected or ineligible</Badge>
            {query.unassigned > 0 && <Badge variant="outline">{query.unassigned} without a category</Badge>}
          </div> : <div className="flex flex-wrap gap-1.5">
            <Badge variant="secondary">{counts.recommended} suggested</Badge>
            <Badge variant="outline" className="text-warning-foreground">{counts.uncertain} uncertain</Badge>
            <Badge variant="outline">{counts.abstained} abstained</Badge>
            {counts.applied > 0 && <Badge variant="outline">{counts.applied} applied</Badge>}
            {counts.failed + counts.unavailable > 0 && <Badge variant="outline">{counts.failed + counts.unavailable} unresolved</Badge>}
          </div>}
          <div className="flex flex-wrap gap-2">
            {running && <Button size="sm" variant="outline" disabled={busy} onClick={() => void run({ action: "cancel_review" })}>Stop review</Button>}
            {!running && ["paused", "cancelled"].includes(review.status) &&
              <Button size="sm" variant="outline" disabled={busy} onClick={() => void run({ action: "continue" })}>Continue review</Button>}
            {!running && counts.failed > 0 &&
              <Button size="sm" variant="outline" disabled={busy} onClick={() => void run({ action: "retry_review" })}>Retry unresolved</Button>}
            {!running && (review.status === "stopped" || (!query && counts.unavailable > 0) || approval?.state === "conflict") &&
              <Button size="sm" variant="outline" disabled={busy} onClick={() => void run({ action: "all" })}>Start fresh review</Button>}
          </div>
          <details className="text-xs text-muted-foreground">
            <summary className="cursor-pointer">Technical details</summary>
            <p className="mt-1">{review.pagesScanned} pages scanned. {review.detail}</p>
            {!reply.writesEnabled && <p>Classification writes are disabled.</p>}
          </details>
        </CardContent>
      </Card>

      {approval && (
        <Card size="sm" aria-label="Approval preview" className="border border-primary/20 bg-primary/5">
          <CardHeader>
            <CardTitle>{completed > 0 && ["conflict", "retry"].includes(approval.state)
              ? "Classifications partially completed" : approvalTitles[approval.state]}</CardTitle>
            <CardDescription>
              {approval.state === "ready" && "Check the category for each transaction before applying."}
              {approval.state === "retry" && "Retry to verify the last batch and continue the approved operation."}
              {approval.state === "conflict" && "The conflicting batch stopped execution. Completed assignments are recorded below."}
              {(approval.batchCount ?? 0) > 1 && (
                <span className="mt-1 block">{completed} of {approval.assignments.length} confirmed · {approval.batchCount} batches</span>
              )}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {approval.assignments.length > 0 && (
              <ul className="max-h-72 divide-y overflow-y-auto rounded-lg border bg-card">
                {approval.assignments.map((item) => (
                  <li key={item.number} className="space-y-1.5 px-3 py-2">
                    <div className="flex flex-wrap items-baseline justify-between gap-x-2">
                      <span className="min-w-0 break-words font-medium">{item.name}</span>
                      <span className="tabular-nums text-muted-foreground">{displayAmount(item.amountCents, item.currency)}</span>
                    </div>
                    <p className="break-words text-xs text-muted-foreground">
                      #{item.number} · {item.date} · <span className="font-medium text-foreground">{item.category}</span> · {item.group}
                      {item.status === "already_applied" && " · Already applied"}
                      {item.status === "applied" && " · Applied"}
                      {item.execution === "blocked" && " · Needs fresh review or correction"}
                      {item.execution === "unknown" && " · Outcome unverified"}
                      {item.execution === "pending" && approval.state === "conflict" && " · Not applied"}
                    </p>
                    {item.originalDescription && item.originalDescription !== item.name &&
                      <p className="break-words text-xs text-muted-foreground">{item.originalDescription}</p>}
                    {item.decisionId && <details className="text-xs text-muted-foreground">
                      <summary className="cursor-pointer">Decision details</summary>
                      <p className="break-all font-mono">{item.decisionId}</p>
                    </details>}
                  </li>
                ))}
              </ul>
            )}
            {previewId && approval.state === "ready" && (
              <div className="flex flex-wrap gap-2">
                <Button disabled={busy || !reply.writesEnabled}
                  onClick={() => void run({ action: "apply", previewId })}>
                  Apply {approval.assignments.length === 1 ? "classification" : `${approval.assignments.length} classifications`}
                </Button>
                <Button variant="outline" disabled={busy}
                  onClick={() => void run({ action: "cancel_preview", previewId })}>Cancel</Button>
              </div>
            )}
            {previewId && approval.state === "retry" &&
              <Button disabled={busy || !reply.writesEnabled}
                onClick={() => void run({ action: "retry", previewId })}>
                {(approval.batchCount ?? 0) > 1 ? "Retry and continue" : "Retry same batch"}
              </Button>}
            {remainingId && <Button variant="outline" disabled={busy || !reply.writesEnabled}
              onClick={() => void run({ action: "remaining", previewId: remainingId })}>Preview remaining assignments</Button>}
          </CardContent>
        </Card>
      )}

      {review.rows.length > 0 && (
        <Card size="sm">
          <CardHeader>
            <CardTitle>Transactions</CardTitle>
            <CardDescription>Page {review.page} of {review.pageCount}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {editable && (
              <div className="flex flex-wrap items-center gap-2">
                <Button size="sm" variant="outline" disabled={busy || available.length === 0} onClick={togglePage}>
                  {selectedPage ? "Clear page selection" : "Select suggested on page"}
                </Button>
                <Button size="sm" disabled={busy || selected.length === 0 || selected.length > MAX_PREVIEW_ITEMS} onClick={() => void preview()}>
                  Preview{selected.length > 0 ? ` (${selected.length})` : ""}
                </Button>
                {selected.length > MAX_PREVIEW_ITEMS && <p className="text-xs text-destructive" role="status">Choose up to {MAX_PREVIEW_ITEMS} transactions.</p>}
              </div>
            )}
            <ul className="divide-y overflow-hidden rounded-lg border">
              {review.rows.map((row) => (
                <li key={row.number} className="space-y-2 px-3 py-2.5">
                  <div className="flex min-w-0 gap-2">
                    {editable && row.selectable && row.outcome === "recommended" &&
                      <Checkbox className="mt-1" aria-label={`Select item ${row.number}: ${row.name}`}
                        disabled={busy} checked={row.number in selection}
                        onCheckedChange={(checked) => choose(row.number, checked)} />}
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-baseline justify-between gap-x-2">
                        <p className="min-w-0 break-words font-medium"><span className="text-muted-foreground">#{row.number}</span> {row.name}</p>
                        <span className="tabular-nums text-muted-foreground">{displayAmount(row.amountCents, row.currency)}</span>
                      </div>
                      <p className="break-words text-xs text-muted-foreground">{row.date}{row.merchant && row.merchant !== row.name ? ` · ${row.merchant}` : ""}</p>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant={row.outcome === "uncertain" ? "outline" : "secondary"}>{query && row.outcome === "recommended" ? "Matches criteria" :
                      query && row.priorOutcome === "protected" ? "Protected or ineligible" : labels[row.outcome]}</Badge>
                    {row.category && <span className="min-w-0 break-words text-xs">{row.category}</span>}
                  </div>
                  {editable && row.selectable && reply.categories.length > 0 && (
                    <Select value={selection[row.number] ?? null} disabled={busy}
                      onValueChange={(value) => choose(row.number, Boolean(value) || row.outcome === "recommended", value || null)}>
                      <SelectTrigger size="sm" className="max-w-full" aria-label={`Choose category for item ${row.number}`}>
                        <SelectValue placeholder={row.outcome === "recommended" ? "Change category" : "Choose a category"} />
                      </SelectTrigger>
                      <SelectContent>
                        {row.outcome === "recommended" && <SelectItem value="">Use suggestion</SelectItem>}
                        {[...grouped].map(([group, choices]) => (
                          <SelectGroup key={group}>
                            <SelectLabel>{group}</SelectLabel>
                            {choices.filter((choice) => !choice.isIncome || row.amountCents > 0).map((choice) =>
                              <SelectItem key={choice.id} value={choice.id}>{choice.name}</SelectItem>)}
                          </SelectGroup>
                        ))}
                      </SelectContent>
                    </Select>
                  )}
                  {editable && row.selectable && row.outcome !== "recommended" && row.number in selection &&
                    <Button variant="ghost" size="xs" disabled={busy} onClick={() => choose(row.number, false)}>Remove selection</Button>}
                  <details className="text-xs text-muted-foreground">
                    <summary className="cursor-pointer">Supporting evidence</summary>
                    {row.originalDescription && <p className="mt-1 break-words">Original description: {row.originalDescription}</p>}
                    {row.account && <p className="mt-1 break-words">Account: {row.account}</p>}
                    {row.currentCategory && <p className="mt-1 break-words">Current category: {row.currentCategory}</p>}
                    {row.reason && <p className="mt-1 break-words">{row.reason}</p>}
                    <p className="mt-1 break-words">{row.evidence}</p>
                  </details>
                </li>
              ))}
            </ul>
            {review.pageCount > 1 && (
              <div className="flex justify-between gap-2">
                <Button variant="outline" size="sm" disabled={busy || review.page === 1}
                  onClick={() => void run({ action: "results", page: review.page - 1 })}><ChevronLeft /> Previous</Button>
                <Button variant="outline" size="sm" disabled={busy || review.page >= review.pageCount}
                  onClick={() => void run({ action: "results", page: review.page + 1 })}>Next <ChevronRight /></Button>
              </div>
            )}
          </CardContent>
        </Card>
      )}
    </section>
  );
}
