# Release 1: private documents and payment authorization

**Approval gate:** this is a cutover plan, not an instruction to deploy automatically. Do not push to the watched branch, deploy, run SQL or change mounts on Coolify until Peter approves. Use the existing Coolify resource, not the standalone deployment script.

## Access contract

| Attachment | Who can download after binding |
| --- | --- |
| Expense invoice | Finance viewers (appointed admins and read-only shareholders) |
| Payment proof | Finance viewers, booking owner, or the holder of the current private management token for that external booking |
| Asset warranty | Members, shareholders and admins with maintenance viewing access |
| Maintenance evidence | Finance viewers with maintenance access, or the task's submitting or assigned member |

All four use authenticated downloads at `/api/documents/<id>`. An ordinary link alone grants nothing. A staged upload is private to its uploader or its authorized guest booking. Saving the parent claims it once in the same transaction; copying its link to a different record does not transfer access. Replaced attachments are no longer downloadable through the old record. Data retention/cleanup of detached blobs is a separate, deliberate operation; do not delete them during rollout.

Owners and authorized external guests can submit **pending** booking payments. Only finance admins may confirm or post subscription/gateway details; check exactly one booking or subscription. External integrations use the existing guest management secret in an `Authorization: Bearer` header, never in a file URL. For guest proof uploads send the same header and `x-booking-reference` to the upload endpoint, then send the resulting private document URL with the payment. No online payment gateway or new guest checkout UI is introduced.

## Operator sequence (after separate approval)

1. **Prepare:** record the running image and resource/volume identities. Protect the public domain with a maintenance response, suspend scheduled writers, drain requests, and stop the old app. Keep routing closed until verification finishes. Do not allow overlapping old/new writers in a rolling deployment.
2. **Back up and verify:** take a matched PostgreSQL dump and uploads-volume backup **on the server only**. Test the dump in an isolated database and verify archive readability and file checksums. Do not proceed without a verified recovery point. Do not seed, reset or overwrite any existing volume or secrets.
3. **Provision:** create a **separate empty persistent volume** owned by UID/GID 1000, mode 0700, mounted at `/app/private-uploads`. For a one-off migration container using the reviewed image, also mount the existing volume **read-only** at `/legacy-uploads`. Set `LEGACY_UPLOAD_DIR=/legacy-uploads`, `PRIVATE_UPLOAD_DIR=/app/private-uploads`, the real `APP_BASE_URL`, and the existing runtime DB settings. Do not mount the old volume under `public`. Inspect reverse-proxy/CDN settings for any independent static alias or cached uploads; remove the alias and purge any cached old responses before reopening.
4. **Schema:** confirm the intended DB and whether the table already exists. Apply the reviewed additive SQL in `scripts/sql/release-1-private-documents.sql` exactly once, e.g. with `psql -v ON_ERROR_STOP=1` in the normal protected operator session. If already present, compare its schema, do not drop it. The serving process never changes the schema. Inside the new image use `node node_modules/prisma/build/index.js` rather than npx; runtime package managers are deliberately absent.
5. **Inventory:** in the migration container run the first command below. It checks the four live attachment columns, same-origin absolute and relative legacy URLs, allowed file types, physical paths, bounded file size, and existing private checksums. No record or legacy file changes. Missing files, unsafe filesystem entries, unsupported local paths and externally hosted evidence **block apply**. A third-party URL cannot be made private by this app: obtain the original through an approved channel, place a verified copy on private staging, and reconcile the reference under change control. Do not fetch arbitrary URLs, discard evidence or silently clear records. If needed, set `MIGRATION_ISSUES_FILE` to a **new server-private file outside any public directory** for affected record kinds/IDs; ordinary logs only show counts. Unreferenced regular files are retained in the offline archive, not published.
6. **Apply and verify:** review the counts, ensure free space for one copy per linked record, then run apply and verify below. Bytes are copied to private storage, SHA-256 checked, then the document metadata and parent URL are committed together with a compare-and-set guard. A shared legacy file gets independent copies/permissions per record. After interruption, resolve the issue, rerun dry-run and apply; identical completed copies are safe. Verify must report zero unresolved/local references and the expected private-document count. Retain the legacy volume unmodified and unmounted from the serving app.
7. **Start and smoke-test:** the serving app gets only the new private volume, not the old one. Its startup checks the mount, permissions and absence of old public files. Keep existing Google, SMTP, cron, DB and session settings. Verify health, one authorized download of each relevant kind, denial from a signed-out browser and an unrelated account, and a previously valid public URL returning 404. Confirm backup coverage now includes the **new** volume. Reopen traffic/schedules only after the worksheet imports/exports, booking flow, and fresh Coolify image scan have also been checked. Do not send test messages to family or post artificial financial records in production.
8. **Rollback:** keep traffic closed. Before reopening for writes, an approved matched restore or offline reverse mapping can restore the old DB references; preserve the private volume. **Never** expose the old public upload mount or serve the old build on the public internet as a quick rollback. If failures occur after new writes, freeze again and reconcile those writes before selecting a recovery point; do not restore a stale dump over them. Prefer a forward fix while the maintenance response remains active.

Commands for the one-off migration container (never part of startup):

```sh
node --import tsx scripts/migrate-documents.ts --dry-run
node --import tsx scripts/migrate-documents.ts --apply
node --import tsx scripts/migrate-documents.ts --verify
```

## Compatibility notes

Public house PDFs under `/docs` are intentionally unaffected. Existing emails containing old attachment URLs will no longer open them; users should open the authorized parent in the portal. URLs to documents hosted outside Reebok are not protected by this change. Previous public downloads cannot be recalled. Payment imports cannot reassign proofs; remove that column from import files and attach evidence to the proper record. OCR extraction does not publish its input URL as a document. Import/export uses literal workbook cells; the former ExcelJS archive stack is not used. Finance imports allow at most 5,000 rows per request.

## Local verification

Run `npm run test:integration` against its disposable Docker DB: it applies the real additive SQL to the preceding schema, checks for schema drift, tests role and guest authorization, rehearses all four document kinds including a blocked preflight and repeat execution, and imports a previous-version workbook through the admin HTTP endpoint. The fixture files contain no family data. For a built image, `bash scripts/test-release-image.sh <local-image-tag>` creates an isolated local network, throwaway PostgreSQL and private volume; it checks mount enforcement, runtime package inventory, migration CLI and DB-backed HTTP health. No host ports or production credentials are used.
