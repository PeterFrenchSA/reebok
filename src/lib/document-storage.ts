import { constants } from "node:fs";
import { mkdir, open, realpath } from "node:fs/promises";
import path from "node:path";

export const MAX_BYTES = 10 * 1024 * 1024;
export const MIME: Record<string, string[]> = {
  ".csv": ["text/csv", "application/csv", "application/vnd.ms-excel"],
  ".doc": ["application/msword"],
  ".docx": ["application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
  ".jpg": ["image/jpeg"],
  ".jpeg": ["image/jpeg"],
  ".pdf": ["application/pdf"],
  ".png": ["image/png"],
  ".txt": ["text/plain"],
  ".webp": ["image/webp"],
  ".xls": ["application/vnd.ms-excel"],
  ".xlsx": ["application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"]
};

export const validDocumentId = (id: string) => /^[a-f0-9]{32}$/.test(id);
export const docUrl = (id: string) => "/api/documents/" + id;

export async function privateRoot() {
  const dir =
    process.env.PRIVATE_UPLOAD_DIR ||
    (process.env.NODE_ENV !== "production" ? path.resolve(".private-uploads") : "");
  if (!path.isAbsolute(dir)) throw Error("An absolute PRIVATE_UPLOAD_DIR is required.");
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const root = await realpath(dir);
  const pub = await realpath(path.resolve("public"));
  if (root === pub || root.startsWith(pub + path.sep) || pub.startsWith(root + path.sep))
    throw Error("Invalid private storage location.");
  return root;
}

export async function readBlob(root: string, id: string) {
  if (!validDocumentId(id)) throw Error("Invalid document identifier.");
  const file = await open(path.join(root, id), constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || !stat.size || stat.size > MAX_BYTES) throw Error("Invalid document.");
    return await file.readFile();
  } finally {
    await file.close();
  }
}
