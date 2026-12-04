import type { NextResponse } from "next/server"
import { officialProjectPublisher } from "@/domains/projects/publish"
import { nextRouteResponse } from "@/lib/next-route-response"

export async function POST(request: Request): Promise<NextResponse> {
  return nextRouteResponse.toNextResponse(await officialProjectPublisher.handlePublishRequest(request))
}
