"use client";

import { useMember } from "../../data/member";
import { useApiQuery } from "../../data/hooks";
import type { SocialOverviewData } from "@/services/socialConnectionService";
import { SocialOverview } from "../social";

/** Marketing's home (key `social.view`): the Social overview, read through the API. Only what the connected accounts report, or the Connect prompt. */
export function SocialHome() {
  const { orgSlug } = useMember();
  const q = useApiQuery("getSocialOverview", { params: { orgSlug } });
  if (q.isLoading) return null;
  return <SocialOverview data={(q.data as SocialOverviewData | undefined) ?? null} />;
}
