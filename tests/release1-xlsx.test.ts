import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { fromXlsxBuffer, toXlsxBuffer } from "../src/lib/xlsx";
import { fromCsv, toCsv } from "../src/lib/csv";

test("finance CSV and XLSX round trips preserve numbers, booleans, literal text and dates", async () => {
  const rows = [
    { title: "=example", amount: 42.5, approved: true, serviceDate: new Date("2026-01-03T00:00:00Z") }
  ];
  assert.deepEqual(fromCsv(toCsv([{ title: "House repair", amount: 42.5 }])), [
    { title: "House repair", amount: "42.5" }
  ]);
  assert.deepEqual(await fromXlsxBuffer(await toXlsxBuffer(rows, "Expenses")), rows);
  assert.deepEqual(await fromXlsxBuffer(await toXlsxBuffer([], "Expenses")), []);
});
test("imports a workbook produced by the previous ExcelJS release", async () => {
  const file = await readFile("tests/fixtures/legacy-ledger.xlsx");
  assert.deepEqual(await fromXlsxBuffer(file), [
    { title: "Original ledger", amount: 42.5, approved: true, serviceDate: new Date("2026-01-03T00:00:00Z") }
  ]);
});
