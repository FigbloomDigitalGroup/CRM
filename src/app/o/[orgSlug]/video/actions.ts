"use server";

import { requirePermission } from "@/auth/context";
import { ValidationError } from "@/auth/errors";
import { resolveRequestContext } from "@/auth/requestContext";
import { ApiError } from "@/lib/apiErrors";
import { MAX_MEETING_CODE, normalizeMeetingCode, organisationRoomName, organisationRoomSecret } from "@/lib/meetingRooms";
import { requireFeature } from "@/services/featureService";
import { deleteTranscript, getTranscript, listTranscripts, saveTranscript, summariseTranscript } from "@/services/meetingTranscriptService";

/** Every action here: the Communication feature and `meetings.schedule`, checked on the server. A server action carries Next.js's own origin check, so no other site can call it for a visitor. */
async function gated(orgSlug: string) {
  const ctx = await resolveRequestContext(orgSlug);
  await requireFeature(ctx.organizationId, "communication.group");
  requirePermission(ctx, "meetings.schedule");
  return ctx;
}

/** Turns what went wrong into one sentence for the person. Only messages written for people (validation, a 503 the API raised on purpose) are passed on. */
function sentence(err: unknown, fallback: string): string {
  if (err instanceof ValidationError) return err.message;
  if (err instanceof ApiError && err.status === 503) return err.message;
  if (err instanceof Error && err.name === "ForbiddenError") return "Your role cannot use meetings.";
  if (err instanceof Error && err.name === "NotFoundError") return "That transcript is not there any more.";
  return fallback;
}

export type Result<T> = ({ ok: true } & T) | { ok: false; message: string };

export type MeetingRoomResult = Result<{ roomName: string; domain: string; magicCookie: string | null }>;

/**
 * The Jitsi room a meeting code opens for the signed-in person's organisation. `JITSI_DOMAIN` is the video server (default meet.jit.si; use
 * 8x8.vc with `JITSI_VPAAS_MAGIC_COOKIE`, or your own server).
 */
export async function getMeetingRoomAction(orgSlug: string, code: string): Promise<MeetingRoomResult> {
  try {
    const ctx = await gated(orgSlug);
    const label = normalizeMeetingCode(String(code ?? ""));
    if (!label) throw new ValidationError("Enter a meeting code.");
    if (label.length > MAX_MEETING_CODE) throw new ValidationError(`A meeting code is at most ${MAX_MEETING_CODE} characters.`);
    const roomName = organisationRoomName(organisationRoomSecret(ctx.organizationId), label);
    const domain = (process.env.JITSI_DOMAIN || "meet.jit.si").trim();
    return { ok: true, roomName, domain, magicCookie: process.env.JITSI_VPAAS_MAGIC_COOKIE?.trim() || null };
  } catch (err) {
    return { ok: false, message: sentence(err, "The meeting room could not be opened. Try again, or ask your administrator.") };
  }
}

export type TranscriptItem = Awaited<ReturnType<typeof getTranscript>>;
export type TranscriptRow = Awaited<ReturnType<typeof listTranscripts>>["items"][number];

export async function saveTranscriptAction(orgSlug: string, input: { id?: string; code: string; participantName?: string; transcript: string }): Promise<Result<{ id: string }>> {
  try {
    const saved = await saveTranscript(await gated(orgSlug), input);
    return { ok: true, id: saved.id };
  } catch (err) {
    return { ok: false, message: sentence(err, "The transcript could not be saved.") };
  }
}

export async function listTranscriptsAction(orgSlug: string): Promise<Result<{ items: TranscriptRow[]; canSeeAll: boolean }>> {
  try {
    return { ok: true, ...(await listTranscripts(await gated(orgSlug))) };
  } catch (err) {
    return { ok: false, message: sentence(err, "The transcripts could not be loaded.") };
  }
}

export async function getTranscriptAction(orgSlug: string, id: string): Promise<Result<{ item: TranscriptItem }>> {
  try {
    return { ok: true, item: await getTranscript(await gated(orgSlug), id) };
  } catch (err) {
    return { ok: false, message: sentence(err, "The transcript could not be opened.") };
  }
}

export async function summariseTranscriptAction(orgSlug: string, id: string): Promise<Result<{ item: TranscriptItem }>> {
  try {
    return { ok: true, item: await summariseTranscript(await gated(orgSlug), id) };
  } catch (err) {
    return { ok: false, message: sentence(err, "The summary could not be written.") };
  }
}

export async function deleteTranscriptAction(orgSlug: string, id: string): Promise<{ ok: true } | { ok: false; message: string }> {
  try {
    await deleteTranscript(await gated(orgSlug), id);
    return { ok: true };
  } catch (err) {
    return { ok: false, message: sentence(err, "The transcript could not be deleted.") };
  }
}
