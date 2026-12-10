import * as Sentry from "@sentry/nextjs";

/**
 * Server/edge Sentry init (FIG-753) -- Next.js's own instrumentation hook
 * (not Sentry-specific naming; this file and `register()` are a built-in
 * Next.js convention Sentry's build plugin also relies on). Runs once per
 * server process/edge isolate before any request is handled.
 *
 * This app has no edge-runtime routes today (no `middleware.ts`, no route
 * declares `export const runtime = "edge"`), so the `edge` branch is dead
 * code for now -- kept anyway so adding one later doesn't silently skip
 * Sentry for it.
 */
export async function register() {
  // No integration here attaches IP address/cookies/headers by default in
  // this SDK version -- `beforeSend` (scrubSentryEvent) is the active
  // defense for data the app itself puts into an event.
  const sharedOptions = {
    dsn: process.env.NEXT_PUBLIC_SENTRY_DSN,
    environment: process.env.SENTRY_ENVIRONMENT ?? process.env.NODE_ENV,
    tracesSampleRate: 0.1,
  };

  if (process.env.NEXT_RUNTIME === "nodejs") {
    // FIG-1196: production must never boot with a dev account in the database.
    // A throw here would leave `next start` listening and answering every
    // request with a 500, so the process exits instead: an orchestrator sees a
    // crash, not a server that is merely unhealthy.
    const { enforceNoDevAccountsInProduction } = await import(
      "./auth/devAccountGuard"
    );
    await enforceNoDevAccountsInProduction();

    // FIG-1257: a production deployment must have the real antivirus (CLAMD_HOST); same exit-on-failure reasoning.
    const { enforceAntivirusInProduction } = await import("./storage/antivirusGuard");
    enforceAntivirusInProduction();

    // P2-04: a production deployment must keep files in a real bucket, not the server's scratch disk.
    const { enforceDurableStorageInProduction } = await import("./storage/durableStorageGuard");
    enforceDurableStorageInProduction();

    // The app must connect as the least-privilege application role, never fall back to the owner login.
    const { enforceAppDatabaseUrl } = await import("./db/appRoleGuard");
    enforceAppDatabaseUrl();

    // MVP-11: a production deployment with no way to send email would drop invites and resets without a sign. Loud, not fatal.
    if (process.env.NODE_ENV === "production") {
      const { emailConfigProblem } = await import("./auth/email");
      const problem = emailConfigProblem();
      if (problem) console.error(`[email] ERROR: ${problem}`);
    }

    const { scrubSentryEvent } = await import("./lib/sentryScrub");
    Sentry.init({
      ...sharedOptions,
      beforeSend: scrubSentryEvent,
      beforeSendTransaction: scrubSentryEvent,
    });
  }

  if (process.env.NEXT_RUNTIME === "edge") {
    const { scrubSentryEvent } = await import("./lib/sentryScrub");
    Sentry.init({
      ...sharedOptions,
      beforeSend: scrubSentryEvent,
      beforeSendTransaction: scrubSentryEvent,
    });
  }
}

/**
 * Reports errors Next.js itself catches during rendering/data fetching
 * (the framework-level counterpart to `global-error.tsx`'s client-render
 * catch and `handleRoute.ts`'s API-route catch) -- `captureRequestError`
 * applies the same client Sentry was `init`-ed with above, so the same
 * `beforeSend` scrub still runs.
 */
export const onRequestError = Sentry.captureRequestError;
