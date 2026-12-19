import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, act, within } from '@testing-library/react'
import { useParams } from 'react-router'
import type { Pipeline, Feature, IdeationItem, ShippedFeature, Workspace, TeamLevel } from '@main/types/workspace'

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

// The real overlay hosts xterm, which jsdom can't run; these tests only care whether the page mounts it.
vi.mock('../../../renderer/components/terminal/TerminalOverlay', () => ({
  TerminalOverlay: ({ workspaceSlug }: { workspaceSlug: string }) => <div data-testid="terminal-overlay">{workspaceSlug}</div>,
}))

vi.mock('react-markdown', () => ({
  default: ({ children }: { children: string }) => <div data-testid="markdown">{children}</div>,
}))

vi.mock('remark-gfm', () => ({ default: () => {} }))

vi.mock('react-window', () => ({
  List: ({
    rowComponent: Row,
    rowCount,
    rowProps,
  }: {
    rowComponent: React.ComponentType<Record<string, unknown> & { index: number; style: React.CSSProperties }>
    rowCount: number
    rowProps: Record<string, unknown>
  }) => (
    <div data-testid="fixed-size-list">
      {Array.from({ length: rowCount }, (_, i) => (
        <Row key={i} index={i} style={{}} {...rowProps} ariaAttributes={{ 'aria-posinset': i + 1, 'aria-setsize': rowCount, role: 'listitem' as const }} />
      ))}
    </div>
  ),
}))

const mockWorkspaceStore = vi.hoisted(() => ({
  workspaces: [] as Workspace[],
  loading: false,
  createWarnings: new Map<string, readonly string[]>(),
  dismissWarning: vi.fn(),
  remove: vi.fn().mockResolvedValue(undefined),
  fetchAll: vi.fn().mockResolvedValue(undefined),
  fetchOne: vi.fn().mockResolvedValue(undefined),
  selectWorkspace: vi.fn(),
  updateConfig: vi.fn().mockResolvedValue(undefined),
  initListeners: vi.fn().mockReturnValue(() => {}),
}))

vi.mock('../../../renderer/stores/workspace-store', () => ({
  useWorkspaceStore: vi.fn((selector?: (s: typeof mockWorkspaceStore) => unknown) =>
    selector ? selector(mockWorkspaceStore) : mockWorkspaceStore,
  ),
}))

// Mock react-router
const mockNavigate = vi.fn()
vi.mock('react-router', () => ({
  useParams: vi.fn().mockReturnValue({ slug: 'test-ws' }),
  useNavigate: () => mockNavigate,
}))

const mockDocViewerStore = vi.hoisted(() => ({
  openFolder: vi.fn(),
  openFile: vi.fn(),
  mode: 'closed' as const,
  close: vi.fn(),
  retry: vi.fn(),
  treeLoading: false,
  fileLoading: false,
  error: null,
  file: null,
}))

vi.mock('../../../renderer/stores/docviewer-store', () => ({
  useDocViewerStore: vi.fn((selector?: (s: typeof mockDocViewerStore) => unknown) =>
    selector ? selector(mockDocViewerStore) : mockDocViewerStore,
  ),
}))

vi.mock('../../../renderer/stores/settings-store', () => ({
  useSettingsStore: vi.fn((selector?: (s: { config: { appearance: { compactView: boolean } } | null }) => unknown) =>
    selector ? selector({ config: { appearance: { compactView: false } } }) : { config: null },
  ),
}))

// Mock window.cornerOffice
Object.defineProperty(window, 'cornerOffice', {
  value: {
    workspace: {
      getDetail: vi.fn().mockResolvedValue({ ok: true, data: null }),
    },
  },
  writable: true,
})

// ---------------------------------------------------------------------------
// Imports
// ---------------------------------------------------------------------------

import { PipelineTrack } from '../../../renderer/components/workspace/PipelineTrack'
import { ParkedPipelines } from '../../../renderer/components/workspace/ParkedPipelines'
import { FeatureCard } from '../../../renderer/components/workspace/FeatureCard'
import { IdeationCard } from '../../../renderer/components/workspace/IdeationCard'
import { FeatureBoard } from '../../../renderer/components/workspace/FeatureBoard'
import { MemoryPanel } from '../../../renderer/components/workspace/MemoryPanel'
import { ReadmePanel } from '../../../renderer/components/workspace/ReadmePanel'
import { WorkspaceTabs } from '../../../renderer/components/workspace/WorkspaceTabs'
import { HistoryTimeline } from '../../../renderer/components/workspace/HistoryTimeline'
import WorkspaceDetail from '../../../renderer/pages/WorkspaceDetail'
import { setPendingReturnFocus } from '../../../renderer/utils/code-explorer-return-focus'
import { assertNoNestedInteractive } from '../../helpers/a11y'
import { workspaceRegistryFields } from '../../helpers/workspace-fixture'
import { useSandboxStore } from '../../../renderer/stores/sandbox-store'
import { useTerminalStore } from '../../../renderer/stores/terminal-store'
import type { SandboxStatus } from '@main/types/sandbox'

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makePipeline(overrides: Partial<Pipeline> = {}): Pipeline {
  return {
    slug: '0001-my-feature',
    featureName: 'My Feature',
    featureId: '0001',
    pipelineType: 'full',
    stage: 'design',
    gate: 1,
    branch: 'feat/my-feature',
    planFile: null,
    taskList: null,
    started: '2024-01-01',
    fixCycles: 0,
    parkedAt: null,
    lastDecision: null,
    ...overrides,
  }
}

function makeFeature(overrides: Partial<Feature> = {}): Feature {
  return {
    id: '0001',
    name: 'My Feature',
    slug: '0001-my-feature',
    status: 'in_progress',
    pipelineType: 'full',
    gateProgress: 2,
    isParked: false,
    shippedDate: null,
    directory: '/path/to/feature',
    ...overrides,
  }
}

function makeIdeationItem(overrides: Partial<IdeationItem> = {}): IdeationItem {
  return {
    filename: 'cool-idea.md',
    title: 'Cool Idea',
    lastModified: new Date().toISOString(),
    path: '/path/cool-idea.md',
    ...overrides,
  }
}

function makeShippedFeature(overrides: Partial<ShippedFeature> = {}): ShippedFeature {
  return {
    id: '0001',
    name: 'Shipped Feature',
    shippedDate: '2024-01-15',
    pipelineType: 'full',
    gatesPassed: '3/3 passed',
    fixCycles: { design: 0, plan: 0, impl: 1, reviewFixes: 0, total: 1 },
    filesChanged: '12 files',
    testsInfo: '150 passing',
    mode: 'default',
    keyComponents: 'Auth, API',
    qualityScore: 90,
    ...overrides,
  }
}

function makeLevel(overrides: Partial<TeamLevel> = {}): TeamLevel {
  return {
    number: 2,
    name: 'Alpha',
    xpRequired: 500,
    xpCurrent: 250,
    ...overrides,
  }
}

function makeWorkspace(overrides: Partial<Workspace> = {}): Workspace {
  return {
    slug: 'test-ws',
    path: '/home/user/test-ws',
    ...workspaceRegistryFields('/home/user/test-ws'),
    displayName: 'Test Workspace',
    docsRoot: '/home/user/test-ws/docs',
    docsRootExists: true,
    repoRootStatus: 'ok',
    status: 'active',
    nextFeatureId: 2,
    projectContext: 'A test project.',
    activePipelines: [],
    parkedPipelines: [],
    features: [],
    ideationItems: [],
    shippedFeatures: [],
    lastActivityTimestamp: null,
    weekShipCount: 0,
    level: makeLevel(),
    xp: 250,
    readmeContent: null,
    ...overrides,
  }
}

// ---------------------------------------------------------------------------
// PipelineTrack
// ---------------------------------------------------------------------------

describe('PipelineTrack', () => {
  it('renders feature name', () => {
    render(<PipelineTrack pipeline={makePipeline()} />)
    expect(screen.getByText('My Feature')).toBeInTheDocument()
  })

  it('renders feature ID', () => {
    render(<PipelineTrack pipeline={makePipeline({ featureId: '0001' })} />)
    expect(screen.getByText('#0001')).toBeInTheDocument()
  })

  it('renders branch name', () => {
    render(<PipelineTrack pipeline={makePipeline({ branch: 'feat/my-feature' })} />)
    expect(screen.getByText('feat/my-feature')).toBeInTheDocument()
  })

  it('renders pipeline type badge', () => {
    render(<PipelineTrack pipeline={makePipeline({ pipelineType: 'full' })} />)
    expect(screen.getByText('Full')).toBeInTheDocument()
  })

  it('renders gate labels for full pipeline', () => {
    render(<PipelineTrack pipeline={makePipeline({ pipelineType: 'full' })} />)
    expect(screen.getByRole('listitem', { name: /Gate 1/ })).toBeInTheDocument()
    expect(screen.getByRole('listitem', { name: /Gate 2/ })).toBeInTheDocument()
    expect(screen.getByRole('listitem', { name: /Gate 3/ })).toBeInTheDocument()
  })

  it('renders simplified track for light pipeline', () => {
    render(<PipelineTrack pipeline={makePipeline({ pipelineType: 'light', stage: 'implementing' })} />)
    expect(screen.queryByRole('list')).not.toBeInTheDocument()
    expect(screen.getByText('Light')).toBeInTheDocument()
  })

  it('shows fix cycles when > 0', () => {
    render(<PipelineTrack pipeline={makePipeline({ fixCycles: 2 })} />)
    expect(screen.getByText('2 fixes')).toBeInTheDocument()
  })

  // --- Review changes (TRD §3.8.3 FR-3, step 2.22) -------------------------

  it('renders a Review button when onReview is provided and calls it with the pipeline', () => {
    const onReview = vi.fn()
    const pipeline = makePipeline()
    render(<PipelineTrack pipeline={pipeline} onReview={onReview} workspaceSlug="ws" />)
    fireEvent.click(screen.getByRole('button', { name: /review/i }))
    expect(onReview).toHaveBeenCalledWith(pipeline)
  })

  it('does not render a Review button when onReview is omitted (card stays non-interactive)', () => {
    const { container } = render(<PipelineTrack pipeline={makePipeline()} />)
    expect(screen.queryByRole('button', { name: /review/i })).not.toBeInTheDocument()
    assertNoNestedInteractive(container)
  })

  it('Review button carries a workspace-scoped data-return-focus id', () => {
    render(<PipelineTrack pipeline={makePipeline({ slug: '0009-x' })} onReview={vi.fn()} workspaceSlug="ws" />)
    expect(screen.getByRole('button', { name: /review/i })).toHaveAttribute('data-return-focus', 'review:ws:0009-x')
  })

  // Fix #137 (HIGH): the accessible name must distinguish which pipeline a
  // Review button belongs to — "Review" alone is identical across every
  // pipeline on the page.
  it("Review button's accessible name includes the pipeline's feature name", () => {
    render(<PipelineTrack pipeline={makePipeline({ featureName: 'Webhook Retry' })} onReview={vi.fn()} workspaceSlug="ws" />)
    expect(screen.getByRole('button', { name: /review changes:.*webhook retry/i })).toBeInTheDocument()
  })

  it('two PipelineTracks with different feature names get distinct Review button accessible names', () => {
    render(
      <>
        <PipelineTrack pipeline={makePipeline({ featureName: 'Webhook Retry', slug: 'a' })} onReview={vi.fn()} workspaceSlug="ws" />
        <PipelineTrack pipeline={makePipeline({ featureName: 'Slug Directories', slug: 'b' })} onReview={vi.fn()} workspaceSlug="ws" />
      </>,
    )
    const buttons = screen.getAllByRole('button', { name: /review changes:/i })
    expect(buttons).toHaveLength(2)
    expect(buttons[0]).toHaveAccessibleName('Review changes: Webhook Retry')
    expect(buttons[1]).toHaveAccessibleName('Review changes: Slug Directories')
  })
})

// ---------------------------------------------------------------------------
// ParkedPipelines
// ---------------------------------------------------------------------------

describe('ParkedPipelines', () => {
  it('renders nothing when empty', () => {
    const { container } = render(<ParkedPipelines pipelines={[]} />)
    expect(container.firstChild).toBeNull()
  })

  it('renders parked pipeline cards', () => {
    render(<ParkedPipelines pipelines={[makePipeline({ parkedAt: '2024-01-10T00:00:00Z' })]} />)
    expect(screen.getByText('My Feature')).toBeInTheDocument()
  })

  it('shows parked count', () => {
    render(
      <ParkedPipelines
        pipelines={[makePipeline({ featureName: 'A' }), makePipeline({ featureName: 'B' })]}
      />,
    )
    expect(screen.getByText('Parked (2)')).toBeInTheDocument()
  })

  it('shows last decision when present', () => {
    const p = makePipeline({ lastDecision: 'Waiting on API team' })
    render(<ParkedPipelines pipelines={[p]} />)
    expect(screen.getByText('Waiting on API team')).toBeInTheDocument()
  })
})

// ---------------------------------------------------------------------------
// FeatureCard
// ---------------------------------------------------------------------------

describe('FeatureCard', () => {
  it('renders feature name', () => {
    render(<FeatureCard feature={makeFeature()} />)
    expect(screen.getByText('My Feature')).toBeInTheDocument()
  })

  it('renders feature ID', () => {
    render(<FeatureCard feature={makeFeature({ id: '0001' })} />)
    expect(screen.getByText('#0001')).toBeInTheDocument()
  })

  it('shows parked badge when isParked=true', () => {
    render(<FeatureCard feature={makeFeature({ isParked: true })} />)
    expect(screen.getByText('Parked')).toBeInTheDocument()
  })

  it('shows gate dots for full pipeline', () => {
    render(<FeatureCard feature={makeFeature({ pipelineType: 'full', gateProgress: 2 })} />)
    expect(screen.getByLabelText('2 of 3 gates passed')).toBeInTheDocument()
  })

  it('shows pipeline type badge', () => {
    render(<FeatureCard feature={makeFeature({ pipelineType: 'light' })} />)
    expect(screen.getByText('light')).toBeInTheDocument()
  })

  // --- Card body click/keyboard activation (role="button" operability) -----

  it('calls onClick when the card body is clicked', () => {
    const onClick = vi.fn()
    const feature = makeFeature()
    render(<FeatureCard feature={feature} onClick={onClick} />)
    fireEvent.click(screen.getByRole('button', { name: /feature:/i }))
    expect(onClick).toHaveBeenCalledWith(feature)
  })

  it('calls onClick on Enter key (role="button" must be keyboard-operable)', () => {
    const onClick = vi.fn()
    const feature = makeFeature()
    render(<FeatureCard feature={feature} onClick={onClick} />)
    fireEvent.keyDown(screen.getByRole('button', { name: /feature:/i }), { key: 'Enter' })
    expect(onClick).toHaveBeenCalledWith(feature)
  })

  it('calls onClick on Space key', () => {
    const onClick = vi.fn()
    const feature = makeFeature()
    render(<FeatureCard feature={feature} onClick={onClick} />)
    fireEvent.keyDown(screen.getByRole('button', { name: /feature:/i }), { key: ' ' })
    expect(onClick).toHaveBeenCalledWith(feature)
  })

  it('ignores other keys (no-op, no crash)', () => {
    const onClick = vi.fn()
    render(<FeatureCard feature={makeFeature()} onClick={onClick} />)
    fireEvent.keyDown(screen.getByRole('button', { name: /feature:/i }), { key: 'a' })
    expect(onClick).not.toHaveBeenCalled()
  })

  // --- Review changes sibling button (TRD §3.8.3 FR-3, H-U1 pattern, 2.22) --

  it('renders a sibling Review button (not nested inside role=button) when onReview is provided', () => {
    const onReview = vi.fn()
    const feature = makeFeature()
    const { container } = render(
      <FeatureCard feature={feature} onClick={vi.fn()} onReview={onReview} workspaceSlug="ws" />,
    )
    fireEvent.click(screen.getByRole('button', { name: /review changes/i }))
    expect(onReview).toHaveBeenCalledWith(feature)
    assertNoNestedInteractive(container)
  })

  it('does not render a Review button when onReview is omitted', () => {
    render(<FeatureCard feature={makeFeature()} onClick={vi.fn()} />)
    expect(screen.queryByRole('button', { name: /review changes/i })).not.toBeInTheDocument()
  })

  it('Review button carries a workspace-scoped data-return-focus id', () => {
    render(<FeatureCard feature={makeFeature({ slug: '0009-x' })} onReview={vi.fn()} workspaceSlug="ws" />)
    expect(screen.getByRole('button', { name: /review changes/i })).toHaveAttribute(
      'data-return-focus',
      'review-card:ws:0009-x',
    )
  })

  it('clicking Review does not also trigger the card onClick (sibling, not nested)', () => {
    const onClick = vi.fn()
    const onReview = vi.fn()
    render(<FeatureCard feature={makeFeature()} onClick={onClick} onReview={onReview} workspaceSlug="ws" />)
    fireEvent.click(screen.getByRole('button', { name: /review changes/i }))
    expect(onReview).toHaveBeenCalledTimes(1)
    expect(onClick).not.toHaveBeenCalled()
  })
})

// ---------------------------------------------------------------------------
// IdeationCard
// ---------------------------------------------------------------------------

describe('IdeationCard', () => {
  it('renders title', () => {
    render(<IdeationCard item={makeIdeationItem({ title: 'Big Idea' })} />)
    expect(screen.getByText('Big Idea')).toBeInTheDocument()
  })

  it('calls onClick when clicked', () => {
    const onClickMock = vi.fn()
    const item = makeIdeationItem({ title: 'Clickable Idea' })
    render(<IdeationCard item={item} onClick={onClickMock} />)
    fireEvent.click(screen.getByRole('button'))
    expect(onClickMock).toHaveBeenCalledWith(item)
  })

  it('calls onClick on Enter key', () => {
    const onClickMock = vi.fn()
    const item = makeIdeationItem({ title: 'Key Idea' })
    render(<IdeationCard item={item} onClick={onClickMock} />)
    fireEvent.keyDown(screen.getByRole('button'), { key: 'Enter' })
    expect(onClickMock).toHaveBeenCalledWith(item)
  })

  it('calls onClick on Space key', () => {
    const onClickMock = vi.fn()
    const item = makeIdeationItem({ title: 'Space Idea' })
    render(<IdeationCard item={item} onClick={onClickMock} />)
    fireEvent.keyDown(screen.getByRole('button'), { key: ' ' })
    expect(onClickMock).toHaveBeenCalledWith(item)
  })

  it('does not have button role without onClick', () => {
    render(<IdeationCard item={makeIdeationItem()} />)
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
  })
})

// ---------------------------------------------------------------------------
// FeatureBoard
// ---------------------------------------------------------------------------

describe('FeatureBoard', () => {
  it('renders all column headers', () => {
    render(<FeatureBoard features={[]} ideationItems={[]} />)
    expect(screen.getByText('Ideation')).toBeInTheDocument()
    expect(screen.getByText('TODO')).toBeInTheDocument()
    expect(screen.getByText('In Progress')).toBeInTheDocument()
    expect(screen.getByText('Done')).toBeInTheDocument()
  })

  it('shows empty state for empty columns', () => {
    render(<FeatureBoard features={[]} ideationItems={[]} />)
    // Empty columns render blank spacer divs instead of "Empty" text
    expect(screen.queryByText('Empty')).not.toBeInTheDocument()
    // All 4 column headers should still be present
    expect(screen.getByText('Ideation')).toBeInTheDocument()
    expect(screen.getByText('TODO')).toBeInTheDocument()
    expect(screen.getByText('In Progress')).toBeInTheDocument()
    expect(screen.getByText('Done')).toBeInTheDocument()
  })

  it('places features in correct columns', () => {
    const features = [
      makeFeature({ slug: 'f1', name: 'Todo Item', status: 'todo' }),
      makeFeature({ slug: 'f2', name: 'WIP Item', status: 'in_progress' }),
      makeFeature({ slug: 'f3', name: 'Done Item', status: 'done' }),
    ]
    render(<FeatureBoard features={features} ideationItems={[]} />)
    expect(screen.getByText('Todo Item')).toBeInTheDocument()
    expect(screen.getByText('WIP Item')).toBeInTheDocument()
    expect(screen.getByText('Done Item')).toBeInTheDocument()
  })

  it('renders ideation items', () => {
    render(
      <FeatureBoard
        features={[]}
        ideationItems={[makeIdeationItem({ title: 'My Idea' })]}
      />,
    )
    expect(screen.getByText('My Idea')).toBeInTheDocument()
  })

  it('shows count badge for non-empty columns', () => {
    const features = [makeFeature({ status: 'todo' })]
    render(<FeatureBoard features={features} ideationItems={[]} />)
    // Count badge: 1
    expect(screen.getByText('1')).toBeInTheDocument()
  })

  it('calls openFolder when feature is clicked with workspaceSlug', () => {
    const feature = makeFeature({ status: 'todo', directory: '/features/auth' })
    render(<FeatureBoard features={[feature]} ideationItems={[]} workspaceSlug="test-ws" />)
    fireEvent.click(screen.getByLabelText(/My Feature/))
    expect(mockDocViewerStore.openFolder).toHaveBeenCalledWith('/features/auth', 'test-ws')
  })

  it('calls openFile when ideation item is clicked with workspaceSlug', () => {
    const item = makeIdeationItem({ path: '/ideas/big-idea.md' })
    render(<FeatureBoard features={[]} ideationItems={[item]} workspaceSlug="test-ws" />)
    fireEvent.click(screen.getByLabelText(/Cool Idea/))
    expect(mockDocViewerStore.openFile).toHaveBeenCalledWith('/ideas/big-idea.md', 'test-ws')
  })

  // --- Review changes: In Progress column only (TRD §3.8.3 FR-3, 2.22) -----

  it('wires onReview only into the In Progress column, not TODO or Done', () => {
    const onReview = vi.fn()
    const features = [
      makeFeature({ slug: 'f1', name: 'Todo Item', status: 'todo' }),
      makeFeature({ slug: 'f2', name: 'WIP Item', status: 'in_progress' }),
      makeFeature({ slug: 'f3', name: 'Done Item', status: 'done' }),
    ]
    render(<FeatureBoard features={features} ideationItems={[]} workspaceSlug="test-ws" onReview={onReview} />)
    fireEvent.click(screen.getByRole('button', { name: /review changes: wip item/i }))
    expect(onReview).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('button', { name: /review changes: todo item/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /review changes: done item/i })).not.toBeInTheDocument()
  })

  it('does not render Review buttons without a workspaceSlug', () => {
    const onReview = vi.fn()
    render(
      <FeatureBoard features={[makeFeature({ status: 'in_progress' })]} ideationItems={[]} onReview={onReview} />,
    )
    expect(screen.queryByRole('button', { name: /review changes/i })).not.toBeInTheDocument()
  })

  // --- Column cap + Done ordering ------------------------------------------

  function makeMany(count: number, status: Feature['status'], prefix: string): Feature[] {
    return Array.from({ length: count }, (_, i) => {
      const id = String(i + 1).padStart(4, '0')
      return makeFeature({ id, slug: `${id}-${prefix}`, name: `${prefix} ${id}`, status })
    })
  }

  it('caps a column at 8 cards, newest first for Done, and expands/collapses', () => {
    render(<FeatureBoard features={makeMany(10, 'done', 'done')} ideationItems={[]} />)
    expect(screen.getAllByLabelText(/feature: done 00/i)).toHaveLength(8)
    expect(screen.getByLabelText(/done 0010/i)).toBeInTheDocument()
    expect(screen.getByLabelText(/done 0003/i)).toBeInTheDocument()
    expect(screen.queryByLabelText(/done 0002/i)).not.toBeInTheDocument()

    const button = screen.getByRole('button', { name: 'Show 2 more' })
    expect(button).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(button)
    expect(screen.getAllByLabelText(/feature: done 00/i)).toHaveLength(10)
    const less = screen.getByRole('button', { name: 'Show less' })
    expect(less).toHaveAttribute('aria-expanded', 'true')
    fireEvent.click(less)
    expect(screen.getAllByLabelText(/feature: done 00/i)).toHaveLength(8)
  })

  it('orders Done newest first without mutating the input', () => {
    const features = [
      makeFeature({ id: '0001', slug: '0001-a', name: 'Old', status: 'done' }),
      makeFeature({ id: '0032', slug: '0032-b', name: 'New', status: 'done' }),
    ]
    render(<FeatureBoard features={features} ideationItems={[]} />)
    const cards = screen.getAllByLabelText(/feature: (old|new)/i)
    expect(cards[0]).toHaveAccessibleName(/new/i)
    expect(features[0].id).toBe('0001')
  })

  it('shows no toggle for exactly 8 cards', () => {
    render(<FeatureBoard features={makeMany(8, 'todo', 'todo')} ideationItems={[]} />)
    expect(screen.queryByRole('button', { name: /show/i })).not.toBeInTheDocument()
  })

  it('expands columns independently and keeps the total count badge', () => {
    const features = [...makeMany(9, 'todo', 'todo'), ...makeMany(9, 'done', 'done')]
    render(<FeatureBoard features={features} ideationItems={[]} />)
    expect(screen.getAllByText('9')).toHaveLength(2)
    const buttons = screen.getAllByRole('button', { name: 'Show 1 more' })
    expect(buttons).toHaveLength(2)
    fireEvent.click(buttons[0])
    expect(screen.getAllByLabelText(/feature: todo 00/i)).toHaveLength(9)
    expect(screen.getAllByLabelText(/feature: done 00/i)).toHaveLength(8)
  })
})

// ---------------------------------------------------------------------------
// MemoryPanel
// ---------------------------------------------------------------------------

describe('MemoryPanel', () => {
  it('renders the markdown immediately, with no toggle', () => {
    render(<MemoryPanel content="# Memory content" />)
    expect(screen.getByTestId('markdown')).toHaveTextContent('# Memory content')
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
  })

  it('does NOT render raw HTML (XSS test)', () => {
    render(<MemoryPanel content={'<script>alert(1)</script>\n<img onerror="alert(2)" src="x">'} />)
    // The mock just renders content as text — no script or img elements created
    expect(screen.queryByRole('img')).not.toBeInTheDocument()
  })
})

// ---------------------------------------------------------------------------
// ReadmePanel
// ---------------------------------------------------------------------------

describe('ReadmePanel', () => {
  it('renders the markdown immediately, with no toggle', () => {
    render(<ReadmePanel content="# Readme content" />)
    expect(screen.getByTestId('markdown')).toHaveTextContent('# Readme content')
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
  })

  it('does NOT render raw HTML (XSS test)', () => {
    render(<ReadmePanel content={'<script>alert(1)</script>\n<img onerror="alert(2)" src="x">'} />)
    expect(screen.queryByRole('img')).not.toBeInTheDocument()
  })
})

// ---------------------------------------------------------------------------
// WorkspaceTabs
// ---------------------------------------------------------------------------

describe('WorkspaceTabs', () => {
  function renderTabs(memory: string | null = 'Memory text', readme: string | null = 'Readme text') {
    return render(<WorkspaceTabs board={<div>board body</div>} memory={memory} readme={readme} />)
  }

  it('selects Board by default and hides the other panels', () => {
    renderTabs()
    expect(screen.getByRole('tab', { name: 'Board' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('tab', { name: 'Memory' })).toHaveAttribute('aria-selected', 'false')
    expect(screen.getByText('board body')).toBeVisible()
    expect(screen.getByText('Memory text')).not.toBeVisible()
    expect(screen.getByText('Readme text')).not.toBeVisible()
  })

  it('switches panels on click', () => {
    renderTabs()
    fireEvent.click(screen.getByRole('tab', { name: 'Memory' }))
    expect(screen.getByText('Memory text')).toBeVisible()
    expect(screen.getByText('board body')).not.toBeVisible()
    fireEvent.click(screen.getByRole('tab', { name: 'README' }))
    expect(screen.getByText('Readme text')).toBeVisible()
  })

  it('keeps exactly one tab in the tab order', () => {
    renderTabs()
    const tabs = screen.getAllByRole('tab')
    expect(tabs.filter((t) => t.tabIndex === 0)).toHaveLength(1)
    fireEvent.click(screen.getByRole('tab', { name: 'README' }))
    expect(screen.getByRole('tab', { name: 'README' }).tabIndex).toBe(0)
    expect(tabs.filter((t) => t.tabIndex === 0)).toHaveLength(1)
  })

  it('pairs each tab with its panel through aria-controls and aria-labelledby', () => {
    renderTabs()
    for (const tab of screen.getAllByRole('tab')) {
      const panel = document.getElementById(tab.getAttribute('aria-controls') ?? '')
      expect(panel).not.toBeNull()
      expect(panel).toHaveAttribute('role', 'tabpanel')
      expect(panel).toHaveAttribute('aria-labelledby', tab.id)
    }
  })

  it('moves selection and focus with the arrow keys, wrapping at both ends', () => {
    renderTabs()
    const board = screen.getByRole('tab', { name: 'Board' })
    fireEvent.keyDown(board, { key: 'ArrowLeft' })
    expect(screen.getByRole('tab', { name: 'README' })).toHaveAttribute('aria-selected', 'true')
    expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'README' }))
    fireEvent.keyDown(screen.getByRole('tab', { name: 'README' }), { key: 'ArrowRight' })
    expect(screen.getByRole('tab', { name: 'Board' })).toHaveAttribute('aria-selected', 'true')
    expect(document.activeElement).toBe(board)
    fireEvent.keyDown(board, { key: 'ArrowRight' })
    expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'Memory' }))
  })

  it('jumps to the ends with Home and End', () => {
    renderTabs()
    fireEvent.keyDown(screen.getByRole('tab', { name: 'Board' }), { key: 'End' })
    expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'README' }))
    expect(screen.getByRole('tab', { name: 'README' })).toHaveAttribute('aria-selected', 'true')
    fireEvent.keyDown(screen.getByRole('tab', { name: 'README' }), { key: 'Home' })
    expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'Board' }))
    expect(screen.getByRole('tab', { name: 'Board' })).toHaveAttribute('aria-selected', 'true')
  })

  it('ignores other keys', () => {
    renderTabs()
    fireEvent.keyDown(screen.getByRole('tab', { name: 'Board' }), { key: 'a' })
    expect(screen.getByRole('tab', { name: 'Board' })).toHaveAttribute('aria-selected', 'true')
  })

  it('shows empty-state copy when memory and README are missing', () => {
    renderTabs(null, null)
    expect(screen.getByText('No project memory yet.')).toBeInTheDocument()
    expect(screen.getByText('No README found.')).toBeInTheDocument()
    expect(screen.queryByTestId('markdown')).not.toBeInTheDocument()
  })
})

// ---------------------------------------------------------------------------
// HistoryTimeline
// ---------------------------------------------------------------------------

describe('HistoryTimeline', () => {
  it('shows empty state when no features', () => {
    render(<HistoryTimeline features={[]} />)
    expect(screen.getByText('No features shipped yet.')).toBeInTheDocument()
  })

  it('renders shipped feature rows', () => {
    render(<HistoryTimeline features={[makeShippedFeature({ name: 'Auth System' })]} />)
    expect(screen.getByText('Auth System')).toBeInTheDocument()
  })

  it('expands feature details on click', () => {
    render(<HistoryTimeline features={[makeShippedFeature({ name: 'Auth System' })]} />)
    fireEvent.click(screen.getByRole('button', { name: /Auth System/i }))
    expect(screen.getByText('3/3 passed')).toBeInTheDocument()
  })

  it('shows gates passed in expanded view', () => {
    render(<HistoryTimeline features={[makeShippedFeature({ gatesPassed: '3/3 passed' })]} />)
    fireEvent.click(screen.getByRole('button', { name: /Shipped Feature/i }))
    expect(screen.getByText('3/3 passed')).toBeInTheDocument()
  })

  it('shows files changed in expanded view', () => {
    render(<HistoryTimeline features={[makeShippedFeature({ filesChanged: '8 files' })]} />)
    fireEvent.click(screen.getByRole('button', { name: /Shipped Feature/i }))
    expect(screen.getByText('8 files')).toBeInTheDocument()
  })
})

// ---------------------------------------------------------------------------
// WorkspaceDetail page
// ---------------------------------------------------------------------------

describe('WorkspaceDetail', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockWorkspaceStore.workspaces = []
  })

  it('shows loading state initially', () => {
    // No workspace in store and store is loading
    mockWorkspaceStore.loading = true
    mockWorkspaceStore.workspaces = []
    const { container } = render(<WorkspaceDetail />)
    expect(container.querySelector('.animate-spin')).toBeInTheDocument()
    mockWorkspaceStore.loading = false
  })

  it('renders workspace from store cache', () => {
    mockWorkspaceStore.workspaces = [makeWorkspace()]
    render(<WorkspaceDetail />)
    expect(screen.getByText('Test Workspace')).toBeInTheDocument()
  })

  it('shows no team level', () => {
    mockWorkspaceStore.workspaces = [makeWorkspace()]
    render(<WorkspaceDetail />)
    expect(screen.getByText('Test Workspace')).toBeInTheDocument()
    expect(screen.queryByText(/^Lv \d/)).toBeNull()
    expect(screen.queryByLabelText(/Team level/)).toBeNull()
  })

  it('shows workspace path', () => {
    mockWorkspaceStore.workspaces = [makeWorkspace()]
    render(<WorkspaceDetail />)
    expect(screen.getByText('/home/user/test-ws')).toBeInTheDocument()
  })

  it('shows active pipeline when present', () => {
    mockWorkspaceStore.workspaces = [
      makeWorkspace({ activePipelines: [makePipeline({ featureName: 'Active Feature' })] }),
    ]
    render(<WorkspaceDetail />)
    expect(screen.getByText('Active Feature')).toBeInTheDocument()
  })

  it('shows empty state when no pipeline and no history', () => {
    mockWorkspaceStore.workspaces = [makeWorkspace({ activePipelines: [], shippedFeatures: [] })]
    render(<WorkspaceDetail />)
    expect(screen.getByText('No features shipped yet.')).toBeInTheDocument()
  })

  it('calls fetchOne on mount to refresh workspace data', async () => {
    mockWorkspaceStore.workspaces = [makeWorkspace()]

    await act(async () => {
      render(<WorkspaceDetail />)
    })

    expect(mockWorkspaceStore.fetchOne).toHaveBeenCalledWith('test-ws')
  })

  it('shows error state when fetchOne fails', async () => {
    mockWorkspaceStore.fetchOne.mockRejectedValueOnce(new Error('Network error'))
    mockWorkspaceStore.workspaces = []

    await act(async () => {
      render(<WorkspaceDetail />)
    })

    expect(screen.getByText('Network error')).toBeInTheDocument()
  })

  it('shows "Workspace not found." when no workspace and no error', async () => {
    const mockGetDetail = window.cornerOffice.workspace.getDetail as ReturnType<typeof vi.fn>
    mockGetDetail.mockResolvedValue({ ok: true, data: null })
    mockWorkspaceStore.workspaces = []

    await act(async () => {
      render(<WorkspaceDetail />)
    })

    expect(screen.getByText('Workspace not found.')).toBeInTheDocument()
  })

  it('shows parked pipelines when present', () => {
    mockWorkspaceStore.workspaces = [
      makeWorkspace({ parkedPipelines: [makePipeline({ featureName: 'Parked Feature', parkedAt: '2024-01-01' })] }),
    ]
    render(<WorkspaceDetail />)
    expect(screen.getByText('Parked Feature')).toBeInTheDocument()
  })

  it('shows shipped features history section', () => {
    // ResizeObserver not available in jsdom — provide a minimal stub
    globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver
    mockWorkspaceStore.workspaces = [
      makeWorkspace({ shippedFeatures: [makeShippedFeature({ name: 'Shipped Feature' })] }),
    ]
    render(<WorkspaceDetail />)
    expect(screen.getByText(/Shipped Features/)).toBeInTheDocument()
  })

  it('shows projectContext in empty state', () => {
    mockWorkspaceStore.workspaces = [
      makeWorkspace({ activePipelines: [], shippedFeatures: [], projectContext: 'My project context' }),
    ]
    render(<WorkspaceDetail />)
    // Shown in the empty state and again in the (hidden) Memory tab panel.
    expect(screen.getAllByText('My project context')).toHaveLength(2)
  })

  it('renders the Memory tab when projectContext present', () => {
    mockWorkspaceStore.workspaces = [
      makeWorkspace({ activePipelines: [makePipeline()], projectContext: 'Project summary' }),
    ]
    render(<WorkspaceDetail />)
    expect(screen.getByRole('tab', { name: 'Memory' })).toBeInTheDocument()
  })

  it('puts the Browse Docs and Browse Code buttons in the header', () => {
    mockWorkspaceStore.workspaces = [makeWorkspace()]
    render(<WorkspaceDetail />)
    const header = screen.getByRole('banner')
    expect(within(header).getByRole('button', { name: /browse docs/i })).toBeInTheDocument()
    expect(within(header).getByRole('button', { name: /browse code/i })).toBeInTheDocument()
  })

  it('resets to the Board tab when the slug changes', () => {
    mockWorkspaceStore.workspaces = [makeWorkspace(), makeWorkspace({ slug: 'other-ws', displayName: 'Other' })]
    const { rerender } = render(<WorkspaceDetail />)
    fireEvent.click(screen.getByRole('tab', { name: 'README' }))
    expect(screen.getByRole('tab', { name: 'README' })).toHaveAttribute('aria-selected', 'true')

    vi.mocked(useParams).mockReturnValue({ slug: 'other-ws' })
    try {
      rerender(<WorkspaceDetail />)
      expect(screen.getByRole('tab', { name: 'Board' })).toHaveAttribute('aria-selected', 'true')
    } finally {
      vi.mocked(useParams).mockReturnValue({ slug: 'test-ws' })
    }
  })

  describe('terminal overlay mounting', () => {
    function showOverlay(state: { sessions: 'none' | 'running'; exitBanner: string | null }): void {
      useTerminalStore.setState({
        sessions: { 'test-ws': state.sessions },
        overlayVisible: { 'test-ws': true },
        exitBanner: { 'test-ws': state.exitBanner },
      })
    }

    afterEach(() => {
      useTerminalStore.setState({ sessions: {}, overlayVisible: {}, exitBanner: {} })
    })

    it('mounts for a running session', () => {
      mockWorkspaceStore.workspaces = [makeWorkspace()]
      showOverlay({ sessions: 'running', exitBanner: null })
      render(<WorkspaceDetail />)
      expect(screen.getByTestId('terminal-overlay')).toBeInTheDocument()
    })

    it('mounts after the session ended when an exit banner is set, so the banner can be shown', () => {
      mockWorkspaceStore.workspaces = [makeWorkspace()]
      showOverlay({ sessions: 'none', exitBanner: 'codex command not found.' })
      render(<WorkspaceDetail />)
      expect(screen.getByTestId('terminal-overlay')).toBeInTheDocument()
    })

    it('stays unmounted for an ended session without a banner', () => {
      mockWorkspaceStore.workspaces = [makeWorkspace()]
      showOverlay({ sessions: 'none', exitBanner: null })
      render(<WorkspaceDetail />)
      expect(screen.queryByTestId('terminal-overlay')).toBeNull()
    })
  })

  describe('chat column by session agent (C6)', () => {
    const CODEX_REASON = "Chat isn't available for Codex sessions yet."

    function runSession(agent: 'claude' | 'codex' | null): void {
      useTerminalStore.setState({
        sessions: { 'test-ws': agent ? 'running' : 'none' },
        sessionAgent: agent ? { 'test-ws': agent } : {},
      })
    }

    beforeEach(() => {
      ;(window.cornerOffice as unknown as { plugin: unknown }).plugin = {
        getStatus: vi.fn().mockResolvedValue({ data: { claude: { installed: true }, codex: { installed: false } }, error: null }),
      }
    })

    afterEach(() => {
      useTerminalStore.setState({ sessions: {}, sessionAgent: {} })
    })

    it('swaps in the chat-unavailable state with the reason for a Codex session, with an empty session list and no dead button', async () => {
      mockWorkspaceStore.workspaces = [makeWorkspace()]
      runSession('codex')
      render(<WorkspaceDetail />)

      const unavailable = await screen.findByTestId('chat-unavailable')
      expect(within(unavailable).queryByRole('button', { name: 'Chat' })).toBeNull()
      // The reason is the session list's empty state.
      expect(within(unavailable).getByRole('option', { name: CODEX_REASON })).toBeDisabled()
      expect(await screen.findByText(/Codex running · activity tracking off/)).toBeInTheDocument()
    })

    it('leaves a Claude session exactly as before: no swapped entry, no activity-tracking note', async () => {
      mockWorkspaceStore.workspaces = [makeWorkspace()]
      runSession('claude')
      render(<WorkspaceDetail />)

      await act(async () => {})
      expect(screen.queryByTestId('chat-unavailable')).toBeNull()
      expect(screen.queryByTestId('activity-tracking-off')).toBeNull()
      expect(window.cornerOffice.plugin.getStatus).not.toHaveBeenCalled()
    })

    it('shows no chat column without a live session', async () => {
      mockWorkspaceStore.workspaces = [makeWorkspace()]
      runSession(null)
      render(<WorkspaceDetail />)

      await act(async () => {})
      expect(screen.queryByTestId('chat-unavailable')).toBeNull()
    })
  })

  it('renders Browse Docs button', () => {
    mockWorkspaceStore.workspaces = [makeWorkspace()]
    render(<WorkspaceDetail />)
    expect(screen.getByRole('button', { name: /browse docs/i })).toBeInTheDocument()
  })

  it('calls openFolder with docsRoot and slug when Browse Docs clicked', () => {
    mockDocViewerStore.openFolder.mockClear()
    mockWorkspaceStore.workspaces = [makeWorkspace()]
    render(<WorkspaceDetail />)
    fireEvent.click(screen.getByRole('button', { name: /browse docs/i }))
    expect(mockDocViewerStore.openFolder).toHaveBeenCalledWith('/home/user/test-ws/docs', 'test-ws')
  })

  it('Browse Docs button is disabled when docsRootExists is false', () => {
    mockWorkspaceStore.workspaces = [makeWorkspace({ docsRootExists: false })]
    render(<WorkspaceDetail />)
    const btn = screen.getByRole('button', { name: /browse docs/i })
    expect(btn).toHaveAttribute('aria-disabled', 'true')
    expect(btn).toHaveAccessibleDescription('No docs folder')
    mockDocViewerStore.openFolder.mockClear()
    fireEvent.click(btn)
    expect(mockDocViewerStore.openFolder).not.toHaveBeenCalled()
  })

  it('Browse Docs and Browse Code say the folder is unavailable when the workspace is not ok', () => {
    mockWorkspaceStore.workspaces = [makeWorkspace({ availability: 'missing', docsRootExists: true })]
    render(<WorkspaceDetail />)
    expect(screen.getByRole('button', { name: /browse docs/i })).toHaveAccessibleDescription("This folder isn't available right now")
    expect(screen.getByRole('button', { name: /browse code/i })).toHaveAccessibleDescription("This folder isn't available right now")
  })

  it('Browse Docs gives the docs-refused reason, not "No docs folder", when the docs root was refused', () => {
    mockWorkspaceStore.workspaces = [makeWorkspace({ docsRootExists: false, docsRootRefused: true })]
    render(<WorkspaceDetail />)
    const btn = screen.getByRole('button', { name: /browse docs/i })
    expect(btn).toHaveAccessibleDescription("Docs are off: the chosen docs folder is one of the app's own folders. Pick another docs folder.")
    expect(btn).not.toHaveAccessibleDescription('No docs folder')
  })

  describe('registry states (#0039 4.5)', () => {
    afterEach(() => {
      mockWorkspaceStore.createWarnings = new Map()
    })

    it('shows the availability banner for a folder that is not usable, and not for one that is', () => {
      mockWorkspaceStore.workspaces = [makeWorkspace({ availability: 'missing' })]
      const { unmount } = render(<WorkspaceDetail />)
      expect(screen.getByText(/Folder not found: ~?\/?.*test-ws\. It may be on an unmounted drive\./)).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Check again' })).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Remove' })).toBeInTheDocument()
      unmount()

      mockWorkspaceStore.workspaces = [makeWorkspace()]
      render(<WorkspaceDetail />)
      expect(screen.queryByRole('button', { name: 'Check again' })).toBeNull()
    })

    it('Start Session is aria-disabled with the reason while the folder is not usable', () => {
      mockWorkspaceStore.workspaces = [makeWorkspace({ availability: 'unreachable' })]
      render(<WorkspaceDetail />)
      const start = screen.getByRole('button', { name: 'Start Session' })
      expect(start).toHaveAttribute('aria-disabled', 'true')
      expect(start).toHaveAccessibleDescription("This folder isn't available right now. Check it again, or remove it.")
    })

    it('does not show the not-Rix copy or an empty-features line for an unavailable folder', () => {
      mockWorkspaceStore.workspaces = [makeWorkspace({ availability: 'missing', hasRix: false })]
      render(<WorkspaceDetail />)
      expect(screen.queryByText(/Not a Rix workspace yet/)).toBeNull()
      expect(screen.queryByText('No features shipped yet.')).toBeNull()
    })

    it('a workspace without .rix says so on the page and on the Board', () => {
      mockWorkspaceStore.workspaces = [makeWorkspace({ hasRix: false, projectContext: '' })]
      render(<WorkspaceDetail />)
      expect(screen.getAllByText('Not a Rix workspace yet. Rix creates `.rix/` the first time it runs here.')).toHaveLength(2)
      expect(screen.queryByText('No features shipped yet.')).toBeNull()
    })

    it('shows the create warning in the header until it is dismissed', () => {
      mockWorkspaceStore.createWarnings = new Map([['test-ws', ['git-unavailable']]])
      mockWorkspaceStore.workspaces = [makeWorkspace()]
      render(<WorkspaceDetail />)
      const header = screen.getByRole('banner')
      expect(within(header).getByText("Created. Git wasn't found, so the folder isn't a git repository yet.")).toBeInTheDocument()
      fireEvent.click(within(header).getByRole('button', { name: 'Dismiss the notice about test-ws' }))
      expect(mockWorkspaceStore.dismissWarning).toHaveBeenCalledWith('test-ws')
    })

    it('leaves for / when the workspace it was showing is removed', () => {
      mockWorkspaceStore.workspaces = [makeWorkspace()]
      const { rerender } = render(<WorkspaceDetail />)
      expect(mockNavigate).not.toHaveBeenCalled()
      mockWorkspaceStore.workspaces = []
      rerender(<WorkspaceDetail />)
      expect(mockNavigate).toHaveBeenCalledWith('/', { replace: true })
    })

    it('does not navigate away for a slug that was never there', () => {
      mockWorkspaceStore.workspaces = []
      render(<WorkspaceDetail />)
      expect(mockNavigate).not.toHaveBeenCalled()
      expect(screen.getByText('Workspace not found.')).toBeInTheDocument()
    })

    it('Remove in the banner opens the confirmation, and confirming removes and goes to /', async () => {
      mockWorkspaceStore.workspaces = [makeWorkspace({ availability: 'missing' })]
      render(<WorkspaceDetail />)
      fireEvent.click(screen.getByRole('button', { name: 'Remove' }))
      expect(await screen.findByText('Remove Test Workspace?')).toBeInTheDocument()
      const dialog = screen.getByRole('alertdialog')
      await act(async () => {
        fireEvent.click(within(dialog).getByRole('button', { name: 'Remove' }))
      })
      expect(mockWorkspaceStore.remove).toHaveBeenCalledWith('test-ws')
      expect(mockNavigate).toHaveBeenCalledWith('/')
    })
  })

  it('Browse Docs button is enabled when docsRootExists is true', () => {
    mockWorkspaceStore.workspaces = [makeWorkspace({ docsRootExists: true })]
    render(<WorkspaceDetail />)
    const btn = screen.getByRole('button', { name: /browse docs/i })
    expect(btn).not.toBeDisabled()
    expect(btn).not.toHaveAttribute('title')
  })

  // --- Browse Code (TRD §3.8.3 FR-1, §3.3.1, step 2.21) ---------------------

  it('renders a Browse Code button with a workspace-scoped data-return-focus id (Fix #130)', () => {
    mockWorkspaceStore.workspaces = [makeWorkspace()]
    render(<WorkspaceDetail />)
    const btn = screen.getByRole('button', { name: /browse code/i })
    expect(btn).toHaveAttribute('data-return-focus', 'browse-code:test-ws')
  })

  it('is enabled with a shortcut tooltip when repoRootStatus is ok', () => {
    mockWorkspaceStore.workspaces = [makeWorkspace({ repoRootStatus: 'ok' })]
    render(<WorkspaceDetail />)
    const btn = screen.getByRole('button', { name: /browse code/i })
    expect(btn).not.toBeDisabled()
    expect(btn.getAttribute('title')).toMatch(/Shift\+E/)
  })

  it('is disabled with the missing-folder tooltip when repoRootStatus is missing', () => {
    mockWorkspaceStore.workspaces = [makeWorkspace({ repoRootStatus: 'missing' })]
    render(<WorkspaceDetail />)
    const btn = screen.getByRole('button', { name: /browse code/i })
    expect(btn).toHaveAttribute('aria-disabled', 'true')
    expect(btn).toHaveAccessibleDescription('Workspace folder not found — try refreshing')
  })

  it('is disabled with the unsafe-root tooltip when repoRootStatus is unsafe', () => {
    mockWorkspaceStore.workspaces = [makeWorkspace({ repoRootStatus: 'unsafe' })]
    render(<WorkspaceDetail />)
    const btn = screen.getByRole('button', { name: /browse code/i })
    expect(btn).toHaveAttribute('aria-disabled', 'true')
    expect(btn).toHaveAccessibleDescription('Code explorer is disabled for your home folder or a drive root')
  })

  it('navigates to the code explorer route when clicked', () => {
    mockWorkspaceStore.workspaces = [makeWorkspace()]
    render(<WorkspaceDetail />)
    fireEvent.click(screen.getByRole('button', { name: /browse code/i }))
    expect(mockNavigate).toHaveBeenCalledWith('/workspace/test-ws/code?entry=browse')
  })

  it('restores focus to the Browse Code button on mount when a return-focus id is pending (TRD §3.8.1)', () => {
    setPendingReturnFocus('browse-code:test-ws')
    mockWorkspaceStore.workspaces = [makeWorkspace()]
    render(<WorkspaceDetail />)
    expect(screen.getByRole('button', { name: /browse code/i })).toHaveFocus()
  })

  // Fix #130 (HIGH, review-2.21.md): the id must be workspace-scoped, or
  // navigating from workspace A's explorer to workspace B's detail page (not
  // "Back") steals focus onto B's Browse Code button, which nobody clicked.
  // Reproduces the exact bug: before the fix, EVERY workspace's button used
  // the same flat 'browse-code' id, so a pending id captured from workspace
  // A's own trigger (also 'browse-code', pre-fix) would incorrectly match
  // workspace B's button too. This workspace's own scoped id is
  // 'browse-code:test-ws' (see useParams mock above), which the flat legacy
  // string must NOT match.
  it('does NOT steal focus for a pending id captured from a different workspace (pre-fix flat id)', () => {
    setPendingReturnFocus('browse-code')
    mockWorkspaceStore.workspaces = [makeWorkspace()] // slug: 'test-ws'
    render(<WorkspaceDetail />)
    expect(screen.getByRole('button', { name: /browse code/i })).not.toHaveFocus()
  })

  // --- Review entries (TRD §3.8.3 FR-3, §4.2, step 2.22) --------------------

  describe('Review entries', () => {
    it('PipelineTrack Review opens the explorer with changed/branch/review params', () => {
      mockWorkspaceStore.workspaces = [
        makeWorkspace({
          activePipelines: [makePipeline({ slug: '0001-my-feature', branch: 'feat/my-feature' })],
        }),
      ]
      render(<WorkspaceDetail />)
      fireEvent.click(screen.getByRole('button', { name: /review/i }))
      expect(mockNavigate).toHaveBeenCalledWith(
        '/workspace/test-ws/code?changed=1&baseline=branch&branch=feat%2Fmy-feature&entry=review',
      )
    })

    it('PipelineTrack Review carries a workspace-scoped data-return-focus id', () => {
      mockWorkspaceStore.workspaces = [
        makeWorkspace({ activePipelines: [makePipeline({ slug: '0001-my-feature' })] }),
      ]
      render(<WorkspaceDetail />)
      expect(screen.getByRole('button', { name: /review/i })).toHaveAttribute(
        'data-return-focus',
        'review:test-ws:0001-my-feature',
      )
    })

    it('FeatureCard Review (In Progress) opens the explorer with the matching pipeline branch', () => {
      mockWorkspaceStore.workspaces = [
        makeWorkspace({
          features: [makeFeature({ slug: '0002-thing', name: 'Thing', status: 'in_progress' })],
          activePipelines: [makePipeline({ slug: '0002-thing', branch: 'feat/thing' })],
        }),
      ]
      render(<WorkspaceDetail />)
      fireEvent.click(screen.getByRole('button', { name: /review changes: thing/i }))
      expect(mockNavigate).toHaveBeenCalledWith(
        '/workspace/test-ws/code?changed=1&baseline=branch&branch=feat%2Fthing&entry=review',
      )
    })

    it('FeatureCard Review falls back to no expected branch when no active pipeline matches the slug', () => {
      mockWorkspaceStore.workspaces = [
        makeWorkspace({
          features: [makeFeature({ slug: '0003-orphan', name: 'Orphan', status: 'in_progress' })],
          activePipelines: [],
        }),
      ]
      render(<WorkspaceDetail />)
      fireEvent.click(screen.getByRole('button', { name: /review changes: orphan/i }))
      expect(mockNavigate).toHaveBeenCalledWith('/workspace/test-ws/code?changed=1&baseline=branch&entry=review')
    })

    it('does not render a Review button on TODO or Done FeatureCards', () => {
      mockWorkspaceStore.workspaces = [
        makeWorkspace({
          features: [
            makeFeature({ slug: '0004-todo', name: 'Todo Thing', status: 'todo' }),
            makeFeature({ slug: '0005-done', name: 'Done Thing', status: 'done' }),
          ],
        }),
      ]
      render(<WorkspaceDetail />)
      expect(screen.queryByRole('button', { name: /review changes: todo thing/i })).not.toBeInTheDocument()
      expect(screen.queryByRole('button', { name: /review changes: done thing/i })).not.toBeInTheDocument()
    })

    it('has no nested interactive elements anywhere on the page (assertNoNestedInteractive)', () => {
      mockWorkspaceStore.workspaces = [
        makeWorkspace({
          activePipelines: [makePipeline({ slug: '0001-my-feature' })],
          features: [makeFeature({ slug: '0001-my-feature', status: 'in_progress' })],
        }),
      ]
      const { container } = render(<WorkspaceDetail />)
      assertNoNestedInteractive(container)
    })
  })
})

// ---------------------------------------------------------------------------
// WorkspaceDetail — sandbox placement (#0029 step 5.6, TRD §3.15.4)
// ---------------------------------------------------------------------------

describe('WorkspaceDetail — sandbox sessions', () => {
  const sandboxApi = { getStatus: vi.fn(), getEnvironment: vi.fn() }

  function sandboxStatus(o: { state?: 'idle' | 'preparing' | 'running' | 'ending'; worktree?: 'absent' | 'ready'; eligible?: boolean } = {}): SandboxStatus {
    return {
      workspaceSlug: 'test-ws',
      eligibility: o.eligible === false ? { ok: false, reason: 'not-git' } : { ok: true, baseBranch: 'main', warnings: [] },
      exists: (o.worktree ?? 'ready') !== 'absent',
      container: 'stopped',
      worktree: o.worktree ?? 'ready',
      session: { state: o.state ?? 'idle', agentId: null, permissionMode: null, networkMode: null, lastExit: null },
      git: { branch: 'feat/a', headShort: 'abc', ahead: 1, dirtyCount: 0, base: 'main' },
      recreatePending: false,
      recreatePlan: null,
      containers: {},
      agentReadiness: {},
      recreatePlans: [],
      channel: 'none',
    }
  }

  function seedSandbox(s: SandboxStatus | null): void {
    sandboxApi.getStatus.mockResolvedValue({ data: s, error: null })
    useSandboxStore.setState({ status: s ? { 'test-ws': s } : {}, summaries: {}, chooserRequest: null, environment: null })
  }

  beforeEach(() => {
    vi.clearAllMocks()
    ;(window.cornerOffice as unknown as { sandbox: unknown }).sandbox = sandboxApi
    sandboxApi.getEnvironment.mockResolvedValue({ data: null, error: null })
    mockWorkspaceStore.workspaces = [makeWorkspace()]
    useTerminalStore.setState({ sessions: {}, overlayVisible: {}, spawnError: {}, sessionKind: {}, spawnFailure: {}, buildPrompt: {}, recreatePrompt: {} })
    seedSandbox(sandboxStatus({ worktree: 'absent' }))
  })

  it('fetches the sandbox status on mount', async () => {
    await act(async () => {
      render(<WorkspaceDetail />)
    })
    expect(sandboxApi.getStatus).toHaveBeenCalledWith('test-ws')
  })

  it('Start Session opens the chooser instead of spawning, and Host starts the default host session through the store', async () => {
    const spawn = vi.fn().mockResolvedValue(undefined)
    useTerminalStore.setState({ spawn })
    await act(async () => {
      render(<WorkspaceDetail />)
    })

    fireEvent.click(screen.getByRole('button', { name: 'Start Session' }))
    expect(spawn).not.toHaveBeenCalled()
    const chooser = screen.getByRole('dialog', { name: 'Start a session' })
    // The form replaces the skeleton once the open-time fetch settles.
    expect(await within(chooser).findByRole('radio', { name: 'Host' })).toHaveAttribute('aria-checked', 'true')

    fireEvent.click(within(chooser).getByRole('button', { name: 'Start' }))
    expect(spawn).toHaveBeenCalledExactlyOnceWith('test-ws', { kind: 'host', agentId: 'claude', permissionMode: 'default', fallbackFields: [] })
    expect(screen.queryByRole('dialog', { name: 'Start a session' })).toBeNull()
  })

  it('Cancel closes the chooser and returns focus to the Start Session button', async () => {
    await act(async () => {
      render(<WorkspaceDetail />)
    })
    const start = screen.getByRole('button', { name: 'Start Session' })
    fireEvent.click(start)

    fireEvent.click(within(screen.getByRole('dialog', { name: 'Start a session' })).getByRole('button', { name: 'Cancel' }))

    expect(screen.queryByRole('dialog', { name: 'Start a session' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Start Session' })).toHaveFocus()
  })

  it('Start Session is aria-disabled with the reason while the sandbox is still stopping, and the chooser does not open', async () => {
    seedSandbox(sandboxStatus({ state: 'ending' }))
    await act(async () => {
      render(<WorkspaceDetail />)
    })

    const start = screen.getByRole('button', { name: 'Start Session' })
    expect(start).toHaveAttribute('aria-disabled', 'true')
    expect(start).not.toBeDisabled()
    fireEvent.focus(start)
    expect(screen.getByRole('tooltip')).toHaveTextContent('The sandbox is still stopping')
    fireEvent.click(start)
    expect(screen.queryByRole('dialog', { name: 'Start a session' })).toBeNull()
  })

  it('a chooser request from a notification click opens the chooser once, and closing clears it', async () => {
    seedSandbox(sandboxStatus({ worktree: 'absent' }))
    useSandboxStore.setState({ chooserRequest: 'test-ws' })
    await act(async () => {
      render(<WorkspaceDetail />)
    })

    const chooser = screen.getByRole('dialog', { name: 'Start a session' })
    fireEvent.click(within(chooser).getByRole('button', { name: 'Cancel' }))

    expect(screen.queryByRole('dialog', { name: 'Start a session' })).toBeNull()
    expect(useSandboxStore.getState().chooserRequest).toBeNull()
  })

  it('ignores a chooser request meant for another workspace', async () => {
    useSandboxStore.setState({ chooserRequest: 'other-ws' })
    await act(async () => {
      render(<WorkspaceDetail />)
    })
    expect(screen.queryByRole('dialog', { name: 'Start a session' })).toBeNull()
    expect(useSandboxStore.getState().chooserRequest).toBe('other-ws')
  })

  it('shows the sandbox actions for a workspace that has a sandbox, and none for a host-only one', async () => {
    seedSandbox(sandboxStatus({ state: 'idle' }))
    const { unmount } = render(<WorkspaceDetail />)
    await act(async () => {})
    expect(screen.getByRole('group', { name: 'Sandbox actions' })).toBeInTheDocument()
    unmount()

    seedSandbox(sandboxStatus({ worktree: 'absent' }))
    render(<WorkspaceDetail />)
    await act(async () => {})
    expect(screen.queryByRole('group', { name: 'Sandbox actions' })).toBeNull()
    expect(screen.queryByRole('group', { name: 'Sandbox status' })).toBeNull()
  })

  it('shows the sandbox badge while a sandbox session runs, beside the session controls', async () => {
    seedSandbox(sandboxStatus({ state: 'running' }))
    await act(async () => {
      render(<WorkspaceDetail />)
    })
    expect(screen.getByRole('group', { name: 'Sandbox status' })).toHaveTextContent('Sandbox · feat/a · +1')
  })

  it('drops a chooser request it cannot honour (a session already exists), so it never pops open later', async () => {
    useTerminalStore.setState({ sessions: { 'test-ws': 'running' } })
    useSandboxStore.setState({ chooserRequest: 'test-ws' })
    const { unmount } = render(<WorkspaceDetail />)
    await act(async () => {})

    expect(useSandboxStore.getState().chooserRequest).toBeNull()
    expect(screen.queryByRole('dialog', { name: 'Start a session' })).toBeNull()
    unmount()

    // The session ends later: nothing is left over to open the chooser.
    useTerminalStore.setState({ sessions: { 'test-ws': 'none' } })
    render(<WorkspaceDetail />)
    await act(async () => {})
    expect(screen.queryByRole('dialog', { name: 'Start a session' })).toBeNull()
  })

  it('"Show log" in the chooser lands on the Sandbox settings tab for this workspace', async () => {
    useSandboxStore.setState({
      build: { running: true, lines: ['step 1'], phase: 'running', requestedFor: { slug: 'test-ws', permissionMode: 'skip', networkMode: 'allowlist' }, failedPackages: [] },
    })
    await act(async () => {
      render(<WorkspaceDetail />)
    })
    fireEvent.click(screen.getByRole('button', { name: 'Start Session' }))

    fireEvent.click(await screen.findByRole('button', { name: 'Show log' }))

    expect(useSandboxStore.getState().settingsRequest).toBe('test-ws')
    expect(mockNavigate).toHaveBeenCalledWith('/settings')
    useSandboxStore.setState({ build: { running: false, lines: [], phase: 'idle', requestedFor: null, failedPackages: [] }, settingsRequest: null })
  })

  it('keeps the page free of nested interactive elements with the sandbox controls shown', async () => {
    seedSandbox(sandboxStatus({ state: 'running' }))
    let container!: HTMLElement
    await act(async () => {
      container = render(<WorkspaceDetail />).container
    })
    assertNoNestedInteractive(container)
  })
})
