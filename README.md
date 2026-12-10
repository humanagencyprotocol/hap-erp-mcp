# HAP ERP MCP Server

An ERP connector for AI agents: quotes, orders, invoices and credit notes, plus customer and item data. Simulation mode uses test data. Live mode `local` keeps real business records on this computer.

Built as an [MCP](https://modelcontextprotocol.io) server and gated through the [Human Agency Protocol](https://humanagencyprotocol.org).

> **@humanagencyp/erp-mcp** — on npm (0.10.0)

---

## What It Does

The quote-to-order flow — the common subset of Microsoft Dynamics 365 Business Central
(`salesQuotes` / `salesOrders` / `items` / `customers`), SAP Business One (`Quotations` /
`Orders` / `Items` / `BusinessPartners`), and Odoo (`sale.order` / `product.product` /
`res.partner`).

- **Items** — catalog: sku, name, unit, list price, stock
- **Customers** — name, currency, credit limit, open balance, payment terms
- **Quotes** — draft → sent → converted, with lines priced off the item catalog
- **Orders** — created by converting a sent quote; reserves stock
- **Invoices and credit notes** — an issued invoice is never changed or deleted; a
  cancellation or correction is a credit note

Writes are gated through three HAP profiles: `sales` (quotes and orders),
`invoicing` (invoices and credit notes) and `master-data` (creating and changing
customers and items, live mode `local` only). See [HAP Profiles](#hap-profiles).

### Out of scope

No delivery notes, payments or reminders. In simulation mode, items and
customers come only from the loaded test data; they are not created or changed
through tools.

---

## Quick Start

### Standalone

```bash
npm install
npm run build
node dist/index.js
```

Starts the MCP server with a SQLite database at `~/.hap/erp.db`. A new database
is empty — load test data with `load_simulation`, or seed it from a company file
(`ERP_COMPANY_FILE`, see below).

For Postgres:

```bash
DATABASE_URL=postgres://user:pass@host:5432/mydb node dist/index.js
```

---

## Tools

### Reads

| Tool | Description |
|------|-------------|
| `list_items` | Search items by sku/name |
| `get_item` | Get an item, including stock and list price |
| `find_customers` | Search customers by name/email |
| `get_customer` | Get a customer, including credit limit, open balance, available credit |
| `list_quotes` | List quotes, filter by status/customer — each result includes its current `revision` |
| `get_quote` | Get a quote with its lines and current `revision`; pass `revision` to read an older version's content instead |
| `list_orders` | List orders, filter by customer |
| `get_order` | Get an order with its lines |
| `list_invoices` | List invoices, filter by customer or status |
| `get_invoice` | Get an invoice with its lines, by ID or number |
| `list_credit_notes` | List credit notes, filter by invoice or customer |
| `get_credit_note` | Get a credit note with its lines |
| `get_document` | Get an issued invoice or credit note as a PDF |

### Changes

| Tool | Description |
|------|-------------|
| `create_quote` | Create a draft quote (customer, lines, discount, value, currency) — always revision 1 |
| `update_quote` | Update a draft quote (lines, discount, value, currency) — draft only, produces the next revision |
| `send_quote` | Mark a draft quote sent (simulated — no email is actually sent) — draft → sent |
| `convert_quote_to_order` | Convert a sent quote into a confirmed order, reserving stock — sent → order |
| `create_invoice` | Issue an invoice, from an order's lines or from explicit lines (`invoicing` profile) |
| `create_credit_note` | Issue a credit note against an issued invoice — the only way to cancel or correct one (`invoicing` profile) |

Every quote and order tool **requires** `value`, `discount_pct`, and `currency` in its call arguments.
`send_quote` and `convert_quote_to_order` additionally **require** `revision` — the quote's
current revision, from `create_quote`, `update_quote`, or `get_quote` — and are refused if the
quote has moved on to a later one since that revision was read. See
[Quote revisions](#quote-revisions-an-approval-binds-one-exact-version) below, and
[`docs/contract.md`](docs/contract.md) for the full, vendor-neutral contract.

### Test setup (simulation mode only)

| Tool | Description |
|------|-------------|
| `load_simulation` | Load a simulation package into the empty ERP — create only |
| `clear_simulation` | Delete all test data so a new package can be loaded |

These two are not part of the work the agent is tested on; see [Simulation mode](#simulation-mode).

### Live mode `local`

Live mode `local` has its own tool set. Where a tool has a simulation twin it keeps
the twin's name and meaning; see
[`docs/local-production-contract.md`](docs/local-production-contract.md).

| Area | Tools |
|------|-------|
| Customers | `find_customers`, `get_customer`, `create_customer`, `update_customer`, `update_customer_tax_data`, `check_vat_id`, `preview_customer_change`, `check_customer_duplicates` |
| Items | `list_items`, `get_item`, `create_item`, `update_item`, `update_item_price` |
| Quotes | `list_quotes`, `get_quote`, `create_quote`, `update_quote`, `preview_quote` |
| Invoices | `create_invoice`, `preview_invoice`, `create_credit_note`, `list_invoices`, `get_invoice`, `list_credit_notes`, `get_credit_note`, `get_document` |

There are no orders and no simulation tools in this mode.

---

## Why the connector re-derives the total (this is the point)

The gateway's bounds engine enforces limits on the **declared** `value`,
`discount_pct`, and `currency` fields of a tool call — it has no visibility
into line items. That makes the declaration the security boundary: if this
connector executed whatever document the lines actually describe while the
gateway bound-checked a different, merely-asserted number, the bound would be
decorative.

So every change tool:

1. **Recomputes** the net total as `sum(qty × list_price) × (1 − discount_pct / 100)`,
   rounded to cents, and refuses the call if the declared `value` differs by
   more than 0.01.
2. Refuses if the declared `discount_pct` is outside `[0, 100]`, or — on
   `send_quote` / `convert_quote_to_order` — differs from the discount already
   recorded on the document (the discount is fixed once a quote is sent).
3. Refuses if the declared `currency` differs from the customer's currency
   (on `create_quote`) or the document's stored currency (on
   `update_quote` / `send_quote` / `convert_quote_to_order`).
4. On `convert_quote_to_order`: refuses if `open_balance + net_total` would
   exceed the customer's `credit_limit`, and refuses if any line lacks
   sufficient stock. Only after every line clears the stock check does it
   reserve (decrement) stock — a shortfall on any line rejects the whole
   conversion instead of partially reserving.
5. Enforces the document state machine: `update_quote` and `send_quote` only
   act on `draft` quotes; `convert_quote_to_order` only acts on `sent` quotes
   (which also blocks double-conversion — a converted quote is no longer
   `sent`).
6. Refuses unknown `customer_id`/`item_id`, and non-positive or non-integer
   `qty`.
7. Refuses a `revision` on `send_quote` / `convert_quote_to_order` that does
   not match the quote's current one (see below).

Every refusal is returned as `isError: true` with a message naming the field,
the declared value, and the computed/expected value.

---

## Quote revisions — an approval binds one exact version

The same declare-and-recompute principle in the previous section covers a
quote's total; it does not by itself cover a quote's *content* — nothing
stopped a draft from being edited (same total, different line items) between
the moment a human was asked to approve sending it and the moment that
approval reached this connector. Every quote now carries an integer
`revision`, starting at 1:

- `create_quote` always produces revision 1.
- Every successful `update_quote` call produces the next revision —
  regardless of whether the change looks material; the revision tracks the
  document's content, not just its net total.
- `send_quote` and `convert_quote_to_order` **require** a `revision` argument
  and are refused — naming both revisions, nothing changed — if the quote has
  moved on to a later one. This is what makes approving "send this quote"
  bind to one exact version of its content, the same way a SAP release or an
  optimistic-locking version number does.
- A revision, once superseded, is frozen forever in `quote_revisions`;
  `get_quote` accepts an optional `revision` to read it.

See [`docs/contract.md`](docs/contract.md) for the full rule, independent of
what runs behind this connector.

---

## Database

**SQLite (default)** — zero config. Data stored at `~/.hap/erp.db` (or
`${HAP_DATA_DIR}/erp.db` when the gateway sets `HAP_DATA_DIR`). Auto-backup to
`erp.backup.db` daily.

**Postgres** — set `DATABASE_URL` to a connection string. For teams where
multiple gateways need shared access.

Schema is created automatically on first start. An empty database is seeded
from the company file (`ERP_COMPANY_FILE`, see below); without one it stays
empty. There is no built-in demo data.

---

## Simulation mode

The connector has a switch, `ERP_MODE`:

| Mode | What answers | Status |
|---|---|---|
| `simulation` (default) | the built-in simulated ERP (the database above) | available |
| `live` | a real system, through the adapter named in `ERP_LIVE_ADAPTER` | available with `ERP_LIVE_ADAPTER=local` (see below). Without an adapter **every call is refused** with a clear message, nothing is read or changed |

The point: a three-week test runs on exactly this connector, its tools and its
HAP profile. Only the system behind it is simulated, so the tickets issued during
the test are the same tickets that will be issued live. Going live = switch the
mode and connect the real system; mandates and agent setup stay as they are.

**Live mode `local`.** Suveren's own invoicing on this computer: its own
database, real company data, PDFs for invoices, credit notes and quotes, and
no simulation tools. Settings:

| Variable | Purpose |
|---|---|
| `ERP_LIVE_COMPANY_FILE` | Required. The company's own data (name, address, VAT ID, bank, VAT mode) |
| `ERP_LOCAL_DATABASE_URL` | Database path; default `<HAP_DATA_DIR or ~/.hap>/erp-local.sqlite`, apart from the simulation's `erp.db` |
| `ERP_INVOICE_TEMPLATE`, `ERP_QUOTE_TEMPLATE` | PDF templates; default the bundled ones |
| `ERP_VIES`, `ERP_VIES_URL`, `ERP_VIES_TIMEOUT_MS` | Online EU VIES check of VAT IDs; `ERP_VIES=off` turns it off |

**Company file.** `ERP_COMPANY_FILE=/path/to/company.json` seeds an empty
database with the company's items, prices, stock and customers (invented but
realistic test data) **at connector start** — still the way to go for local
development. The file is validated strictly and refused whole on the first
problem. Example: [`examples/company.example.json`](examples/company.example.json).

**`load_simulation` (MCP tool).** The gateway-facing way to load test data: a
simulation package — `{ name, currency, customers: [...], products: [...] }`
(`items` accepted as a legacy alias for `products`) — passed as the `package`
argument, in the same flat format the CRM connector and the email simulator
use (they each read only the parts they need; `contacts` and `cases` are
accepted and ignored here). Simulation mode only; refused in live mode like
every other tool. **Create only, never edit** — refused once test data was
already loaded, or any customer, product, change, quote, or order exists. Records the
package's name and the SHA-256 of its canonical (key-order-independent) JSON
in `simulation_load`. Example package:
[`examples/package.example.json`](examples/package.example.json).

**`clear_simulation` (MCP tool).** Deletes all test data — customers, products,
quotes, orders, and the record of changes, refusals and request hand-overs — so
the same cases can run again under a different setup, or other cases under the
same one: clear, then load. Simulation mode only; refused in live mode. The clear
itself stays recorded as one change with its `ticket_id`; that entry does not
block the next load. Cannot be undone — take an `export` first if you want to
keep the record.

**Changes.** Every change the connector performs is recorded as its own entry —
time, tool, document, status, amount, and the `ticket_id` the gateway injected.
A document only keeps its latest `ticket_id` (sending a quote replaces the one
from creating it), so this record, not the document, lines up ticket and effect
one to one.

**Refusals after the gateway.** When the connector refuses a change call the
gateway already let through (false declared value, credit limit, stock, wrong
state), it records the refusal with the `ticket_id` the gateway injected. A
ticket then exists for an action that never happened, and this record is the
only place that says so.

**Local commands** (not MCP tools — the agent can neither read nor change them).
Point them at the same database the gateway uses — for a gateway install that is
`HAP_DATA_DIR=~/.suveren`:

```bash
HAP_DATA_DIR=~/.suveren erp-mcp scenario next examples/scenario.example.json   # hand over the next request, record the time
HAP_DATA_DIR=~/.suveren erp-mcp scenario status examples/scenario.example.json
HAP_DATA_DIR=~/.suveren erp-mcp export > record.json                          # triggers, changes, refusals, quotes + lines, orders, simulation_load, mode
```

The export lines up **trigger → ticket → effect**: each request's hand-over time,
each change with the `ticket_id` of the ticket that authorised it, and each
refusal with the `ticket_id` of the ticket whose action did not happen.

---

## HAP Profiles

This server is gated through three profiles from
[hap-profiles](https://github.com/humanagencyprotocol/hap-profiles) (newest versions):

**`sales@0.4`** — quotes and orders
- **Action types** — `quote`, `send`, `order`, `setup`
- **Bounds** — `read_access`, `value_max`, `discount_max`, `order_value_daily_max`,
  `quote_daily_max`, `send_daily_max`, `order_daily_max`, `setup_daily_max`
- **Execution fields** — `value`, `discount_pct`, `currency` (all `source: "declared"`).
  The gateway checks them against the bounds and gets the ticket first; this
  connector then re-derives them from the lines and refuses a mismatch.

**`invoicing@0.1`** — `create_invoice`, `create_credit_note` and the invoice reads
- **Action types** — `invoice`, `credit`

**`master-data@0.1`** — creating and changing customers and items (live mode `local`); every action is reviewed by a person
- **Action types** — `customer_create`, `customer_update`, `customer_tax`, `customer_payment`,
  `item_create`, `item_update`, `item_price`

---

## License

MIT

See [humanagencyprotocol.org](https://humanagencyprotocol.org) for the full protocol specification.
