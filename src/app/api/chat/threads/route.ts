import type { NextResponse } from "next/server"

import { chatThreadRouteService } from "@/domains/chat/route-threads"
import { officialProjectChat } from "@/domains/projects/chat"
import { nextRouteResponse } from "@/lib/next-route-response"

export async function GET(request: Request): Promise<NextResponse> {
  const projectKey: string | null = new URL(request.url).searchParams.get("project")
  return nextRouteResponse.toNextResponse(
    projectKey === null ? await chatThreadRouteService.listThreads() : await officialProjectChat.listThreads(projectKey),
  )
}

export async function POST(request: Request): Promise<NextResponse> {
  const projectKey: string | null = new URL(request.url).searchParams.get("project")
  return nextRouteResponse.toNextResponse(
    projectKey === null ? await chatThreadRouteService.createThread() : await officialProjectChat.createThread(projectKey),
  )
}
