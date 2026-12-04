import type { NextResponse } from "next/server"

import { chatAnswerRouteService } from "@/domains/chat/route-answer"
import { officialProjectChat } from "@/domains/projects/chat"
import { nextRouteResponse } from "@/lib/next-route-response"
import { routeResult } from "@/lib/route-result"

export async function POST(request: Request): Promise<NextResponse> {
  const projectKey: string | null = new URL(request.url).searchParams.get("project")
  const body: unknown = await routeResult.readJsonOrNull(request)
  const result = projectKey === null
    ? await chatAnswerRouteService.answerChat({ body })
    : await officialProjectChat.answer(projectKey, body)

  return nextRouteResponse.toNextResponse(result)
}
