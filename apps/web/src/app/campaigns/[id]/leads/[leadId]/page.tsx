"use client";

import { useEffect } from "react";
import { useParams, useRouter } from "next/navigation";

/**
 * Lead detail is a drawer on the campaign's Leads tab now, not its own page.
 * This route is kept so older links keep resolving.
 */
export default function LegacyLeadPage() {
  const params = useParams();
  const router = useRouter();

  useEffect(() => {
    router.replace(`/campaigns/${params.id}?tab=leads&lead=${params.leadId}`);
  }, [router, params.id, params.leadId]);

  return null;
}
