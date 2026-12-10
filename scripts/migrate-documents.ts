// Explicit offline migration. Never moves/deletes legacy files or prints their names.
import { createHash, randomUUID } from "node:crypto";
import { link, lstat, readFile, readdir, realpath, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { docUrl, MAX_BYTES, MIME, privateRoot, readBlob } from "../src/lib/document-storage";

const db = new PrismaClient();
const sha = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");
const models = [
  ["expense", "expense", "invoiceFileUrl"],
  ["asset", "asset", "warrantyFileUrl"],
  ["task", "maintenanceTask", "invoiceFileUrl"],
  ["payment", "payment", "proofFileUrl"]
] as const;
type Model = (typeof models)[number][1];
type Row = { id: string; [key: string]: string | null };
type AttachmentTable = {
  findMany(input: { where: object; select: object }): Promise<Row[]>;
  updateMany(input: { where: object; data: object }): Promise<{ count: number }>;
};
function table(client: Pick<typeof db, Model>, name: Model) {
  return client[name] as unknown as AttachmentTable;
}
async function run() {
  const args = process.argv.slice(2);
  if (args.length !== 1 || !["--dry-run", "--apply", "--verify"].includes(args[0]))
    throw Error("Choose --dry-run, --apply or --verify.");
  const apply = args[0] === "--apply";
  const legacy = process.env.LEGACY_UPLOAD_DIR;
  if (!legacy || !path.isAbsolute(legacy)) throw Error("Set absolute LEGACY_UPLOAD_DIR.");
  const old = await realpath(legacy);
  const priv = process.env.PRIVATE_UPLOAD_DIR;
  if (!priv || !path.isAbsolute(priv)) throw Error("Set absolute PRIVATE_UPLOAD_DIR.");
  // The operator provisions a separate destination volume first. Dry runs never create it.
  const dest = await realpath(priv);
  const pub = await realpath(path.resolve("public"));
  if ([old, pub].some((d) => d === dest || dest.startsWith(d + path.sep) || d.startsWith(dest + path.sep)))
    throw Error("Private storage must be separate from legacy and public directories.");
  const origin = new URL(process.env.APP_BASE_URL || "http://localhost:3000").origin;
  const stats = {
    localReferences: 0,
    verifiedPrivate: 0,
    migrated: 0,
    external: 0,
    invalid: 0,
    unreferencedLegacyFiles: 0,
    unsafeEntries: 0
  };
  const files = new Set<string>();
  async function walk(dir: string) {
    for (const e of await readdir(dir, { withFileTypes: true })) {
      const f = path.join(dir, e.name);
      if (e.isDirectory()) await walk(f);
      else if (e.isFile()) files.add(f);
      else stats.unsafeEntries++;
    }
  }
  await walk(old);
  const pending: Array<{
    model: Model;
    kind: string;
    field: string;
    rowId: string;
    raw: string;
    source: string;
    id: string;
    filename: string;
    digest: string;
  }> = [];
  const referenced = new Set<string>();
  const issues: Array<{ kind: string; id: string; reason: string }> = [];
  for (const [kind, model, field] of models) {
    for (const row of await table(db, model).findMany({
      where: { [field]: { not: null } },
      select: { id: true, [field]: true }
    })) {
      const raw = row[field]!;
      try {
        if (/^\/api\/documents\/[a-f0-9]{32}$/.test(raw)) {
          const id = raw.slice(-32);
          const meta = await db.privateDocument.findUnique({ where: { id } });
          if (
            meta?.recordId !== row.id ||
            meta?.kind !== kind ||
            meta.sha256 !== sha(await readBlob(dest, id))
          )
            throw Error();
          if (meta.legacyPath) referenced.add(path.join(old, meta.legacyPath));
          stats.verifiedPrivate++;
          continue;
        }
        const url = new URL(raw, origin);
        if (url.origin !== origin) {
          if (!/^https?:\/\//i.test(raw)) throw Error();
          stats.external++;
          issues.push({ kind, id: row.id, reason: "external link needs private replacement" });
          continue;
        }
        const rel = decodeURIComponent(url.pathname).replace(/^\/uploads\//, "");
        if (
          !url.pathname.startsWith("/uploads/") ||
          !rel.split("/").every((s) => /^[A-Za-z0-9._-]+$/.test(s) && s !== ".." && s !== ".")
        )
          throw Error();
        const source = path.join(old, rel),
          filename = path.basename(source);
        const info = await lstat(source);
        if (
          !files.has(source) ||
          source !== (await realpath(source)) ||
          !info.isFile() ||
          !info.size ||
          info.size > MAX_BYTES ||
          !MIME[path.extname(filename).toLowerCase()]
        )
          throw Error();
        const digest = sha(await readFile(source));
        pending.push({
          model,
          kind,
          field,
          rowId: row.id,
          raw,
          source,
          filename,
          digest,
          id: sha(JSON.stringify([kind, row.id, raw])).slice(0, 32)
        });
        stats.localReferences++;
        referenced.add(source);
      } catch {
        stats.invalid++;
        issues.push({ kind, id: row.id, reason: "record, file or checksum needs review" });
      }
    }
  }
  stats.unreferencedLegacyFiles = files.size - referenced.size;
  if (issues.length && process.env.MIGRATION_ISSUES_FILE) {
    await writeFile(process.env.MIGRATION_ISSUES_FILE, JSON.stringify(issues), { flag: "wx", mode: 0o600 });
  }
  if (stats.invalid || stats.external || stats.unsafeEntries || (args[0] === "--verify" && pending.length)) {
    console.log(JSON.stringify(stats));
    throw Error("Preflight needs operator review; no records changed.");
  }
  if (apply) {
    await privateRoot();
    for (const item of pending) {
      const bytes = await readFile(item.source);
      if (sha(bytes) !== item.digest) throw Error("Source changed after inventory.");
      const tmp = path.join(dest, ".migrate-" + randomUUID());
      await writeFile(tmp, bytes, { flag: "wx", mode: 0o600 });
      try {
        await link(tmp, path.join(dest, item.id));
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      } finally {
        await unlink(tmp);
      }
      if (sha(await readBlob(dest, item.id)) !== item.digest)
        throw Error("Private copy failed verification.");
      await db.$transaction(async (tx) => {
        await tx.privateDocument.create({
          data: {
            id: item.id,
            filename: item.filename,
            sha256: item.digest,
            legacyPath: path.relative(old, item.source),
            kind: item.kind,
            recordId: item.rowId
          }
        });
        const { count } = await table(tx, item.model).updateMany({
          where: { id: item.rowId, [item.field]: item.raw },
          data: { [item.field]: docUrl(item.id) }
        });
        if (count !== 1) throw Error("Source record changed. Stop application writes before migration.");
      });
      stats.migrated++;
    }
  }
  console.log(JSON.stringify(stats));
}
run()
  .catch((e) => {
    console.error(
      e instanceof Error && !("code" in e)
        ? e.message
        : "Migration failed; inspect local configuration and storage."
    );
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
