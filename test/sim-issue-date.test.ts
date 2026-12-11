/**
 * Simulation: an invoice or credit note issued without `document_date` is
 * dated today in the simulated company's timezone — its number year, stored
 * date and printed date — not the UTC day. Pinned at 00:30 on 1 January in
 * that timezone, with the process running in UTC.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { tmpdir } from "os";
import { join } from "path";
import { readFileSync, rmSync } from "fs";
import { createDb, type Db } from "../src/db.js";
import { callTool } from "../src/dispatch.js";
import { resolveSimDocument } from "../src/tools/documents.js";
import { resolveTemplate } from "../src/live/local/template.js";
import { resolveTemplateBlocks } from "../src/live/local/pdf-render.js";

const pkg = JSON.parse(readFileSync(join(__dirname, "..", "examples", "package.example.json"), "utf8"));
const { template } = resolveTemplate({});
const processTz = process.env.TZ;
let db: Db;
let dbPath: string;

beforeEach(async () => {
  dbPath = join(tmpdir(), `erp-sim-date-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.db`);
  process.env.DATABASE_URL = dbPath;
  db = await createDb();
  await callTool(db, "simulation", "load_simulation", { package: pkg });
});
afterEach(async () => {
  vi.useRealTimers();
  if (processTz === undefined) delete process.env.TZ; else process.env.TZ = processTz;
  await db.close();
  rmSync(dbPath, { force: true });
  delete process.env.DATABASE_URL;
});

const text = (vars: Record<string, unknown>) => JSON.stringify(resolveTemplateBlocks(template, vars).content);

describe("simulation issue date without document_date", () => {
  it("00:30 on 1 January in the company timezone (23:30 UTC): number year, stored and printed date are the new day", async () => {
    process.env.TZ = "UTC";
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-31T23:30:00.000Z") }); // 2027-01-01 00:30 in Vienna
    const customers = (await callTool(db, "simulation", "find_customers", {})) as any[];
    const invoice = (await callTool(db, "simulation", "create_invoice", {
      customer_id: customers[0].id, currency: "EUR", net_total: 100,
      lines: [{ description: "Spare part", qty: 1, unit_price: 100, vat_rate: 20 }],
    })) as any;
    expect(invoice.number).toBe("INV-2027-0001");
    expect(invoice.issued_at.slice(0, 10)).toBe("2027-01-01");
    expect(text((await resolveSimDocument(db, { kind: "invoice-pdf", id: invoice.id }, template)).vars)).toContain("01.01.2027");

    const note = (await callTool(db, "simulation", "create_credit_note", {
      invoice_id: invoice.id, credit_total: 100, currency: "EUR", reason: "returned goods",
    })) as any;
    expect(note.number).toBe("CN-2027-0001");
    expect(note.issued_at.slice(0, 10)).toBe("2027-01-01");
    expect(text((await resolveSimDocument(db, { kind: "credit-note-pdf", id: note.id }, template)).vars)).toContain("01.01.2027");
  });
});
