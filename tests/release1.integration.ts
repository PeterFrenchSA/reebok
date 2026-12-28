import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { prisma } from "../src/lib/prisma";
import { hashBookingManageToken } from "../src/lib/booking-manage";
import { fromCsv } from "../src/lib/csv";
import { fromXlsxBuffer } from "../src/lib/xlsx";

export async function testRelease1(
  t: TestContext,
  base: string,
  cookies: Record<string, string>,
  memberId: string
) {
  const headers = (role?: string, token?: string) => ({
    ...(role ? { cookie: cookies[role] } : {}),
    ...(token ? { authorization: "Bearer " + token } : {})
  });
  const post = (route: string, data: object, role?: string, token?: string) =>
    fetch(base + route, {
      method: "POST",
      headers: { ...headers(role, token), "content-type": "application/json" },
      body: JSON.stringify(data)
    });
  const get = (route: string, role?: string, token?: string) =>
    fetch(base + route, { headers: headers(role, token) });
  const put = async (role?: string, booking?: string, token?: string) => {
    const form = new FormData();
    form.set("file", new File(["house fixture"], "fixture.txt", { type: "text/plain" }));
    const res = await fetch(base + "/api/uploads", {
      method: "POST",
      headers: { ...headers(role, token), ...(booking ? { "x-booking-reference": booking } : {}) },
      body: form
    });
    assert.equal(res.status, 200);
    const { url } = await res.json();
    assert.match(url, /^\/api\/documents\/[a-f0-9]{32}$/);
    return String(url);
  };
  await t.test(
    "private expense, warranty and task documents follow record permissions, not URL possession",
    async () => {
      assert.equal((await get(process.env.TEST_LEGACY_PUBLIC_URL!)).status, 404);
      assert.equal((await get(process.env.TEST_LEGACY_PUBLIC_URL!, "ADMIN")).status, 404);
      const expenseUrl = await put("ADMIN");
      assert.equal((await get(expenseUrl, "SHAREHOLDER")).status, 404);
      assert.equal(
        (
          await post(
            "/api/expenses",
            { title: "Release fixture", amount: 10, invoiceFileUrl: expenseUrl },
            "ADMIN"
          )
        ).status,
        201
      );
      for (const who of [undefined, "GUEST", "FAMILY_MEMBER"])
        assert.equal((await get(expenseUrl, who)).status, 404);
      for (const who of ["ADMIN", "SHAREHOLDER"]) {
        const r = await get(expenseUrl, who);
        assert.equal(await r.text(), "house fixture");
        assert.match(r.headers.get("cache-control")!, /no-store/);
      }
      const count = await prisma.maintenanceTask.count();
      assert.equal(
        (
          await post(
            "/api/maintenance/tasks",
            { title: "Link validation", invoiceFileUrl: expenseUrl },
            "FAMILY_MEMBER"
          )
        ).status,
        403
      );
      assert.equal(await prisma.maintenanceTask.count(), count);
      const taskUrl = await put("ADMIN");
      assert.equal(
        (await post("/api/maintenance/tasks", { title: "Admin task", invoiceFileUrl: taskUrl }, "ADMIN"))
          .status,
        201
      );
      assert.equal((await get(taskUrl, "FAMILY_MEMBER")).status, 404);
      const mine = await put("FAMILY_MEMBER");
      assert.equal(
        (
          await post(
            "/api/maintenance/tasks",
            { title: "Member task", invoiceFileUrl: mine },
            "FAMILY_MEMBER"
          )
        ).status,
        201
      );
      assert.equal((await get(mine, "FAMILY_MEMBER")).status, 200);
      const warranty = await put("ADMIN");
      assert.equal(
        (
          await post(
            "/api/assets",
            { name: "Fixture asset", category: "Equipment", warrantyFileUrl: warranty },
            "ADMIN"
          )
        ).status,
        201
      );
      assert.equal((await get(warranty, "FAMILY_MEMBER")).status, 200);
      assert.equal((await get(warranty, "GUEST")).status, 404);
    }
  );
  await t.test("owner or scoped guest can submit pending proof; only finance confirms", async () => {
    const token = randomUUID();
    const fixture = {
      startDate: new Date("2020-01-01Z"),
      endDate: new Date("2020-01-02Z"),
      nights: 1,
      totalGuests: 1
    };
    const own = await prisma.booking.create({ data: { ...fixture, requestedById: memberId } });
    const guest = await prisma.booking.create({
      data: { ...fixture, source: "EXTERNAL_PUBLIC", manageToken: hashBookingManageToken(token) }
    });
    const payment = { amount: 25, method: "MANUAL_PROOF", bookingId: own.id };
    assert.equal((await post("/api/payments", payment, "GUEST")).status, 404);
    assert.equal((await post("/api/payments", payment, undefined, token)).status, 404);
    assert.equal(
      (await post("/api/payments", { ...payment, status: "CONFIRMED" }, "FAMILY_MEMBER")).status,
      403
    );
    const memberProof = await put("FAMILY_MEMBER");
    assert.equal(
      (await post("/api/payments", { ...payment, proofFileUrl: memberProof }, "FAMILY_MEMBER")).status,
      201
    );
    assert.equal((await get(memberProof, "FAMILY_MEMBER")).status, 200);
    assert.equal((await get(memberProof, "GUEST")).status, 404);
    const proof = await put(undefined, guest.id, token);
    assert.equal(
      (await post("/api/payments", { ...payment, proofFileUrl: proof }, "FAMILY_MEMBER")).status,
      403
    );
    const result = await post(
      "/api/payments",
      { ...payment, bookingId: guest.id, proofFileUrl: proof },
      undefined,
      token
    );
    assert.equal(result.status, 201);
    assert.equal((await result.json()).payment.status, "PENDING");
    assert.equal((await get(proof)).status, 404);
    assert.equal((await get(proof, undefined, token)).status, 200);
    await prisma.booking.update({ where: { id: guest.id }, data: { manageToken: null } });
    assert.equal((await get(proof, undefined, token)).status, 404);
    assert.equal((await get(proof, "SHAREHOLDER")).status, 200);
    assert.equal((await post("/api/payments", { ...payment, status: "CONFIRMED" }, "ADMIN")).status, 201);
    await prisma.payment.deleteMany({ where: { bookingId: { in: [own.id, guest.id] } } });
    await prisma.booking.deleteMany({ where: { id: { in: [own.id, guest.id] } } });
  });
  await t.test("offline migration preflight, copy, verify, rerun and old-URL retirement", async () => {
    const legacy = await mkdtemp(path.join(os.tmpdir(), "reebok-legacy-test-"));
    const file = "/uploads/2026-01/fixture.pdf";
    const run = (cmd: string) =>
      spawnSync(process.execPath, ["--import", "tsx", "scripts/migrate-documents.ts", cmd], {
        env: { ...process.env, LEGACY_UPLOAD_DIR: legacy },
        encoding: "utf8"
      });
    const location = path.join(legacy, "2026-01", "fixture.pdf");
    try {
      await mkdir(path.dirname(location));
      await writeFile(location, "%PDF-fixture");
      await writeFile(path.join(legacy, "unlinked.txt"), "retain offline");
      const expense = await prisma.expense.create({
        data: { category: "OTHER", title: "Old expense", amount: 9, invoiceFileUrl: file }
      });
      const asset = await prisma.asset.create({
        data: {
          category: "Equipment",
          name: "Old warranty",
          warrantyFileUrl: process.env.APP_BASE_URL + file
        }
      });
      const task = await prisma.maintenanceTask.create({
        data: { title: "Old task", createdById: memberId, invoiceFileUrl: file }
      });
      const payment = await prisma.payment.create({
        data: { method: "MANUAL_PROOF", amount: 21, proofFileUrl: file }
      });
      const bad = await prisma.expense.create({
        data: {
          category: "OTHER",
          title: "Missing example",
          amount: 1,
          invoiceFileUrl: "/uploads/missing.pdf"
        }
      });
      const pre = run("--apply");
      assert.notEqual(pre.status, 0);
      assert.equal(JSON.parse(pre.stdout).migrated, 0);
      await prisma.expense.delete({ where: { id: bad.id } });
      const dry = run("--dry-run");
      assert.equal(dry.status, 0, dry.stderr);
      assert.equal(JSON.parse(dry.stdout).localReferences, 4);
      assert.equal(JSON.parse(dry.stdout).unreferencedLegacyFiles, 1);
      const apply = run("--apply");
      assert.equal(apply.status, 0, apply.stderr);
      assert.equal(JSON.parse(apply.stdout).migrated, 4);
      const first = (await prisma.expense.findUniqueOrThrow({ where: { id: expense.id } })).invoiceFileUrl!;
      const second = (await prisma.asset.findUniqueOrThrow({ where: { id: asset.id } })).warrantyFileUrl!;
      const third = (await prisma.maintenanceTask.findUniqueOrThrow({ where: { id: task.id } }))
        .invoiceFileUrl!;
      const fourth = (await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } })).proofFileUrl!;
      assert.equal(new Set([first, second, third, fourth]).size, 4);
      assert.equal((await get(third, "FAMILY_MEMBER")).status, 200);
      assert.equal((await get(third, "GUEST")).status, 404);
      assert.equal((await get(fourth, "SHAREHOLDER")).status, 200);
      assert.equal((await get(fourth, "FAMILY_MEMBER")).status, 404);
      assert.notEqual(first, second);
      assert.equal(await (await get(first, "ADMIN")).text(), "%PDF-fixture");
      assert.equal((await get(first, "FAMILY_MEMBER")).status, 404);
      assert.equal(await (await get(second, "FAMILY_MEMBER")).text(), "%PDF-fixture");
      assert.equal((await get(second)).status, 404);
      assert.equal((await get(file, "ADMIN")).status, 404);
      assert.equal(await readFile(location, "utf8"), "%PDF-fixture");
      const again = run("--apply"),
        verify = run("--verify");
      assert.equal(again.status, 0, again.stderr);
      assert.equal(JSON.parse(again.stdout).migrated, 0);
      assert.equal(verify.status, 0, verify.stderr);
      assert.equal(JSON.parse(verify.stdout).unreferencedLegacyFiles, 1);
    } finally {
      await rm(legacy, { force: true, recursive: true });
    }
  });
  await t.test(
    "finance admin imports a previous-version XLSX and shareholder exports the same ledger value",
    async () => {
      const data = (await readFile("tests/fixtures/legacy-ledger.xlsx")).toString("base64");
      const payload = { entity: "expenses", format: "xlsx", data };
      assert.equal((await post("/api/finance/import", payload, "SHAREHOLDER")).status, 403);
      const res = await post("/api/finance/import", payload, "ADMIN");
      assert.equal(res.status, 200);
      assert.equal((await res.json()).imported, 1);
      const download = await get("/api/finance/export?entity=expenses&format=xlsx", "SHAREHOLDER");
      assert.equal(download.status, 200);
      const rows = await fromXlsxBuffer(Buffer.from(await download.arrayBuffer()));
      assert.ok(rows.some((row) => row.title === "Original ledger" && Number(row.amount) === 42.5));
    }
  );
  await t.test("negative amounts export as plain numbers and survive a CSV round trip", async () => {
    await prisma.expense.create({ data: { category: "OTHER", title: "Refund fixture", amount: -42.5 } });
    const csv = await get("/api/finance/export?entity=expenses&format=csv", "SHAREHOLDER");
    assert.equal(csv.status, 200);
    const refund = fromCsv(await csv.text()).find((row) => row.title === "Refund fixture");
    assert.equal(refund?.amount, "-42.5");
    const xlsx = await get("/api/finance/export?entity=expenses&format=xlsx", "SHAREHOLDER");
    const rows = await fromXlsxBuffer(Buffer.from(await xlsx.arrayBuffer()));
    assert.equal(rows.find((row) => row.title === "Refund fixture")?.amount, -42.5);
  });
}
