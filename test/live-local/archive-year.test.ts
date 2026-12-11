/**
 * The archive folder year is the document date's year — the business's
 * calendar day (company file timezone) — never the year the process's own
 * timezone puts that date in. Pinned at 00:30 on 1 January in the company's
 * timezone, with the process running in a timezone west of UTC.
 */
import { describe, it, expect, afterEach, vi } from "vitest";
import { sep } from "path";
import type { Db } from "../../src/db.js";
import type { LocalCtx } from "../../src/live/local/tools/invoices.js";
import { create_invoice, create_credit_note } from "../../src/live/local/tools/invoices.js";
import { freshLocalCtx, cleanupDataDir, seedAtCustomer } from "./fixtures.js";

let db: Db;
let ctx: LocalCtx;
let dataDir: string;
const processTz = process.env.TZ;
afterEach(async () => {
  vi.useRealTimers();
  if (processTz === undefined) delete process.env.TZ; else process.env.TZ = processTz;
  if (db) await db.close();
  if (dataDir) cleanupDataDir(dataDir);
});

const LINES = [{ description: "Beratung", qty: 1, unit_price: 100, vat_rate: 20 }];

describe("Local archive year", () => {
  it("00:30 on 1 January in the company timezone: invoice and credit note go into the new year's folder", async () => {
    ({ db, ctx, dataDir } = await freshLocalCtx("archive-year")); // no timezone in the company file → the default
    process.env.TZ = "America/New_York";
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-31T23:30:00.000Z") }); // 2027-01-01 00:30 in Vienna
    const cust = (await seedAtCustomer(db)).id;
    const inv = await create_invoice(db, {
      customer_id: cust, number: "2027-0001", document_date: "2027-01-01",
      service_period: { from: "2026-12-01", to: "2026-12-31" }, currency: "EUR", lines: LINES, net_total: 100,
    }, ctx) as any;
    expect(inv.archive_path).toContain(`${sep}2027${sep}2027-0001.pdf`);
    const cn = await create_credit_note(db, {
      invoice_id: "2027-0001", number: "2027-G0001", document_date: "2027-01-01", credit_total: 100, currency: "EUR", reason: "Storno",
    }, ctx) as any;
    expect(cn.archive_path).toContain(`${sep}2027${sep}2027-G0001.pdf`);
  });
});
