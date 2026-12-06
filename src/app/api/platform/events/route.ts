import { NextResponse } from "next/server";
import {
  deliveryApplied,
  EventRejectedError,
  MODULE_ENABLED,
  parseModuleEnabled,
  platformEventsEnabled,
  setUpFromPlatform,
} from "@/services/platformEventsService";
import { verifyPlatformSignature } from "@/services/platformLinkService";

export const dynamic = "force-dynamic";

const answer = (status: number, code: string, message: string) => NextResponse.json({ error: message, code, message, fieldErrors: [] }, { status });

/**
 * The platform's event webhook (ERP PORTAL_CONTRACT.md 11.3): `platform.module.enabled` for CRM sets the organisation
 * up from the Figbloom company profile (src/services/platformEventsService.ts). Signed exactly like the decision
 * webhook (`x-figbloom-signature`, `x-figbloom-timestamp`, `x-figbloom-delivery`, `x-figbloom-event`;
 * PLATFORM_WEBHOOK_SECRET); each delivery is applied once. Off (404) unless PLATFORM_EVENTS=on with the platform link
 * on; 401 without a good signature. Any other event type is acknowledged and left alone. A 4xx tells the platform not
 * to send the same bytes again; a 5xx asks it to retry.
 */
export async function POST(request: Request) {
  if (!platformEventsEnabled()) return answer(404, "NOT_FOUND", "Not found");
  const raw = await request.text();
  const ok = verifyPlatformSignature(
    process.env.PLATFORM_WEBHOOK_SECRET?.trim() ?? "",
    raw,
    request.headers.get("x-figbloom-signature"),
    request.headers.get("x-figbloom-timestamp"),
  );
  if (!ok) return answer(401, "UNAUTHORIZED", "Bad or missing signature.");
  const deliveryId = request.headers.get("x-figbloom-delivery")?.trim();
  if (!deliveryId || deliveryId.length > 200) return answer(400, "VALIDATION_FAILED", "x-figbloom-delivery is missing.");

  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return answer(400, "VALIDATION_FAILED", "Not JSON.");
  }
  const type = request.headers.get("x-figbloom-event") ?? (body as { event?: { type?: unknown } } | null)?.event?.type;
  if (type !== MODULE_ENABLED) return NextResponse.json({ ok: true, result: "ignored" });

  try {
    if (await deliveryApplied(deliveryId)) return NextResponse.json({ ok: true, result: "repeated" });
    const event = parseModuleEnabled(body);
    const result = await setUpFromPlatform(deliveryId, event);
    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    if (err instanceof EventRejectedError) return answer(err.status, err.status === 409 ? "CONFLICT" : "VALIDATION_FAILED", err.message);
    console.error("[platform-events] could not set the organisation up:", err instanceof Error ? err.message : err);
    return answer(500, "INTERNAL", "Could not set the organisation up; the platform will retry.");
  }
}
