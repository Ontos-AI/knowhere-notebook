"use client"

import { useEffect, useMemo, useRef, useState } from "react"
import type { ReactElement } from "react"
import { usePathname } from "next/navigation"
import { SWRConfig } from "swr"
import {
  WorkspaceShellLayout,
  type ContentView,
  type PanelId,
} from "@/components/workspace-shell-layout"
import { useWorkspaceDesktopPanels } from "@/components/workspace-desktop-panels"
import { useWorkspaceCitationFocus } from "@/components/workspace-citation-focus"
import { useWorkspaceChatWorkflow } from "@/components/workspace-chat-workflow"
import { useWorkspaceFolderWorkflow } from "@/components/workspace-folder-workflow"
import { useWorkspaceSourceWorkflow } from "@/components/workspace-source-workflow"
import { workspaceShellState } from "@/components/workspace-shell-state"
import {
  identifyUser,
  resetUser,
  trackNotebookWorkspaceFirstDocumentUploaded,
  trackPageView,
  type AnalyticsContext,
} from "@/lib/posthog"
import { workspaceClient } from "@/domains/workspace/client"
import type { officialProjectDirectory } from "@/domains/projects/directory"
import type {
  ChatMessageView,
  ChatThreadView,
} from "@/domains/chat/types"
import type { ParsedChunkView } from "@/domains/chunks/types"
import type { FolderView } from "@/domains/folders/types"
import type {
  OfficialLibrarySourceView,
  SourceView,
} from "@/domains/sources/types"

export type { PanelId } from "@/components/workspace-shell-layout"

export const DESKTOP_PANEL_GUTTER_WIDTH =
  workspaceShellState.desktopPanelGutterWidth
export const DESKTOP_PANEL_MIN_WIDTHS =
  workspaceShellState.minimumDesktopPanelWidths

export type WorkspaceShellProps = {
  projectKey?: (typeof officialProjectDirectory.keys)[number]
  showOfficialProjects?: boolean
  statusMessage?: string
  user?: {
    id: string
    name: string | null
    email: string | null
  }
  workspace?: {
    id: string
    namespace: string
  }
  sources?: SourceView[]
  folders?: FolderView[]
  officialLibrarySources?: OfficialLibrarySourceView[]
  chatThreads?: ChatThreadView[]
  activeChatThreadId?: string | null
  chatMessages?: ChatMessageView[]
  citationSources?: SourceView[]
  chunkViewDocumentId?: string | null
  dashboardUrl?: string
  initialPrefetchedChunksBySourceId?: Record<string, ParsedChunkView[]>
  isGuest?: boolean
  loginUrl?: string
}

export function WorkspaceShell(props: WorkspaceShellProps): ReactElement {
  const cacheProvider = useMemo(() => () => new Map(), [])

  return (
    <SWRConfig
      value={{
        provider: cacheProvider,
        revalidateOnFocus: false,
        revalidateOnReconnect: false,
      }}
    >
      <WorkspaceShellContent {...props} />
    </SWRConfig>
  )
}

function WorkspaceShellContent({
  user,
  sources: initialSources,
  folders: initialFolders,
  officialLibrarySources,
  chatThreads: initialChatThreads,
  activeChatThreadId,
  chatMessages: initialChatMessages,
  citationSources: initialCitationSources,
  chunkViewDocumentId,
  dashboardUrl,
  workspace,
  initialPrefetchedChunksBySourceId,
  isGuest = false,
  loginUrl,
  projectKey,
  showOfficialProjects = false,
  statusMessage,
}: WorkspaceShellProps): ReactElement {
  const [mobilePanel, setMobilePanel] = useState<PanelId>(
    isGuest ? "content" : "chat",
  )
  const pathname = usePathname()
  const [contentView, setContentView] = useState<ContentView>("chunks")
  const sourceWorkflow = useWorkspaceSourceWorkflow({
    initialSelectedDocumentId: chunkViewDocumentId ?? null,
    initialSources: initialSources ?? [],
    isGuest,
    hasFixedSources: Boolean(projectKey),
  })
  const folderWorkflow = useWorkspaceFolderWorkflow({
    initialFolders: initialFolders ?? [],
    isGuest: isGuest || Boolean(projectKey),
    onSourceMoved: sourceWorkflow.handleSourceMoved,
  })
  const analyticsContext = useMemo<AnalyticsContext>(
    () => ({
      workspaceId: workspace?.id,
      workspaceNamespace: workspace?.namespace,
      userId: user?.id,
      isGuest,
    }),
    [isGuest, user?.id, workspace?.id, workspace?.namespace],
  )
  const chatWorkflow = useWorkspaceChatWorkflow({
    activeChatThreadId: activeChatThreadId ?? null,
    analyticsContext,
    initialChatMessages: initialChatMessages ?? [],
    initialChatThreads: initialChatThreads ?? [],
    initialCitationSources: initialCitationSources ?? [],
    isGuest,
    projectKey,
    sources: sourceWorkflow.sources,
    currentFolderId: folderWorkflow.currentFolderId,
  })
  const citationFocus = useWorkspaceCitationFocus({
    fetchChunks: workspaceClient.fetchChunks,
    initialPrefetchedChunksBySourceId:
      initialPrefetchedChunksBySourceId ?? undefined,
    onSelectSource: handleCitationSourceSelected,
    selectedSourceId: sourceWorkflow.selectedSourceId,
    sources: sourceWorkflow.sources,
    citationSources: chatWorkflow.citationSources,
  })
  const {
    desktopPanelWidths,
    minimumDesktopPanelWidth,
    handleDesktopLayoutElementChange,
    handleDesktopPanelElementChange,
    handleDesktopPanelExpand,
    handleDesktopPanelResize,
    handleDesktopPanelResizeEnd,
    handleDesktopPanelResizeStart,
  } = useWorkspaceDesktopPanels()

  function redirectToLogin(): void {
    window.location.href = loginUrl ?? "/login"
  }

  const selectedSourceTitle = citationFocus.selectedSource?.title ?? null

  function handleCitationSourceSelected(sourceId: string | null): void {
    setContentView("chunks")
    sourceWorkflow.setSelectedSourceId(sourceId)
  }

  function handleSourceSelected(sourceId: string | null): void {
    setContentView("chunks")
    citationFocus.handleSourceSelected(sourceId)
  }

  async function handleOfficialLibrarySourceAdd(
    demoSourceId: string,
  ): Promise<void> {
    await sourceWorkflow.handleOfficialLibrarySourceAdd(demoSourceId)
  }

  function handleLibraryOpen(): void {
    setContentView("library")
  }

  function handleMemoryOpen(): void {
    setContentView("memory")
  }

  function handleLibraryBack(): void {
    setContentView("chunks")
  }

  const hasMessages = chatWorkflow.chat.messages.length > 0
  const didTrackFirstDocumentRef = useRef(false)
  const analyticsContextRef = useRef(analyticsContext)
  const userId = user?.id
  const userEmail = user?.email
  const userName = user?.name

  useEffect(() => {
    analyticsContextRef.current = analyticsContext
  }, [analyticsContext])

  useEffect(() => {
    if (isGuest || !userId) {
      void resetUser()
      return
    }

    void identifyUser({
      id: userId,
      email: userEmail,
      name: userName,
    })
  }, [isGuest, userEmail, userId, userName])

  useEffect(() => {
    void trackPageView(analyticsContextRef.current)
  }, [pathname])

  function handleSourceUploaded(source: SourceView): void {
    if (!didTrackFirstDocumentRef.current && sourceWorkflow.sources.length === 0) {
      didTrackFirstDocumentRef.current = true
      void trackNotebookWorkspaceFirstDocumentUploaded({
        context: analyticsContext,
      })
    }
    sourceWorkflow.handleSourceUploaded(source)
  }

  return (
    <WorkspaceShellLayout
      archivingSourceIds={sourceWorkflow.archivingSourceIds}
      retryingSourceIds={sourceWorkflow.retryingSourceIds}
      addingLibrarySourceIds={sourceWorkflow.addingLibrarySourceIds}
      archivingThreadIds={chatWorkflow.archivingThreadIds}
      chat={chatWorkflow.chat}
      chatThreads={chatWorkflow.chatThreads}
      desktopPanelWidths={desktopPanelWidths}
      dashboardUrl={dashboardUrl}
      citationListViewRequestId={citationFocus.citationListViewRequestId}
      focusedChunk={citationFocus.focusedChunk}
      focusedPage={citationFocus.focusedPage}
      hasMessages={hasMessages}
      hasMoreSelectedChunks={citationFocus.hasMoreSelectedChunks}
      contentView={contentView}
      isCreatingThread={chatWorkflow.isCreatingThread}
      isGuest={isGuest}
      projectKey={projectKey}
      showOfficialProjects={showOfficialProjects}
      statusMessage={statusMessage}
      isSelectedAllChunksLoading={citationFocus.isSelectedAllChunksLoading}
      isSelectedChunksLoading={citationFocus.isSelectedChunksLoading}
      isSelectedChunksLoadingMore={citationFocus.isSelectedChunksLoadingMore}
      loadingThreadId={chatWorkflow.loadingThreadId}
      minimumDesktopPanelWidth={minimumDesktopPanelWidth}
      mobilePanel={mobilePanel}
      pendingCitationId={citationFocus.pendingCitationId}
      readySourceCount={sourceWorkflow.readySourceCount}
      selectedChunks={citationFocus.selectedChunks}
      selectedChunksMessage={citationFocus.selectedChunksMessage}
      selectedSourceFile={citationFocus.selectedSource?.originalFile ?? null}
      selectedSourceId={sourceWorkflow.selectedSourceId}
      selectedSourceTitle={selectedSourceTitle}
      selectedSourceView={citationFocus.selectedSource}
      sourceTitlesByDocumentId={sourceWorkflow.sourceTitlesByDocumentId}
      sources={sourceWorkflow.sources}
      folders={folderWorkflow.folders}
      currentFolderId={folderWorkflow.currentFolderId}
      creatingFolder={folderWorkflow.creatingFolder}
      deletingFolderIds={folderWorkflow.deletingFolderIds}
      movingSourceIds={folderWorkflow.movingSourceIds}
      officialLibrarySources={officialLibrarySources ?? []}
      user={user}
      analyticsContext={analyticsContext}
      onArchiveChatThread={chatWorkflow.handleArchiveChatThread}
      onArchiveSource={sourceWorkflow.handleArchiveSource}
      onRetrySource={sourceWorkflow.handleRetrySource}
      onChatSend={chatWorkflow.handleChatSend}
      onCitationClick={citationFocus.handleCitationClick}
      onCreateChatThread={chatWorkflow.handleCreateChatThread}
      onDesktopLayoutElementChange={handleDesktopLayoutElementChange}
      onDesktopPanelElementChange={handleDesktopPanelElementChange}
      onDesktopPanelExpand={handleDesktopPanelExpand}
      onDesktopPanelResize={handleDesktopPanelResize}
      onDesktopPanelResizeEnd={handleDesktopPanelResizeEnd}
      onDesktopPanelResizeStart={handleDesktopPanelResizeStart}
      onLoadAllChunks={citationFocus.handleLoadAllChunks}
      onLoadMoreChunks={citationFocus.handleLoadMoreChunks}
      onLoginClick={redirectToLogin}
      onLibraryBack={handleLibraryBack}
      onLibraryOpen={handleLibraryOpen}
      onMemoryOpen={handleMemoryOpen}
      onMobilePanelChange={setMobilePanel}
      onSelectChatThread={chatWorkflow.handleSelectChatThread}
      onSourceSelected={handleSourceSelected}
      onOfficialLibrarySourceAdd={handleOfficialLibrarySourceAdd}
      onSourceUploaded={handleSourceUploaded}
      onToggleIncluded={sourceWorkflow.handleToggleIncluded}
      onOpenFolder={folderWorkflow.handleOpenFolder}
      onCreateFolder={folderWorkflow.handleCreateFolder}
      onRenameFolder={folderWorkflow.handleRenameFolder}
      onMoveFolder={folderWorkflow.handleMoveFolder}
      onDeleteFolder={folderWorkflow.handleDeleteFolder}
      onMoveSourceToFolder={folderWorkflow.handleMoveSource}
    />
  )
}
