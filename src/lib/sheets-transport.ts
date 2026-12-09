import { Agent } from "node:https";
import { JWT } from "google-auth-library";
import { SheetsError } from "./sheets-report";

// This is the wait for each candidate address, not the whole request timeout.
const googleAgent = new Agent({ autoSelectFamily: true, autoSelectFamilyAttemptTimeout: 1500, keepAlive: true });

export function createSheetsAuth(email: string, key: string) {
  // An explicit agent bypasses Gaxios proxy discovery. Preserve configured proxies.
  const proxy = process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || process.env.http_proxy;
  return new JWT({ email, key, scopes: ["https://www.googleapis.com/auth/spreadsheets"],
    transporterOptions: { ...(proxy ? {} : { agent: googleAgent }), timeout: 15000, retry: false } });
}

type GoogleStage = "Google sign-in" | "Workbook metadata read" | "Workbook update";

export function googleFailure(stage: GoogleStage, error: unknown): SheetsError {
  const e = error as { response?: { status?: number }; name?: string; code?: string; cause?: { code?: string; name?: string } } | null;
  const status = e?.response?.status;
  const codes = [e?.name, e?.code, e?.cause?.name, e?.cause?.code];
  let detail: string;
  if (status === 429) detail = "Google rate limit reached; retry after backoff.";
  else if (status === 401 || (stage === "Google sign-in" && [400, 403].includes(status ?? 0))) detail = "Google rejected authentication. Check the service account, key and server clock.";
  else if (status === 403 || status === 404) detail = "Check the spreadsheet link, Sheets API and service-account Editor access.";
  else if (status === 400) detail = "Google rejected the workbook request. Check the managed tabs and sheet constraints.";
  else if (status && status >= 500) detail = "Google returned a server error; retry after backoff.";
  else if (codes.some(v => ["ETIMEDOUT", "ECONNABORTED", "TimeoutError", "AbortError", "ABORT_ERR"].includes(v ?? ""))) detail = "Connection or request timed out. Check outbound HTTPS connectivity to Google.";
  else if (codes.some(v => ["ENOTFOUND", "EAI_AGAIN"].includes(v ?? ""))) detail = "DNS lookup failed. Check the container's DNS resolution.";
  else detail = "Request failed. Check connectivity and the Google service status.";
  return new SheetsError(`${stage} failed: ${detail}${stage === "Workbook update" ? " Delivery could not be confirmed." : ""}`, 502);
}
