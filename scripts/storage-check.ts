/**
 * Checks the real object store from this computer (P2-04, FIG-1587): settings, signed upload, signed download,
 * CORS preflight and cleanup. Usage: npm run storage:check
 * Reads S3_* from the environment (a local .env is loaded). Optional CHECK_ORIGIN (default https://figbloom-crm.vercel.app).
 */
import "dotenv/config";
import { formatReport, runStorageCheck } from "./lib/storageCheck";

runStorageCheck({ env: process.env })
  .then((steps) => {
    console.log(formatReport(steps));
    process.exit(steps.every((s) => s.ok) ? 0 : 1);
  })
  .catch((err) => {
    console.error("Storage check crashed:", err instanceof Error ? err.name : "error");
    process.exit(1);
  });
