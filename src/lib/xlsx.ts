import { unzipSync } from "fflate";
import { readSheet } from "read-excel-file/universal-single-thread";
import writeWorkbook, { type Cell } from "write-excel-file/universal-single-thread";

function literal(value: unknown): Cell {
  if (value == null) return null;
  if (value instanceof Date) return { type: Date, value, format: "yyyy-mm-dd hh:mm:ss" };
  if (typeof value === "number" || typeof value === "boolean") return value;
  return { type: String, value: typeof value === "object" ? JSON.stringify(value) : String(value) };
}

export async function toXlsxBuffer(
  data: Array<Record<string, unknown>>,
  sheetName = "Sheet1"
): Promise<Buffer> {
  const headers = Array.from(new Set(data.flatMap((row) => Object.keys(row))));
  const rows = headers.length ? [headers, ...data.map((row) => headers.map((key) => literal(row[key])))] : [];
  return Buffer.from(await writeWorkbook(rows, { sheet: sheetName }).toArrayBuffer());
}

export async function fromXlsxBuffer(buffer: Buffer): Promise<Array<Record<string, unknown>>> {
  if (buffer.length > 5 * 1024 * 1024) throw Error("Workbook exceeds 5 MB.");
  let count = 0,
    size = 0;
  // Inspect the central directory without extracting entries.
  unzipSync(buffer, {
    filter: (entry) => {
      size += entry.originalSize;
      if (++count > 512 || size > 32 * 1024 * 1024) throw Error("Workbook exceeds import limits.");
      return false;
    }
  });
  const [header, ...rows] = await readSheet(buffer, 1, { trim: false });
  if (!header) return [];
  if (header.length > 128 || rows.length > 5000) throw Error("Workbook exceeds import limits.");
  const fields = header.map((value) => String(value ?? "").trim());
  return rows.map((row) =>
    Object.fromEntries(fields.flatMap((key, i) => (key ? [[key, row[i] ?? ""]] : [])))
  );
}
