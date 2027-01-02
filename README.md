<div align="center">

<img src="docs/images/logo.png" alt="Ledgr" width="120" />

# Ledgr

**Self-hostable personal finance app with automatic bank sync and AI agent support.**

[![License: AGPL v3](https://img.shields.io/badge/License-AGPL_v3-blue.svg)](https://www.gnu.org/licenses/agpl-3.0)
[![TypeScript](https://img.shields.io/badge/TypeScript-6.x-blue.svg)](https://www.typescriptlang.org/)
[![Next.js](https://img.shields.io/badge/Next.js-16-black.svg)](https://nextjs.org/)
[![Docker](https://img.shields.io/badge/Docker-ready-2496ED.svg)](https://www.docker.com/)
[![MCP](https://img.shields.io/badge/MCP-enabled-orange.svg)](https://modelcontextprotocol.io)

<img src="docs/images/hero.jpeg" alt="Ledgr Dashboard" width="800" />

</div>

---

Ledgr connects to your bank accounts through [Plaid](https://plaid.com) or [SimpleFIN](https://www.simplefin.org), automatically syncs and categorizes transactions, and gives you budgets, investment tracking, bill detection, and financial reports — all running on your own server with your own data.

It also exposes an [MCP](https://modelcontextprotocol.io) server, so AI assistants like Claude can query your finances through natural conversation.

```
You: "How much did I spend on dining out last month?"
Claude: Based on your transactions, you spent $342.18 on dining out in April...
```

<div align="center">
<img src="docs/images/mcp-demo.png" alt="Ledgr MCP demo in Claude Code" width="800" />
<br />
<em>Querying your finances from Claude Code via MCP</em>
</div>

## Features

- **Automatic bank sync** — connect 12,000+ banks via Plaid (real-time webhook sync or scheduled polling), or via SimpleFIN if you'd rather not use a Plaid developer account
- **Smart categorization** — four-tier pipeline: your rules > merchant defaults > Plaid categories > AI fallback
- **Budgets** — set monthly budgets by category, track progress in real time
- **Investment tracking** — portfolio holdings, performance history, and allocation breakdowns, synced automatically from Plaid or SimpleFIN
- **Recurring bill detection** — automatically identifies subscriptions and recurring charges
- **Financial reports** — spending, income, net worth, and category trends over time
- **AI agent interface (MCP)** — query your finances from Claude Code, Claude Desktop, Cursor, or any MCP client
- **In-app AI chat** — ask questions about your finances right from the dashboard
- **BYOK AI** — bring your own API key (OpenAI, Anthropic, Google, or local models) for chat and categorization
- **CSV/OFX/QFX import & CSV export** — for accounts not supported by Plaid, and for getting your data out
- **Self-hosted** — Docker Compose with PostgreSQL, your data never leaves your server

<div align="center">
<img src="docs/images/budgets.jpeg" alt="Ledgr budgets screen with per-category spending progress" width="800" />
<br />
<em>Monthly budgets by category, tracked against real spending</em>
<br /><br />
<img src="docs/images/reports.jpeg" alt="Ledgr spending report with category breakdown" width="800" />
<br />
<em>Spending, income, cash flow, trends, and net worth reports</em>
</div>

## Quick Start

Requires [Docker](https://docs.docker.com/get-docker/) and [Docker Compose](https://docs.docker.com/compose/install/).

```bash
curl -fsSL https://raw.githubusercontent.com/KenTaniguchi-R/ledgr/main/scripts/install.sh | sh
```

This creates a `ledgr/` directory, downloads `docker-compose.yml`, and starts the app.

<details>
<summary>Prefer to see the steps first?</summary>

```bash
mkdir ledgr && cd ledgr
curl -O https://raw.githubusercontent.com/KenTaniguchi-R/ledgr/main/docker-compose.yml
docker compose up -d
```

</details>

Visit `http://localhost:4200`, create an account, and start exploring.

On first boot, Ledgr generates an encryption key and session secret and stores them in the app data volume. **Back up that volume (or the `/data/encryption-key` file) along with your database** — losing the key means losing access to encrypted data like Plaid and SimpleFIN tokens. Prefer to manage the key yourself? Set `ENCRYPTION_KEY` in a `.env` file (see [Configuration](#configuration)) and it takes precedence.

> Add your Plaid keys to `.env` to enable bank sync — see [Connect Your Bank](#connect-your-bank) below (or skip the keys and use [SimpleFIN](#or-connect-via-simplefin)). The app works without either via CSV import.

## Connect Your Bank

1. Sign up at [dashboard.plaid.com](https://dashboard.plaid.com/signup) and get your `client_id` and secret from [Developers > Keys](https://dashboard.plaid.com/developers/keys)
2. Add them to a `.env` file next to your `docker-compose.yml` (start from [`.env.example`](.env.example) if you don't have one):
   ```env
   PLAID_CLIENT_ID=your_client_id
   PLAID_SECRET=your_secret
   PLAID_ENV=production      # or sandbox for fake data
   ```
3. Restart: `docker compose restart`
4. In the app, go to **Accounts > Link Bank** to connect via Plaid

> Plaid's free trial plan includes 10 production connections and unlimited sandbox access. After that, the Launch plan is pay-as-you-go with no contract. Don't have Plaid keys yet? The app still works — import transactions via CSV and add Plaid later.

<div align="center">
<img src="docs/images/plaid-link.jpeg" alt="Plaid Link bank connection" width="800" />
<br />
<em>Connect any of 12,000+ banks through Plaid</em>
</div>

### Or connect via SimpleFIN

[SimpleFIN](https://www.simplefin.org) works out of the box — no developer account or `.env` changes needed.

1. Get a SimpleFIN Bridge account and generate a Setup Token from your bridge provider
2. In the app, go to **Accounts > Link Bank** and choose the SimpleFIN option
3. Paste your Setup Token to connect

SimpleFIN has no webhooks, so accounts sync on a daily schedule (`SCHEDULER_SIMPLEFIN_SYNC_CRON`, see [Configuration](#configuration)) instead of in real time. Investment holdings sync the same way as they do for Plaid.

## Connect Your AI Agent

Ledgr ships with a built-in [MCP](https://modelcontextprotocol.io) server and plugin support.

First, enable the MCP endpoint in your `.env` and restart:

```env
MCP_ENABLED=true
```

Then pick your tool:

**Claude Code**
```bash
/plugin marketplace add KenTaniguchi-R/ledgr
/plugin install ledgr@ledgr
```

**Codex CLI**
```bash
codex plugin marketplace add KenTaniguchi-R/ledgr
```

**OpenCode** — add to `opencode.json`:
```json
{
  "$schema": "https://opencode.ai/config.json",
  "plugin": ["ledgr"]
}
```

**OpenClaw**
```bash
openclaw plugins install ledgr --marketplace KenTaniguchi-R/ledgr
```

**Hermes**
```bash
hermes plugins install KenTaniguchi-R/ledgr
```

<details>
<summary>Other MCP clients (Cursor, Windsurf, Cline, etc.)</summary>

Point any MCP-compatible client to your Ledgr instance:

```
http://localhost:4200/api/mcp
```

On first connection, Ledgr redirects you through an OAuth flow to authorize access.

</details>

### Available Tools

| Tool | Description |
|------|-------------|
| `list_accounts` | Linked bank accounts and balances |
| `get_account_summary` | Balance totals by account type |
| `get_transactions` | Search and filter transactions |
| `update_transaction_category` | Recategorize a transaction |
| `get_budget` | Budget progress for a month |
| `set_budget_category` | Set a category's budget amount |
| `list_categories` | Spending categories |
| `get_spending_report` | Spending breakdown over a date range |
| `get_income_vs_expense` | Income vs. expense trends |
| `get_net_worth_history` | Net worth over time |
| `get_holdings` | Investment portfolio holdings |
| `get_portfolio_summary` | Portfolio value and allocation |
| `get_upcoming_bills` | Recurring transactions and bills |
| `get_dashboard_summary` | Overview of your finances |
| `show_financial_dashboard` | Interactive dashboard widget |
| `sync_accounts` | Trigger a bank sync |

Read, write, and sync tools are gated by OAuth scopes (`ledgr:read`, `ledgr:write`, `ledgr:sync`) that you grant during authorization.

**Example prompts:**
- "How much did I spend on groceries this month?"
- "Show me my budget status"
- "What recurring bills do I have?"
- "Generate a spending report for Q1"
- "Sync my accounts and show my balances"

### Local finance harness review queue

`GET /api/tools/review-queue` returns `transactions`, `nextCursor`, and
`totalUnreviewed`. Pass `limit` from 1 to 50 (default 25) and reuse
`nextCursor` as `cursor` until it is `null`. The total counts the full
unreviewed queue, including rows that are ineligible for classification.
Machine callers send the configured finance-tool token as
`Authorization: Bearer <token>`. `FINANCE_TOOL_HOUSEHOLD_ID` sets the household
scope. The endpoint performs its queries in a read-only transaction.

Rows with `classificationEligible: true` include `classificationEvidence` and
an opaque `classificationRevision`. Capture that revision with the recommendation
and retain it through approval. A refreshed revision describes a new transaction
state and requires a fresh approval.

| Field | Value |
|-------|-------|
| `accountType` | `checking`, `savings`, `credit`, `loan`, `investment`, `other`, or `null` when the account is unavailable |
| `merchantIdentityStatus` | `verified` when the transaction has a current, trusted link to an active merchant, `unverified` when it has an owned merchant link without that verification, or `unresolved` when it has no owned merchant link |
| `approvedMerchantDefault` | `{ categoryId, categoryName }` for a verified merchant with an explicitly approved default in the household, or `null` |
| `historyMatch` | `verified_merchant`, `exact_description`, or `null` when no history qualifies |
| `history` | Array of `{ categoryId, categoryName, source, count, mostRecentDate }` groups. The date is the latest transaction date in the group in `YYYY-MM-DD` format |
| `historyTruncated` | `true` if there are more than 20 qualifying groups |

History preserves one group per category and source. `manual` is a human
assignment. `rule`, `merchant_default`, and `pfc` are automatic sources on
transactions marked reviewed. AI, unknown sources, and unreviewed automatic
assignments are excluded. Counts cover current assignments across the available
ledger history. The groups are ordered with manual assignments first, then by
latest transaction date descending, category ID, and source.

Merchant history requires a current verified transaction link on both sides.
Legacy or ambiguous links, retired merchants, and automatic pending-inheritance
decisions are insufficient for merchant verification. When verification is
unavailable, the endpoint uses prior manual category assignments with the same
nonblank original description, owned account, known currency, and nonzero
transaction direction. Description matching is exact and supplies category
context only. Hidden, deleted, pending, split, and transfer transactions,
including transfer suggestions, are excluded from history.

### Applying human-approved classifications

`POST /api/tools/classification-apply` accepts a JSON batch of 1–25
explicitly approved assignments. The harness must obtain human approval for
each transaction, category, and captured revision before sending the batch.
Send `Authorization: Bearer <write-token>` and `Content-Type: application/json`.
The endpoint accepts machine requests and rejects requests carrying `Origin`,
`Sec-Fetch-Site`, or `Cookie` headers.

```json
{
  "approvals": [
    {
      "transactionId": "transaction-id-from-the-review-queue",
      "categoryId": "category-id-from-the-category-list",
      "approvalRef": "review:example-approval-id",
      "expectedRevision": "3f84b395b28fe16e17cbc17612ece629145abc23d2a001339f92b5a570fb1b40"
    }
  ]
}
```

Each item requires exactly these four fields. Use transaction IDs from
`GET /api/tools/review-queue` and category IDs from `GET /api/tools/categories`.
IDs are at most 256 characters and contain no whitespace or control characters.
Copy the 64-character `classificationRevision` verbatim into
`expectedRevision`. Generate a stable, case-sensitive `approvalRef` for each
approved assignment. It must match `[A-Za-z0-9][A-Za-z0-9._:-]{0,127}` and
be unique within the household. Each batch must contain distinct transaction
IDs and approval references.

HTTP 200 returns `{ "results": [...] }` in request order. Each result contains
`transactionId`, `categoryId`, `approvalRef`, `decisionId`, and `status`
(`applied` or `already_applied`). Repeating the same transaction, category,
reference, and revision returns the original decision ID as `already_applied`,
even after later changes to the categorization. The replay leaves the current
transaction untouched.

New assignments require a current revision and an unreviewed, visible,
undeleted, posted, uncategorized transaction without a manual clear, splits,
or a confirmed or suggested transfer. The category must currently belong to
the configured household. Income categories require positive normalized
amounts. Expense categories accept positive amounts for refunds.
Each new assignment becomes a reviewed manual classification. The
`assistant_approved` evidence records the approval reference, expected
revision, and final category ID and name. The bearer token identifies a
machine caller and supplies no human approver identity.

| HTTP status | Response |
|-------------|----------|
| `400` | `invalid_request` for malformed JSON, invalid fields, duplicate items, or a batch outside the size limit |
| `401` | `unauthorized` for disabled or misconfigured writes, rejected browser headers, or missing or invalid credentials |
| `409` | `classification_conflict` with `reason` and, for item-level conflicts, the submitted `transactionId` and `approvalRef`. The entire batch rolls back |
| `500` | `internal_error` for an unexpected failure |

Conflict reasons are `transaction_unavailable`, `ineligible_transaction`,
`stale_revision`, `category_unavailable`, `category_incompatible`,
`approval_ref_conflict`, and `concurrent_change`. Missing and out-of-household
IDs share the same unavailable response.

| Environment variable | Purpose |
|----------------------|---------|
| `FINANCE_CLASSIFICATION_WRITE_ENABLED` | Defaults to `false`. Only the literal `true` enables the write route |
| `FINANCE_CLASSIFICATION_WRITE_TOKEN` | Dedicated write bearer token. If it matches `FINANCE_TOOL_API_TOKEN`, write authentication fails closed |
| `FINANCE_TOOL_HOUSEHOLD_ID` | Required household scope shared by the machine read and write routes |
| `FINANCE_TOOL_API_ENABLED`, `FINANCE_TOOL_API_TOKEN` | Existing read-only access settings, independent of the write flag |

## Comparison

| | Ledgr | Actual Budget | Firefly III | Maybe Finance |
|---|:---:|:---:|:---:|:---:|
| Automatic bank sync | Plaid (12,000+ banks) or SimpleFIN | GoCardless (EU) | Spectre/GoCardless | -- |
| AI agent (MCP) | Yes | -- | -- | -- |
| AI categorization | Yes (BYOK) | -- | -- | -- |
| Investment tracking | Yes | -- | -- | Yes |
| Self-hostable | Yes | Yes | Yes | Yes |
| Database | PostgreSQL | SQLite | MySQL/Postgres | Postgres |
| License | AGPL-3.0 | MIT | AGPL-3.0 | AGPL-3.0 |

## Updating

```bash
docker compose pull
docker compose up -d
```

Migrations run automatically on container startup.

## Configuration

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `ENCRYPTION_KEY` | No | auto-generated | Encrypts Plaid tokens & API keys. Generated on first boot and persisted in the app data volume; set your own with `openssl rand -hex 32` |
| `BETTER_AUTH_SECRET` | No | auto-generated | Session secret, persisted in the app data volume. Set your own with `openssl rand -base64 32` |
| `PORT` | No | `4200` | Host port for the app |
| `POSTGRES_PASSWORD` | No | `ledgr` | Database password (change in production) |
| `PLAID_CLIENT_ID` | No | -- | Plaid client ID |
| `PLAID_SECRET` | No | -- | Plaid secret key |
| `PLAID_ENV` | No | `production` | `production` or `sandbox` |
| `PLAID_SYNC_MODE` | No | `poll` | `poll` (scheduled) or `webhook` (real-time) |
| `PLAID_WEBHOOK_URL` | No | -- | Public URL for Plaid webhooks (webhook mode) |
| `SCHEDULER_SIMPLEFIN_SYNC_CRON` | No | `45 4 * * *` | Daily SimpleFIN account sync (no webhooks, so this is the only sync trigger) |
| `AI_PROVIDER` | No | -- | `openai`, `anthropic`, `google`, or `custom` |
| `FINANCE_HARNESS_URL` | No | -- | Server-only base URL for the Phase 3B.1 Finance Harness native chat API |
| `FINANCE_HARNESS_API_KEY` | No | -- | Server-only bearer key matching the harness API key |
| `AI_API_KEY` | No | -- | Provider API key for AI chat & categorization |
| `MCP_ENABLED` | No | `false` | Enable the MCP endpoint for AI agents |

See [`.env.example`](.env.example) for all options.

## Native classification chat

Set `FINANCE_HARNESS_URL` and `FINANCE_HARNESS_API_KEY` in Ledgr's server environment. The authenticated Ledgr household must match `FINANCE_TOOL_HOUSEHOLD_ID`. Open Ledgr AI and choose **Review queue**, or ask for a review in natural language. You can ask about the evidence, select suggestions, correct a category, and inspect the assignments before applying them. The chat works in read-only mode with classification writes disabled. The normal chat provider remains available for unrelated questions.

When `AI_PROVIDER=custom`, `AI_MODEL=finance-assistant`, and `AI_BASE_URL` points to the same harness (for example, `http://finance-harness:8000/v1` with `FINANCE_HARNESS_URL=http://finance-harness:8000`), native chat handles ordinary finance questions too. Both native and ordinary harness chat require the configured household. A separate provider receives the question only after a successful handoff from native chat or when native chat is unavailable for that household. A failed native request returns an error and never replays through the ordinary provider.

To enable approvals, use the Phase 3A write configuration on Ledgr and the matching dedicated write token and enable flag on Finance Harness. The browser receives a server-created preview token scoped to its session and chat. The server applies only the assignments in that current preview. Concurrent requests and stale tokens cannot change it. Ledgr still checks eligibility, category compatibility, and the transaction revision.

Ledgr proxies the harness's versioned `POST /v1/native-chat` contract through `POST /api/ai/review` for controls and status polling. Handled conversation turns use the existing `/api/ai/chat` stream with a validated `data-review` part. Both carry the same structured review view, including progress, outcome counts, rows, category choices, and approval state. Ordinary chat responses still use the existing provider stream. The [Finance Harness README](https://github.com/b1zn3ss/finance-harness#ledgr-native-chat-interface) describes the request actions, response fields, and Open WebUI fallback.

For a filtered bulk preview, describe which queue items to match and which household categories to use. For example, “Find all inflows with HIG Manco in the original description. Classify amounts of at least $3,900 as Salary and smaller amounts as Other Income.” The harness scans the whole queue through the read-only `GET /api/tools/review-queue?view=match` view. This projection includes the original description, account identity, category presence, and the same eligibility and revision fields as the standard queue. It uses the same household authorization and skips historical evidence loading.

A native preview supports up to 250 assignments. Ledgr applies groups of at most 25 atomically and shows progress across the complete operation. A later conflict leaves earlier decisions recorded. **Retry and continue** replays the outstanding batch after an ambiguous outcome, then continues the approved operation. **Preview remaining assignments** retains unblocked assignments after a definitive conflict and requires confirmation of the new preview. The query summary shows matched, eligible, protected and unassigned rows. A queue change or an incomplete scan prevents that scan from creating a preview.

Review state lives in the harness process. Restart the review after a service restart or session expiry. For ambiguous write outcomes, use **Retry same batch** to preserve the original approvals and retrieve any decisions Ledgr already recorded.

## Development

> **If you're self-hosting Ledgr, use the [Quick Start](#quick-start) above.** The instructions below are for contributors.

### Prerequisites

- [Node.js](https://nodejs.org/) 24+
- [pnpm](https://pnpm.io/) 10+
- PostgreSQL 18 (or `pnpm dev:db` to start one in Docker)

### Setup

```bash
git clone https://github.com/KenTaniguchi-R/ledgr.git
cd ledgr
pnpm install
cp .env.example .env        # Fill in ENCRYPTION_KEY
pnpm dev:setup              # Start DB + migrate + dev server
```

To run the full app in Docker from source (instead of pulling the pre-built image):

```bash
docker compose -f docker-compose.yml -f docker-compose.dev.yml up -d
```

### Commands

```bash
pnpm dev                    # Dev server (Turbopack)
pnpm test                   # Unit + integration tests
pnpm test:e2e               # Playwright E2E tests
pnpm lint                   # ESLint
pnpm typecheck              # Type checking
pnpm db:studio              # Drizzle Studio (DB browser)
```

## Tech Stack

| Layer | Choice |
|-------|--------|
| Framework | Next.js 16 (App Router) |
| Language | TypeScript |
| UI | shadcn/ui + Tailwind CSS 4 |
| Charts | Recharts 3 |
| Database | PostgreSQL 18 via Drizzle ORM |
| Auth | Better Auth |
| Bank Sync | Plaid Node SDK, SimpleFIN |
| AI | Vercel AI SDK (BYOK) |
| MCP | Model Context Protocol SDK |
| Testing | Vitest + Playwright + Stryker |

## Roadmap

- [x] Plaid webhook support (real-time sync)
- [x] AI chat assistant (in-app)
- [x] OFX/QFX import
- [x] SimpleFIN bank sync (Plaid alternative)
- [ ] Mobile-responsive UI
- [ ] Multi-currency support
- [ ] Custom report builder
- [ ] Automatic transfer detection between accounts
- [ ] Goal tracking (savings goals, debt payoff)
- [ ] Recurring budget templates

See [Issues](https://github.com/KenTaniguchi-R/ledgr/issues) for what's being worked on.

## Security

Security is critical for a finance app. If you discover a vulnerability, **please do not open a public issue.** Instead, see [SECURITY.md](SECURITY.md) for responsible disclosure instructions.

For details on how Ledgr handles your data, see [PRIVACY.md](PRIVACY.md).

## Contributing

Contributions are welcome! Please open an issue first to discuss what you'd like to change. See [CONTRIBUTING.md](CONTRIBUTING.md) for setup and workflow details.

1. Fork the repo
2. Create your branch (`git checkout -b feat/my-feature`)
3. Commit your changes
4. Push and open a Pull Request

## License

[AGPL-3.0](LICENSE) — you can self-host freely. If you modify and distribute the server, you must open-source your changes.
