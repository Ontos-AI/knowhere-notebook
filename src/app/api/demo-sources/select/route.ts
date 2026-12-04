import { NextResponse } from "next/server"
import { selectDemoSources } from "@/domains/demo/route-selection"
import { isOfficialProjectRolloutEnabled } from "@/domains/projects/is-official-project-rollout-enabled"

export function POST(request: Request): Promise<NextResponse> {
  if (isOfficialProjectRolloutEnabled()) return Promise.resolve(NextResponse.json({ message: "The shared demo has been retired." }, { status: 410 }))
  return selectDemoSources(request, true)
}
