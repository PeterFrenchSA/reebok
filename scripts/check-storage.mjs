// Refuse to start the serving image if cutover left the legacy volume exposed or no private mount configured.
import { access, readFile, readdir, realpath } from "node:fs/promises";
import { constants } from "node:fs";
import path from "node:path";
const legacy = path.resolve("public/uploads");
const prior = await readdir(legacy).catch((error) => {
  if (error.code === "ENOENT") return [];
  throw error;
});
if (prior.length) throw Error("Remove the legacy public uploads mount before starting this release.");
const dest = await realpath(process.env.PRIVATE_UPLOAD_DIR);
const pub = await realpath("public");
const mounts = (await readFile("/proc/self/mountinfo", "utf8")).split("\n").map((line) => line.split(" ")[4]);
if (!mounts.includes(dest) || dest === pub || dest.startsWith(pub + "/") || pub.startsWith(dest + "/"))
  throw Error("Mount a dedicated persistent volume at PRIVATE_UPLOAD_DIR outside public.");
await access(dest, constants.R_OK | constants.W_OK | constants.X_OK);
