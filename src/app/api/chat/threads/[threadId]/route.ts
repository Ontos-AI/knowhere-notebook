import type { NextRequest, NextResponse } from "next/server"

import { chatRouteRequest } from "@/domains/chat/route-request"
import { chatThreadRouteService } from "@/domains/chat/route-threads"
import { officialProjectChat } from "@/domains/projects/chat"
import { nextRouteResponse } from "@/lib/next-route-response"

type RouteContext = {
  params: Promise<{
    threadId: string
  }>
}

export async function GET(
  request: NextRequest,
  context: RouteContext,
): Promise<NextResponse> {
  const { threadId } = await context.params

  const projectKey: string | null = new URL(request.url).searchParams.get("project")
  return nextRouteResponse.toNextResponse(
    projectKey === null ? await chatThreadRouteService.getThread({ threadId }) : await officialProjectChat.getThread(projectKey, threadId),
  )
}

export async function PATCH(
  request: NextRequest,
  context: RouteContext,
): Promise<NextResponse> {
  const { threadId } = await context.params
  const archiveRequest = await chatRouteRequest.readArchiveThread({
    request,
    threadId,
  })
  if (!archiveRequest.ok) {
    return nextRouteResponse.toNextResponse(archiveRequest.result)
  }

  const projectKey: string | null = new URL(request.url).searchParams.get("project")
  return nextRouteResponse.toNextResponse(
    projectKey === null
      ? await chatThreadRouteService.archiveThread(archiveRequest.input)
      : await officialProjectChat.archiveThread(projectKey, threadId),
  )
}
