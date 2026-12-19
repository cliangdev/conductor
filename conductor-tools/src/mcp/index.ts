#!/usr/bin/env node
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { ListToolsRequestSchema, CallToolRequestSchema, type CallToolRequest, type ServerRequest, type ServerNotification } from '@modelcontextprotocol/sdk/types.js'
import type { RequestHandlerExtra } from '@modelcontextprotocol/sdk/shared/protocol.js'
import { getConfig, resolveProject } from './config.js'
import { ApiError } from './api.js'
import { replayQueuedMcpCalls } from './queue.js'
import { runQueueUpgrade, scanDifferingDocuments } from '../lib/upgrade-documents.js'
import { refreshInstalledPluginAssets, getPackageVersion } from '../lib/plugin-assets.js'
import { startUpdateNotifier, withUpdateNotice } from '../lib/update-check.js'
import {
  createWorkItem,
  updateWorkItem,
  setWorkItemStatus,
  listWorkItems,
  getWorkItem,
} from './tools/issues.js'
import {
  getWorkItemTree,
  addDependency,
  removeDependency,
  setCriteria,
  markCriterionMet,
  listMilestones,
  setMilestone,
  reportAgentActivity,
  getForecast,
  draftHealthUpdate,
} from './tools/delivery.js'
import { DOCUMENT_TOOLS, findDocumentHandler } from './tools/documents/index.js'
import { PROJECT_DOC_VERSION_TOOLS, findProjectDocVersionHandler } from './tools/project-doc-versions.js'
import { KNOWLEDGE_REVISION_TOOLS, findKnowledgeRevisionHandler } from './tools/knowledge-revisions.js'
import { TASK_TOOLS, findTaskHandler } from './tools/tasks.js'
import { listComments, addComment, respondToComment } from './tools/comments.js'
import {
  listWorkflows,
  getAvailableTransitions,
  transitionWorkItem,
  recordAsset,
  reportStepRun,
  createWorkflow,
  getWorkflow,
  updateWorkflow,
  deleteWorkflow,
  publishWorkflow,
  dispatchWorkflow,
  cancelWorkflowRun,
  getWorkflowRun,
  listWorkflowRuns,
  listWorkflowSecrets,
  getWorkflowStepSchema,
} from './tools/workflows.js'
import { listIntegrationTools, listConnectorCatalog } from './tools/integrations.js'
import { listAgents, createAgent, updateAgent, deleteAgent } from './tools/agents.js'
import { listSkills, registerSkill } from './tools/skills.js'
import {
  submitKnowledgeSource,
  readKnowledgeSources,
  searchKnowledge,
  readKnowledgePages,
  writeKnowledgePages,
  listKnowledgeDomains,
  suggestKnowledgeDomain,
  getKnowledgeStatus,
  type KnowledgePageWrite,
  type KnowledgeSkippedSource,
} from './tools/knowledge.js'
import {
  listPublishTargets,
  setPublishTargets,
  uploadAsset,
  retryFailedPublishTargets,
  type PublishTargetSelection,
  completeManualPublish,
  requestTikTokConsent,
} from './tools/marketing.js'
import {
  createPost,
  getPostStatus,
  submitPost,
  listPosts,
  submitReview,
  listAssets,
  getPostAnalytics,
  listTopPosts,
  type CreatePostParams,
} from './tools/posts.js'
import { getMarketingInsights } from './tools/insights.js'
import { getBudgetPacing, setMarketingBudget, setStopRule, removeStopRule } from './tools/budget.js'
import { getMarketingDefinitions } from './tools/marketing-definitions.js'
import { getMarketingReport, setMarketingBenchmark, deleteMarketingBenchmark } from './tools/marketing-report.js'
import { getVerificationLedger, recordPlatformRead, retractPlatformRead } from './tools/verification.js'
import { proposeMarketingChange, installWeeklyGrowthWorkflow, type ProposalSignal } from './tools/proposals.js'
import {
  getGrowthSignals,
  setMarketingMoment,
  linkMomentChange,
  addCompetitor,
  removeCompetitor,
  setTrackedKeywords,
} from './tools/growth-signals.js'
import { getAiVisibility, setAiQuestions, runAiVisibilityCheck } from './tools/ai-visibility.js'
import { createSwitchbackTest, startSwitchbackTest, getSwitchbackTest, listSwitchbackTests } from './tools/switchback.js'
import { importMarketingChanges } from './tools/marketing-changes.js'
import { getCreatorResults } from './tools/creators.js'
import { createTrackedLink, listTrackedLinks } from './tools/links.js'
import { tagMessage, untagMessage, listPromises } from './tools/promises.js'
import {
  getBrandKit,
  updateBrandKit,
  createBrandKit,
  uploadBrandImage,
  listCreatives,
  listCreativeMedia,
  getCreative,
  createCreative,
  updateCreative,
  uploadCreativeMediaAny,
  type BatchFileSpec,
  uploadCreativePhoto,
  renderCreativeTool,
  previewCreative,
  attachCreativeToPost,
  createExperiment,
  type CreateCreativeParams,
  type UpdateCreativeParams,
  type UpdateBrandKitParams,
  type CreateBrandKitParams,
  type UploadBrandImageParams,
  type ListCreativeMediaParams,
} from './tools/creatives.js'
import {
  previewCreativeDraft,
  commitCreativeDraft,
  type PreviewCreativeDraftParams,
} from './tools/creative-drafts.js'
import type { UiOverlay } from './tools/safe-zone-pixels.js'
import { closeOcr } from '../lib/safe-zone/ocr.js'
import { resolveCreativeId } from '../lib/creative-id.js'
import { deleteMedia, deleteCreative } from './tools/creative-delete.js'

const CREATIVE_TOOLS = [
  'get_creative',
  'create_creative',
  'update_creative',
  'render_creative',
  'preview_creative',
  'preview_creative_draft',
  'attach_slideshow_spec',
  'update_creative_slide_text',
  'attach_creative_to_post',
  'create_experiment',
  'delete_creative',
] as const
import { CodexConfirmationRequired } from '../lib/image-generation.js'
import { generateCreativeImage, type GenerateCreativeImageParams } from './tools/creative-images.js'
import { generateCreativeVideo } from './tools/creative-videos.js'
import { VideoError, type VideoParams } from '../lib/video-common.js'
import { generateVoiceLine } from './tools/creative-voice.js'
import { VoiceError, type VoiceParams } from '../lib/voice-common.js'
import { composeSlideshowTool, type ComposeSlideshowParams } from './tools/slideshow.js'
import { composeVideoTool, type ComposeVideoParams } from './tools/video-compose.js'
import { attachSlideshowSpec, type AttachSlideshowSpecParams } from './tools/slideshow-spec.js'
import { updateCreativeSlideText, type UpdateCreativeSlideTextParams } from './tools/slideshow-text.js'
import {
  listProjectDocs,
  readProjectDoc,
  writeProjectDoc,
  moveProjectDoc,
  deleteProjectDoc,
  setProjectDocTask,
  listProjectDocVersions,
  restoreProjectDocVersion,
  uploadProjectDocImage,
  moveProjectFolder,
  deleteProjectFolder,
} from './tools/project-docs.js'

/** SlideshowStyle: the look of composed slideshows (native TikTok Sans/black-and-white by default). */
const SLIDESHOW_STYLE_SCHEMA = {
  type: 'object',
  description:
    'Slideshow look, all fields optional: fontFamily (a name or comma list like "Inter, sans-serif"; null = TikTok Sans), fontUrl (https CSS stylesheet such as a Google Fonts link), boxBg, boxInk, darkBg, darkInk, strokeInk (the colour of outlined text and sub text; white when absent), outline, accent (#RRGGBB), defaultText (box|dark|stroke, for text with no style), textSize (24-120 px), subSize (16-96 px).',
  properties: {
    fontFamily: { type: ['string', 'null'] },
    fontUrl: { type: ['string', 'null'] },
    boxBg: { type: ['string', 'null'] },
    boxInk: { type: ['string', 'null'] },
    darkBg: { type: ['string', 'null'] },
    darkInk: { type: ['string', 'null'] },
    strokeInk: { type: ['string', 'null'] },
    outline: { type: ['string', 'null'] },
    accent: { type: ['string', 'null'] },
    defaultText: { type: ['string', 'null'], enum: ['box', 'dark', 'stroke', null] },
    textSize: { type: ['integer', 'null'] },
    subSize: { type: ['integer', 'null'] },
  },
} as const

/** The Creative fields shared by create_creative and preview_creative_draft (everything but variantOf). */
const CREATIVE_FIELD_PROPERTIES = {
  brandKitId: { type: 'string', description: "Brand Kit this Creative renders with (optional — defaults to the project's default kit)" },
  name: { type: 'string', description: 'Internal name, not shown on the artwork (optional)' },
  state: { type: 'string', enum: ['DRAFT', 'READY', 'ARCHIVED'], description: 'Defaults to DRAFT (optional)' },
  kind: {
    type: 'string',
    enum: ['STILL', 'MOTION', 'CLIP', 'CAROUSEL'],
    description: 'Defaults to STILL (a brand-rendered photo/headline). CLIP is a finished video used as-is via clipMedia. CAROUSEL is finished images used as-is via slides (one slide is a finished still). MOTION is the same brand layout animated into a short video — set motion (and optionally audio) too. audio adds a library track to MOTION, CAROUSEL (as a slideshow video) or CLIP (replace, mix or mute its sound).',
  },
  clipMedia: {
    type: 'object',
    additionalProperties: { type: 'string' },
    description: 'CLIP only: media ids per placement from upload_creative_media, e.g. {"default": mediaId, "9x16": mediaId}. "default" covers any placement without its own entry.',
  },
  slides: {
    type: 'object',
    additionalProperties: { type: 'array', items: { type: 'string' } },
    description: 'CAROUSEL only: media ids in slide order per placement (keys default, 4x5, 9x16, 1x1). A placement without its own list uses "default". Max 10 slides for 4x5/1x1, 35 for 9x16; each image must match its placement aspect.',
  },
  slideAltText: {
    type: 'array',
    items: { type: 'string' },
    description: 'CAROUSEL only: alt text per slide, index-aligned (entry N describes slide N in every placement). Convention: describe the picture, then `Text: "line one" / "line two"` for the words printed on the slide (or `Text: none`). That Text part times the slides of a slideshow video.',
  },
  motion: {
    type: 'object',
    description: 'MOTION only: the animation timeline. preset: fade-up (default) | word-by-word | accent-pop | none. durationSec: 3-60, default 8. background.source: photo (default, animated by background.motion: zoom-in default | zoom-out | pan-left | pan-right | none) or clip (background.clipMediaId, a VIDEO media id, plus background.clipStartSec). endCard: default true — the last 2s hold the finished composition with the CTA.',
    properties: {
      preset: { type: 'string', enum: ['fade-up', 'word-by-word', 'accent-pop', 'none'] },
      durationSec: { type: 'number' },
      background: {
        type: 'object',
        properties: {
          source: { type: 'string', enum: ['photo', 'clip'] },
          motion: { type: 'string', enum: ['zoom-in', 'zoom-out', 'pan-left', 'pan-right', 'none'] },
          clipMediaId: { type: 'string' },
          clipStartSec: { type: 'number' },
        },
      },
      endCard: { type: 'boolean' },
    },
  },
  audio: {
    type: 'object',
    description: 'Music/sound for MOTION, CAROUSEL and CLIP. source — MOTION: clip (the background clip\'s own sound, default when it has one) | track | none. CAROUSEL: track | none (a track makes a slideshow video alongside the photos). CLIP: clip (its own sound, default) | track (replace it) | mix (track under the clip\'s sound; the clip must have sound) | none (mute). trackId: an AUDIO media id from list_creative_media / upload_creative_media, required for track and mix; it needs source and licence recorded before review. volume: 0-1 — default 0.8 (MOTION), 1 (CAROUSEL/CLIP track), 0.3 (mix). fadeOutSec: 0-5, default 1. Renders locally, so the tool needs the local render stack.',
    properties: {
      source: { type: 'string', enum: ['clip', 'track', 'mix', 'none'] },
      trackId: { type: 'string' },
      volume: { type: 'number' },
      fadeOutSec: { type: 'number' },
    },
  },
  slideStyle: {
    type: ['object', 'null'],
    description:
      "CAROUSEL only: compose_slideshow's returned style. On a saved Creative (update_creative) or a draft over baseCreativeId (preview_creative_draft) the recorded style is kept unless the slides change; changing the slides without a slideStyle clears it; an explicit null (or {}) clears it.",
  },
  tags: {
    type: 'object',
    description: "Optional {hookType, visualHook, soundHook, angle, format, archetype, hypothesis, lessons, previewRounds}; used by the marketing skill's learning loop. visualHook is what the first frame shows, soundHook what the first second sounds like.",
    properties: {
      hookType: { type: 'string' },
      visualHook: { type: 'string', description: 'First frame, e.g. result-first, motion, odd-object, before-after, screen, face, text-only' },
      soundHook: { type: 'string', description: 'First second, e.g. spoken-line, action-sound, music-only, none' },
      angle: { type: 'string' },
      format: { type: 'string' },
      archetype: { type: 'string' },
      hypothesis: { type: 'string' },
      lessons: { type: 'string', description: 'Playbook lesson ids, comma-separated, e.g. "#3,#12"' },
      previewRounds: { type: 'string', description: 'Whole number 0-50 as a string' },
    },
    additionalProperties: false,
  },
  slideshow: {
    type: 'object',
    description: 'CAROUSEL only: how the 9x16 slides become a video when audio.source is track. slideDurations: seconds per 9x16 slide, one entry per slide, each 1-10. Omitted: the tool times each slide from its text (clamp(2.4 + 0.14 x words, 3.0, 4.8) s, +0.5 s on the first slide, +0.5 s on an app screen or chart), and 3.5 s first / 3.0 s rest when there is no text. zoom: slow push-in on each slide, default true. Slides cross-fade for 0.5 s, out of each slide\'s time.',
    properties: {
      slideDurations: { type: 'array', items: { type: 'number' } },
      zoom: { type: 'boolean' },
    },
  },
  layout: { type: 'string', description: "Layout key from the creative registry, e.g. stacked/bleed/card/split (optional — defaults to the registry's first layout)" },
  theme: { type: 'string', enum: ['dark', 'light'], description: 'Optional — defaults to dark' },
  photoId: { type: 'string', description: 'A photo from upload_creative_photo (optional)' },
  focalOverride: { type: 'object', additionalProperties: { type: 'string' }, description: 'Per-placement focal point override, e.g. {"9x16":"50% 30%"} (optional)' },
  headline: { type: 'string', description: 'Exactly one *accent phrase* marked with asterisks, when the Brand Kit requires one (optional)' },
  body: { type: 'string', description: 'Body copy (optional)' },
  caption: { type: 'string', description: "The post caption this Creative is meant for, carried through but never rendered onto the artwork (optional)" },
  altText: { type: 'string', description: 'Accessibility description of the photo, not the copy (optional)' },
  placements: { type: 'array', items: { type: 'string' }, description: "Extra placement keys this Creative opts into beyond the Brand Kit's enabled set (optional)" },
  sequenceKind: { type: 'string', enum: ['story', 'carousel'], description: 'Set to render a multi-beat sequence instead of one frame (optional)' },
  sequence: {
    type: 'array',
    description: 'Story beats (2-7) or carousel cards (2-10); each inherits the Creative and overrides only what changes (optional)',
    items: {
      type: 'object',
      properties: {
        headline: { type: 'string' },
        body: { type: 'string' },
        photoId: { type: 'string' },
        cta: { type: 'boolean', description: 'Forces the CTA row on/off for this beat (optional — default: only the last beat shows it)' },
      },
    },
  },
  carouselRatio: { type: 'string', description: 'Aspect ratio key for a carousel sequence, e.g. 4x5 or 1x1 (optional)' },
  lockup: { type: 'string', enum: ['plain', 'chip'], description: 'Optional — defaults to plain. "chip" puts the logo lockup on a white pill, for busy photography.' },
  layoutOverrides: {
    type: 'object',
    description: 'Per-placement overrides of layout-derived numbers, in pixels (optional). A placement key not named here keeps the layout\'s own default.',
    properties: {
      band: { type: 'object', additionalProperties: { type: 'integer' }, description: 'Overrides the stacked layout\'s photo band height per placement, e.g. {"9x16": 1200}' },
      padBottom: { type: 'object', additionalProperties: { type: 'integer' }, description: "Overrides the 9x16 panel's bottom safe-zone clearance per placement" },
    },
  },
  typeOverrides: {
    type: 'object',
    description: 'Pins the headline type per placement (optional): {"<placementKey>": [fontSize, lineHeight?, letterSpacing?]}. fontSize is in artboard px (a 9x16 board is 1080 wide), lineHeight a unitless multiplier of fontSize (e.g. 1.0), letterSpacing in px (usually negative); leave the last two out for the engine\'s defaults at that size, e.g. {"9x16": [96], "1x1": [88]}. A placement with no entry is auto-fitted. A pinned size is not shrunk to fit, so re-check the preview. Changing headline or layout on update clears pinned sizes unless typeOverrides is sent again.',
    additionalProperties: { type: 'array', items: { type: 'number' }, minItems: 1, maxItems: 3 },
  },
} as const

export const TOOLS = [
  // --- Canonical Work Item tools (v2 /work-items surface) ---
  {
    name: 'create_work_item',
    description: 'Create a Work Item, or a child task when parentWorkItemId is set (targets the v2 work-items API). Discover-then-create: call list_workflows({kind:"LIFECYCLE"}) and pass the matching Workflow slug explicitly — do not assume ENGINEERING. Returns issueId and displayId; verify with get_work_item.',
    inputSchema: {
      type: 'object',
      properties: {
        workflow: { type: 'string', description: 'Lifecycle Workflow slug that governs this Work Item. Required unless parentWorkItemId is set (children default to the TASK workflow). Discover with list_workflows({kind:"LIFECYCLE"}).' },
        type: { type: 'string', description: 'Work Item type, validated against the chosen Workflow\'s allowed types (e.g. PRD, FEATURE_REQUEST, BUG_REPORT)' },
        title: { type: 'string', description: 'Work Item title' },
        description: { type: 'string', description: 'Work Item description (optional). On a publishing Workflow this is the caption — the text that goes out to the platform — not a note about the item.' },
        tags: { type: 'array', items: { type: 'string' }, description: 'Freeform labels for grouping work across type, status and Workflow. Stored lower-cased and de-duplicated, so "Autumn" and "autumn" are one tag. Sent whole: omit to leave existing tags alone, send [] to clear them.' },
        fields: { type: 'object', description: 'Typed field values, keyed by the field keys the Workflow declares (list_workflows shows them with types and required statuses). Unknown keys and wrong types are rejected.' },
        dueOn: { type: 'string', description: 'Due date, YYYY-MM-DD (the Workflow\'s dueLabel names it, e.g. "Review on").' },
        parentWorkItemId: { type: 'string', description: 'Parent Work Item ID: makes this a child task (workflow then optional).' },
        priority: { type: 'string', enum: ['P0', 'P1', 'P2', 'P3'], description: 'Priority, P0 highest (optional).' },
        milestoneId: { type: 'string', description: 'Milestone ID from list_milestones / set_milestone (optional; children inherit the parent\'s).' },
        appetite: { type: 'string', description: 'Time budget, e.g. "2 weeks", "10d", "1 month" (optional).' },
        criteria: { type: 'array', items: { type: 'object', properties: { text: { type: 'string' }, kind: { type: 'string', enum: ['auto', 'manual'] }, externalRef: { type: 'string' } }, required: ['text'] }, description: 'Acceptance criteria. kind defaults to manual; externalRef is your own stable key (e.g. AC-1.1) for mark_criterion_met.' },
        blockedBy: { type: 'array', items: { type: 'string' }, description: 'Work Item IDs that must finish before this one (optional).' },
      },
      required: ['type', 'title'],
    },
  },
  {
    name: 'update_work_item',
    description: 'Update an existing Work Item\'s title, description, tags, fields, due date, or schedule. On a publishing Workflow the description is the caption that goes out to the platform, not a note. Canonical tool (targets the v2 work-items API). A field you omit is left unchanged. Verify with get_work_item.',
    inputSchema: {
      type: 'object',
      properties: {
        issueId: { type: 'string', description: 'Work Item ID' },
        title: { type: 'string', description: 'New title (optional)' },
        description: { type: 'string', description: 'New description (optional)' },
        scheduledFor: { type: 'string', description: 'ISO-8601 date-time this Work Item is due to fire (optional). On a Post this is when its publish targets go out.' },
        scheduleTimezone: { type: 'string', description: 'IANA zone id the schedule is authored in, e.g. Europe/Berlin (optional). Empty string clears it; an unknown zone is rejected.' },
        publishOnApproval: { type: 'boolean', description: 'Publish as soon as approved (optional). true means no scheduledFor is needed: entering the scheduled status stamps the earliest time every destination accepts. false returns to an explicit scheduledFor.' },
        tags: { type: 'array', items: { type: 'string' }, description: 'Freeform labels for grouping work across type, status and Workflow. Stored lower-cased and de-duplicated, so "Autumn" and "autumn" are one tag. Sent whole: omit to leave existing tags alone, send [] to clear them.' },
        fields: { type: 'object', description: 'Typed field values to set, merged key by key: a key set to null clears it, a key left out is unchanged. Keys come from the Workflow (list_workflows). Set the fields a status requires here first, then move status with transition_work_item; clearing a required field of the current status is refused.' },
        dueOn: { type: ['string', 'null'], description: 'Due date, YYYY-MM-DD; null clears it. Omit to leave unchanged.' },
        assigneeId: { type: 'string', description: 'User ID to assign (optional).' },
        parentWorkItemId: { type: ['string', 'null'], description: 'Re-parent under this Work Item; null detaches it (optional).' },
        priority: { type: ['string', 'null'], enum: ['P0', 'P1', 'P2', 'P3', null], description: 'Priority, P0 highest; null clears it (optional).' },
        milestoneId: { type: ['string', 'null'], description: 'Milestone ID; null clears it (optional).' },
        appetite: { type: ['string', 'null'], description: 'Time budget, e.g. "2 weeks" or "10d"; null clears it (optional).' },
      },
      required: ['issueId'],
    },
  },
  {
    name: 'set_work_item_status',
    description: 'Update the status of a Work Item. Canonical tool (targets the v2 work-items API). For Workflow-validated moves prefer transition_work_item.',
    inputSchema: {
      type: 'object',
      properties: {
        issueId: { type: 'string', description: 'Work Item ID' },
        status: { type: 'string', description: 'New status' },
      },
      required: ['issueId', 'status'],
    },
  },
  {
    name: 'list_work_items',
    description: 'List Work Items as compact rows {id, displayId, title, type, status, priority, childCount, blocked, ready, assignee?}; top-level items only unless parentId/rootId is set. Call get_work_item for full detail or get_work_item_tree for a subtree.',
    inputSchema: {
      type: 'object',
      properties: {
        type: { type: 'string', description: 'Filter by type (optional)' },
        status: { type: 'string', description: 'Filter by status (optional)' },
        workflow: { type: 'string', description: 'Filter by bound Workflow slug (optional, e.g. ENGINEERING)' },
        tag: { type: 'string', description: 'Filter to Work Items carrying this tag (optional). Matched case-insensitively.' },
        dueBefore: { type: 'string', description: 'YYYY-MM-DD (optional). Only open Work Items due before this date, soonest first. Pass today\'s date for overdue reviews.' },
        parentId: { type: 'string', description: '"none" (default: top-level only), "any" (children too), or a Work Item ID (its direct children).' },
        rootId: { type: 'string', description: 'Work Item ID: return its whole subtree.' },
        milestoneId: { type: 'string', description: 'Filter by milestone ID (optional).' },
        priority: { type: 'string', enum: ['P0', 'P1', 'P2', 'P3'], description: 'Filter by priority (optional).' },
        assigneeId: { type: 'string', description: 'Filter by assignee user ID (optional).' },
        ready: { type: 'boolean', description: 'true: only items with no open blockers that are ready to start.' },
        blocked: { type: 'boolean', description: 'true: only items blocked by an unfinished Work Item.' },
        stale: { type: 'boolean', description: 'true: only items with no recent activity.' },
        sort: { type: 'string', enum: ['updated', 'created', 'priority', 'dueOn', 'sequence'], description: 'Sort order (optional).' },
      },
    },
  },
  {
    name: 'get_work_item',
    description: 'Get a single Work Item by ID, with its acceptance criteria ({criterionId, text, kind, externalRef, met, evidence}; criteriaUnavailable: true when they could not be read). Canonical tool (targets the v2 work-items API).',
    inputSchema: {
      type: 'object',
      properties: {
        issueId: { type: 'string', description: 'Work Item ID' },
      },
      required: ['issueId'],
    },
  },
  {
    name: 'get_work_item_tree',
    description: 'Get a Work Item and its descendants as a nested tree with status, priority, assignee, signals and criteria/progress counts; null fields are omitted. Read-back for create_work_item, add_dependency and set_criteria.',
    inputSchema: {
      type: 'object',
      properties: { issueId: { type: 'string', description: 'Root Work Item ID' } },
      required: ['issueId'],
    },
  },
  {
    name: 'add_dependency',
    description: 'Record that one Work Item blocks another, or was discovered while working on another. Returns {dependencyId}; a cycle or the cap is refused with 409. Verify with get_work_item_tree.',
    inputSchema: {
      type: 'object',
      properties: {
        issueId: { type: 'string', description: 'The Work Item the relation is recorded on (the blocker, for BLOCKS)' },
        kind: { type: 'string', enum: ['BLOCKS', 'DISCOVERED_FROM'], description: 'BLOCKS: issueId must finish before relatedIssueId. DISCOVERED_FROM: issueId was found while working on relatedIssueId.' },
        relatedIssueId: { type: 'string', description: 'The other Work Item' },
      },
      required: ['issueId', 'kind', 'relatedIssueId'],
    },
  },
  {
    name: 'remove_dependency',
    description: 'Remove a dependency by its dependencyId. Returns {removed: true}; verify with get_work_item_tree.',
    inputSchema: {
      type: 'object',
      properties: {
        issueId: { type: 'string', description: 'Work Item the dependency is recorded on' },
        dependencyId: { type: 'string', description: 'ID returned by add_dependency' },
      },
      required: ['issueId', 'dependencyId'],
    },
  },
  {
    name: 'set_criteria',
    description: 'Replace all acceptance criteria on a Work Item. Returns [{criterionId, externalRef}]; verify with get_work_item_tree.',
    inputSchema: {
      type: 'object',
      properties: {
        issueId: { type: 'string', description: 'Work Item ID' },
        criteria: {
          type: 'array',
          items: { type: 'object', properties: { text: { type: 'string' }, kind: { type: 'string', enum: ['auto', 'manual'] }, externalRef: { type: 'string' } }, required: ['text'] },
          description: 'The full list; criteria not included are removed. kind defaults to manual; externalRef is your own stable key (e.g. AC-1.1).',
        },
      },
      required: ['issueId', 'criteria'],
    },
  },
  {
    name: 'mark_criterion_met',
    description: 'Mark an acceptance criterion met or unmet, identified by criterionId or externalRef (refused when the externalRef matches more than one; pass criterionId). Returns {criterionId, met, criteriaMet, criteriaTotal}; verify with get_work_item_tree.',
    inputSchema: {
      type: 'object',
      properties: {
        issueId: { type: 'string', description: 'Work Item ID' },
        criterionId: { type: 'string', description: 'Criterion ID (from set_criteria)' },
        externalRef: { type: 'string', description: 'Used to find the criterion when criterionId is not given' },
        met: { type: 'boolean', description: 'true to mark met, false to reopen' },
        evidence: { type: 'string', description: 'What shows it is met, e.g. a test name or PR link (optional)' },
      },
      required: ['issueId', 'met'],
    },
  },
  {
    name: 'list_milestones',
    description: 'List the project\'s milestones as [{id, name, targetOn, state, progress}]. Use an id as milestoneId on create_work_item / update_work_item.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'set_milestone',
    description: 'Create a milestone, or update the one with the same name. Returns {id, name}; verify with list_milestones.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Milestone name (the upsert key)' },
        targetOn: { type: 'string', description: 'Target date, YYYY-MM-DD (optional)' },
        description: { type: 'string', description: 'Description (optional)' },
        state: { type: 'string', enum: ['OPEN', 'CLOSED'], description: 'Milestone state (optional)' },
      },
      required: ['name'],
    },
  },
  {
    name: 'report_agent_activity',
    description: 'Report what an agent session is doing on a Work Item (idempotent per sessionKey; call again to heartbeat or finish). Returns {sessionKey, activity}; shows as agentActivity in get_work_item.',
    inputSchema: {
      type: 'object',
      properties: {
        issueId: { type: 'string', description: 'Work Item ID' },
        sessionKey: { type: 'string', description: 'Stable key for this agent session' },
        activity: { type: 'string', enum: ['WORKING', 'NEEDS_INPUT', 'DONE', 'ERRORED'], description: 'Current state' },
        mode: { type: 'string', enum: ['DELEGATE', 'ASSIGNEE'], description: 'Default DELEGATE' },
        note: { type: 'string', description: 'Short status line (optional)' },
        agentLabel: { type: 'string', description: 'Default "claude-code"' },
      },
      required: ['issueId', 'sessionKey', 'activity'],
    },
  },
  {
    name: 'get_forecast',
    description: 'Throughput forecast for a Work Item and its subtasks. Returns {state: DONE|NO_PLAN|INSUFFICIENT_DATA|OK, mode, remaining, samples, weeklyThroughputMedian, p50Date, p85Date, appetiteEndsOn, appetiteFit: FITS|TIGHT|EXCEEDS|null, milestoneFit}. NO_PLAN when the item has no sub-items to forecast. INSUFFICIENT_DATA until enough tasks have completed.',
    inputSchema: {
      type: 'object',
      properties: {
        issueId: { type: 'string', description: 'Work Item ID (usually a PRD)' },
      },
      required: ['issueId'],
    },
  },
  {
    name: 'draft_health_update',
    description: 'Draft a health update (ON_TRACK, AT_RISK or OFF_TRACK plus a short note) for a Work Item. Returns {updateId, health, pendingConfirmation: true}. The owner confirms it in the web app; verify with get_work_item, which shows it under health.pendingDraft.',
    inputSchema: {
      type: 'object',
      properties: {
        issueId: { type: 'string', description: 'Work Item ID' },
        health: { type: 'string', enum: ['ON_TRACK', 'AT_RISK', 'OFF_TRACK'], description: 'Drafted health' },
        note: { type: 'string', description: 'One-paragraph status behind the health value' },
      },
      required: ['issueId', 'health', 'note'],
    },
  },
  {
    name: 'list_comments',
    description: 'List comment threads on one document: a Work Item document (issueId, optionally filename — omit it for every document of the item) or a project doc (docId). Open threads by default. Each thread has id, kind (QUOTE, LINE or DOCUMENT), the quote or line it is on, anchorStatus when set, author, body, resolved and replies. Answer with respond_to_comment.',
    inputSchema: {
      type: 'object',
      properties: {
        issueId: { type: 'string', description: 'Work Item ID' },
        filename: { type: 'string', description: 'Document filename on the Work Item' },
        docId: { type: 'string', description: 'Project doc ID (from list_project_docs) — use instead of issueId' },
        status: { type: 'string', enum: ['open', 'resolved', 'all'], description: 'Default open' },
      },
      required: [],
    },
  },
  {
    name: 'add_comment',
    description: 'Start a comment thread on a document: a Work Item document (issueId + filename) or a project doc (docId). Pass quote — exact text from the document — to anchor it there; without quote the comment is on the whole document. Add suggestion (replacement text, needs quote) to propose an edit a person accepts or rejects; refused if the quote is repeated or spans formatting. Verify with list_comments.',
    inputSchema: {
      type: 'object',
      properties: {
        issueId: { type: 'string', description: 'Work Item ID' },
        filename: { type: 'string', description: 'Document filename on the Work Item' },
        docId: { type: 'string', description: 'Project doc ID — use instead of issueId' },
        body: { type: 'string', description: 'Comment text' },
        quote: { type: 'string', description: 'Exact text from the document to anchor to (max 2000 chars). Omit for a whole-document comment' },
        suggestion: { type: 'string', description: 'Replacement text for quote, as a suggested edit (requires quote)' },
      },
      required: ['body'],
    },
  },
  {
    name: 'respond_to_comment',
    description: 'Answer a comment thread: post a reply, resolve it, reopen it, or a reply plus one of those. Provide at least one of reply, resolve, reopen (not both resolve and reopen). Verify with list_comments.',
    inputSchema: {
      type: 'object',
      properties: {
        commentId: { type: 'string', description: 'Thread ID (from list_comments)' },
        reply: { type: 'string', description: 'Reply text' },
        resolve: { type: 'boolean', description: 'true to resolve the thread' },
        reopen: { type: 'boolean', description: 'true to reopen a resolved thread' },
      },
      required: ['commentId'],
    },
  },
  // Document tools live in ./tools/documents/ (one module per tool).
  ...DOCUMENT_TOOLS,
  // Task-list tools live in ./tools/tasks.ts.
  ...TASK_TOOLS,
  {
    name: 'list_workflows',
    description: 'List the project\'s Workflows, each flattened to {slug, name, area, noun, kind, state, version, workflowId, types, statuses} (plus description, a one-line summary of what the Workflow is for, when it has one). Discovery entry point: filter by kind=LIFECYCLE and match the user\'s intent to a Workflow (its area + allowed types) to pick the slug for create_work_item; kind=AUTOMATION lists YAML run-automations.',
    inputSchema: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['LIFECYCLE', 'AUTOMATION'], description: 'Filter by Workflow kind (optional). LIFECYCLE = statechart governing Work Items; AUTOMATION = YAML run-automation.' },
      },
    },
  },
  {
    name: 'get_available_transitions',
    description: 'Get the valid next statuses for a Work Item from its current status (the doer projection). Review-gated transitions are hidden until satisfied. Walk a Work Item by calling this, then transition_work_item.',
    inputSchema: {
      type: 'object',
      properties: { issueId: { type: 'string', description: 'Work Item (issue) ID' } },
      required: ['issueId'],
    },
  },
  {
    name: 'transition_work_item',
    description: 'Move a Work Item to a new status. The backend validates the move against the active Workflow and the Review gate (rejects an invalid or un-approved transition).',
    inputSchema: {
      type: 'object',
      properties: {
        issueId: { type: 'string', description: 'Work Item (issue) ID' },
        toStatus: { type: 'string', description: 'Target status (one of get_available_transitions)' },
      },
      required: ['issueId', 'toStatus'],
    },
  },
  {
    name: 'record_asset',
    description: 'Record a produced-output Asset on a Work Item (e.g. a github_pr). Type is validated against the Workflow\'s asset_types.',
    inputSchema: {
      type: 'object',
      properties: {
        issueId: { type: 'string', description: 'Work Item (issue) ID' },
        type: { type: 'string', description: 'Asset type (e.g. github_pr)' },
        kind: { type: 'string', enum: ['link', 'file'], description: 'link (URL) or file (stored reference)' },
        ref: { type: 'string', description: 'URL or stored-file reference' },
        label: { type: 'string', description: 'Optional label' },
        done: { type: 'boolean', description: 'Optional done flag' },
      },
      required: ['issueId', 'type', 'kind', 'ref'],
    },
  },
  {
    name: 'list_integration_tools',
    description: 'List connected integrations and their available data operations for workflow authoring. Always call before designing a workflow — returns ACTIVE connections with connectorId, displayLabel, capabilities, and toolMetadata (description + operations list with id, outputShape, and outputKeys). Use connectorId in workflow YAML as: uses: integration / with: / connector: <connectorId> / operation: <operationId>',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'list_connector_catalog',
    description: 'List ALL connector types Conductor supports (connected or not): capabilities (FETCH/ACTION/WEBHOOK), config fields, and whether this project has an active connection. Use to recommend integrations to connect; use list_integration_tools for operations/actions of ACTIVE connections.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'list_agents',
    description: 'List the project\'s named AI Agents (id, slug, provider, model, state). Discovery for workflow authoring: resolve an agent name to its slug before referencing it from a workflow agent step. Also the read-back companion for create_agent — call after creating to verify the stored result.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'create_agent',
    description: 'Create a named AI Agent in the project (provider, model, system prompt, tool bindings, guardrails). Returns the created agent. Always call list_agents after to verify it was stored correctly.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Agent display name' },
        provider: { type: 'string', description: 'Model provider id (e.g. "claude"). Discover with list_agents or the providers endpoint.' },
        slug: { type: 'string', description: 'URL-safe unique slug (optional — derived from name if omitted)' },
        description: { type: 'string', description: 'What this agent does (optional)' },
        model: { type: 'string', description: 'Model id override (optional — provider default applies if omitted)' },
        systemPrompt: { type: 'string', description: 'System prompt (optional)' },
        config: {
          type: 'object',
          description: 'Generation guardrails, all optional',
          properties: {
            temperature: { type: 'number' },
            maxTokens: { type: 'integer' },
            maxToolTurns: { type: 'integer' },
            runtime: { type: 'string', enum: ['api', 'claude-code'], description: 'Pins the runtime that executes this agent\'s workflow steps. Omit to auto-detect.' },
          },
        },
        toolIds: { type: 'array', items: { type: 'string' }, description: 'Namespaced tool ids the agent may call (optional)' },
        state: { type: 'string', enum: ['DRAFT', 'ACTIVE'], description: 'Defaults to DRAFT if omitted' },
        avatarEmoji: { type: 'string', description: 'Avatar emoji (optional — a default is derived from the slug)' },
        avatarColor: { type: 'string', enum: ['gray', 'blue', 'amber', 'violet', 'teal', 'green', 'rose', 'slate'], description: 'Avatar color token (optional — a default is derived from the slug)' },
      },
      required: ['name', 'provider'],
    },
  },
  {
    name: 'update_agent',
    description: 'Update an existing AI Agent. Partial: only the fields you supply change, everything omitted keeps its stored value. Also how you set an ACTIVE agent back to DRAFT ({state: "DRAFT"}) so it can be deleted. Always call list_agents after to verify the stored result.',
    inputSchema: {
      type: 'object',
      properties: {
        agentId: { type: 'string', description: 'Agent ID (from list_agents)' },
        name: { type: 'string', description: 'New display name (optional)' },
        provider: { type: 'string', description: 'New model provider id (optional)' },
        slug: { type: 'string', description: 'New URL-safe unique slug (optional)' },
        description: { type: 'string', description: 'New description (optional)' },
        model: { type: 'string', description: 'New model id (optional)' },
        systemPrompt: { type: 'string', description: 'New system prompt (optional)' },
        config: {
          type: 'object',
          description: 'Generation guardrails, all optional',
          properties: {
            temperature: { type: 'number' },
            maxTokens: { type: 'integer' },
            maxToolTurns: { type: 'integer' },
            runtime: { type: 'string', enum: ['api', 'claude-code'], description: 'Pins the runtime that executes this agent\'s workflow steps.' },
          },
        },
        toolIds: { type: 'array', items: { type: 'string' }, description: 'Replacement list of namespaced tool ids (optional)' },
        state: { type: 'string', enum: ['DRAFT', 'ACTIVE'], description: 'New state (optional)' },
        avatarEmoji: { type: 'string', description: 'New avatar emoji (optional)' },
        avatarColor: { type: 'string', enum: ['gray', 'blue', 'amber', 'violet', 'teal', 'green', 'rose', 'slate'], description: 'New avatar color token (optional)' },
      },
      required: ['agentId'],
    },
  },
  {
    name: 'delete_agent',
    description: 'Delete an AI Agent. Only a DRAFT agent can be deleted — the backend rejects deleting an ACTIVE one, so set it to Draft first with update_agent ({state: "DRAFT"}). Also rejected if any automation workflow still references this agent from an agent step — the error names the referencing workflows; repoint or remove those steps first. Call list_agents after to verify it is gone.',
    inputSchema: {
      type: 'object',
      properties: {
        agentId: { type: 'string', description: 'Agent ID (from list_agents)' },
      },
      required: ['agentId'],
    },
  },
  {
    name: 'list_skills',
    description: 'List the Claude Code skills a lifecycle Workflow may bind from a `skill` transition step: shipped built-ins (builtIn=true) plus skills this project has registered. Call before binding a skill in a statechart to confirm it is registered — Publish rejects an unregistered skill.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'register_skill',
    description: 'Register a project-scoped skill id so a lifecycle Workflow can bind it from a transition step and publish without a backend redeploy. Idempotent on the skill id. Use for a new domain (e.g. marketing:seo-report) whose skill is not a shipped built-in.',
    inputSchema: {
      type: 'object',
      properties: {
        skillId: { type: 'string', description: 'Bindable skill id to register (e.g. marketing:seo-report)' },
        label: { type: 'string', description: 'Human-readable label (optional)' },
        description: { type: 'string', description: 'What the skill does (optional)' },
      },
      required: ['skillId'],
    },
  },
  {
    name: 'create_workflow',
    description: 'Create a new workflow definition in DRAFT state. Use this to save a designed workflow. Returns workflowId. Always call get_workflow after to verify the workflow was stored correctly.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Workflow display name' },
        area: { type: 'string', description: 'Nav-grouping slug (e.g. "marketing", "engineering")' },
        yaml: { type: 'string', description: 'YAML automation workflow definition (for schedule/webhook/event-triggered automations)' },
        definition: { type: 'object', description: 'Statechart lifecycle definition (for Work Item state management — COND-18 format)' },
      },
      required: ['name', 'area'],
    },
  },
  {
    name: 'get_workflow',
    description: 'Get a workflow definition by ID. Call this after create_workflow or update_workflow to verify the change was stored correctly (observability close). Always verify after mutations.',
    inputSchema: {
      type: 'object',
      properties: {
        workflowId: { type: 'string', description: 'Workflow definition ID' },
      },
      required: ['workflowId'],
    },
  },
  {
    name: 'update_workflow',
    description: 'Update a DRAFT workflow definition. Use this to fix validation errors returned by publish_workflow before retrying. Do NOT create a second workflow — fix in place.',
    inputSchema: {
      type: 'object',
      properties: {
        workflowId: { type: 'string', description: 'Workflow definition ID' },
        name: { type: 'string', description: 'New display name (optional)' },
        area: { type: 'string', description: 'New area slug (optional)' },
        yaml: { type: 'string', description: 'Updated YAML (optional)' },
        definition: { type: 'object', description: 'Updated statechart definition (optional)' },
      },
      required: ['workflowId'],
    },
  },
  {
    name: 'publish_workflow',
    description: 'Promote a workflow from DRAFT to PUBLISHED. Returns {success, errors[]}. If errors is non-empty, fix with update_workflow and retry — do not create a new workflow. DRAFT acts as a dry-run buffer: no commitment until publish succeeds.',
    inputSchema: {
      type: 'object',
      properties: {
        workflowId: { type: 'string', description: 'Workflow definition ID' },
      },
      required: ['workflowId'],
    },
  },
  {
    name: 'delete_workflow',
    description: 'Delete a workflow definition. Only a DRAFT workflow can be deleted — PUBLISHED and DISABLED workflows are rejected by the backend. For a DRAFT with problems, prefer update_workflow (fix in place) over delete + recreate. Call list_workflows after to verify it is gone.',
    inputSchema: {
      type: 'object',
      properties: {
        workflowId: { type: 'string', description: 'Workflow definition ID' },
      },
      required: ['workflowId'],
    },
  },
  {
    name: 'dispatch_workflow',
    description: 'Manually trigger a workflow run for testing. Optional inputs map becomes ${{ inputs.KEY }} in the run. Returns runId. Only works on PUBLISHED YAML automation workflows (not statechart lifecycle workflows). Call get_workflow_run after to verify the run started; for scheduled/event runs use list_workflow_runs instead.',
    inputSchema: {
      type: 'object',
      properties: {
        workflowId: { type: 'string', description: 'Workflow definition ID' },
        inputs: { type: 'object', description: 'Input values passed to the workflow run, available as ${{ inputs.KEY }} in the YAML (optional)' },
      },
      required: ['workflowId'],
    },
  },
  {
    name: 'cancel_workflow_run',
    description: 'Cancel a PENDING or RUNNING workflow run. Idempotent while the run is already CANCELLING; fails if the run has already finished. Call get_workflow_run afterward to confirm the run reached CANCELLING/CANCELLED.',
    inputSchema: {
      type: 'object',
      properties: {
        workflowId: { type: 'string', description: 'Workflow definition ID (from dispatch_workflow response)' },
        runId: { type: 'string', description: 'Run ID (from dispatch_workflow response)' },
      },
      required: ['workflowId', 'runId'],
    },
  },
  {
    name: 'get_workflow_run',
    description: 'Get status and step details for a workflow run. Returns status (PENDING/RUNNING/SUCCESS/FAILED), per-job and per-step breakdown, and step logs. A FAILED step also carries errorReason (a stable code) plus, when known, explanation/remediation for it. Call once after dispatch_workflow to verify the test run started or succeeded before reporting to the user. workflowId and runId come from the dispatch_workflow response.',
    inputSchema: {
      type: 'object',
      properties: {
        workflowId: { type: 'string', description: 'Workflow definition ID (from dispatch_workflow response)' },
        runId: { type: 'string', description: 'Run ID (from dispatch_workflow response)' },
      },
      required: ['workflowId', 'runId'],
    },
  },
  {
    name: 'list_workflow_runs',
    description: 'List recent runs for a workflow (newest first): runId, status, triggerType, timings, and waitReason (set to AWAITING_RUNNER when a run is blocked on an unclaimed self-hosted job). Entry point for checking scheduled/event runs — get runId here, then get_workflow_run for step detail. Use state=queued to see waiting work; status= filters raw statuses.',
    inputSchema: {
      type: 'object',
      properties: {
        workflowId: { type: 'string', description: 'Workflow definition ID' },
        page: { type: 'number', description: 'Page number, 0-based (optional, default 0)' },
        size: { type: 'number', description: 'Page size (optional, default 50)' },
        state: {
          type: 'string',
          enum: ['queued', 'running'],
          description: 'Derived filter (optional). "queued" is the reliable way to find waiting work — a run blocked on an unclaimed self-hosted runner is RUNNING at the run level, so status=PENDING misses it. "running" is the complement: actually executing, with no such unclaimed job. Cannot be combined with status.',
        },
        status: {
          type: 'array',
          items: { type: 'string' },
          description: 'Filter to one or more raw run statuses (optional; omit for all). Cannot be combined with state.',
        },
      },
      required: ['workflowId'],
    },
  },
  {
    name: 'list_workflow_secrets',
    description: 'List the names of workflow secrets configured for this project (keys only — values are never returned here or anywhere over MCP). Secrets are set in the app under Settings → Secrets.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'get_workflow_step_schema',
    description: 'The live, authoritative reference for workflow YAML: every step type\'s fields (name, type, required, constraints) plus the valid `${{ }}`/`if:` interpolation roots and functions, read straight from the engine\'s schema registry. Call this before designing or editing workflow YAML instead of recalling step shapes from memory — it always matches the current engine, including step types added after your training data.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'report_step_run',
    description: 'Report an agent-run step on a Work Item so a human can judge it at a Review gate (P0-6): what the agent was asked (inputBrief), what it produced, and any flags.',
    inputSchema: {
      type: 'object',
      properties: {
        issueId: { type: 'string', description: 'Work Item (issue) ID' },
        stepKind: { type: 'string', enum: ['skill', 'http', 'notify', 'set_field', 'create_sub_items'] },
        status: { type: 'string', enum: ['RUNNING', 'SUCCEEDED', 'FAILED', 'AWAITING_REVIEW'] },
        inputBrief: { type: 'string', description: 'Plain-language statement of what the agent was asked to do' },
        reportedBy: { type: 'string', description: 'Who ran the step (attribution)' },
        workflow: { type: 'string' },
        fromStatus: { type: 'string' },
        toStatus: { type: 'string' },
        skill: { type: 'string', description: 'For stepKind=skill: the skill id (e.g. conductor:implement)' },
        startedAt: { type: 'string', description: 'ISO-8601 timestamp' },
        finishedAt: { type: 'string', description: 'ISO-8601 timestamp' },
        produced: { type: 'array', description: 'Produced artifacts: [{kind: document|asset, ref, label?, assetType?}]' },
        beforeAfter: { type: 'object', description: '{before, after} when the step edited existing content' },
        flags: { type: 'array', description: 'Reviewer flags: [{level: info|warn, message}]' },
      },
      required: ['issueId', 'stepKind', 'status', 'inputBrief', 'reportedBy'],
    },
  },
  {
    name: 'submit_knowledge_source',
    description: "Push an observation, event, or document into the project's knowledge inbox for the librarian to file into wiki pages. Provide payload (inline content) and/or sourceRef (external reference) — at least one is required. Returns {sourceId, status}; status DUPLICATE means this was already submitted (by dedupKey) and is safe to ignore, not an error. Verify with read_knowledge_sources.",
    inputSchema: {
      type: 'object',
      properties: {
        sourceType: { type: 'string', description: 'Kind of source (e.g. slack_message, github_pr, observation, document)' },
        payload: { type: 'string', description: 'Inline content of the source (optional if sourceRef is given)' },
        sourceRef: { type: 'string', description: 'External reference/URL for the source (optional if payload is given)' },
        title: { type: 'string', description: 'Human-readable title (optional)' },
        contentType: { type: 'string', description: 'MIME type of payload (optional, defaults to text/plain)' },
        occurredAt: { type: 'string', description: 'ISO-8601 timestamp of when the event occurred (optional)' },
        dedupKey: { type: 'string', description: 'Idempotency key — resubmitting the same key returns status DUPLICATE instead of a second entry (optional)' },
        metadata: { type: 'object', description: 'Arbitrary structured metadata (optional)' },
        domain: { type: 'string', description: 'Explicit knowledge domain slug to route this into (optional) — omit to let the registry route by sourceType instead' },
      },
      required: ['sourceType'],
    },
  },
  {
    name: 'read_knowledge_sources',
    description: "Read the knowledge inbox. With ids: fetch those sources in full, offloaded payload resolved inline (verify a submission or filing landed; the read path for filing). Without ids: list sources by status (default PENDING), optionally one domain, oldest first, at most limit (default 10, max 100) — metadata only (id, title, sourceType, domain, status, receivedAt, occurredAt, payloadSize, payloadOffloaded), never payloads; pass the ids you pick back in ids mode to read them. status, domain and limit apply to list mode only.",
    inputSchema: {
      type: 'object',
      properties: {
        ids: { type: 'array', items: { type: 'string' }, description: 'Source IDs to fetch in full. Omit to list instead.' },
        status: { type: 'string', enum: ['PENDING', 'PROCESSING', 'PROCESSED', 'SKIPPED', 'DEAD'], description: 'List mode: status to list (default PENDING)' },
        domain: { type: 'string', description: 'List mode: only sources routed to this domain slug (optional)' },
        limit: { type: 'number', description: 'List mode: max sources, 1-100 (default 10)' },
      },
    },
  },
  {
    name: 'search_knowledge',
    description: 'Search the project wiki for pages matching a query: returns path, type, title, description, snippet, and rank per hit. Orientation step before reading — follow with read_knowledge_pages on the paths that matter.',
    inputSchema: {
      type: 'object',
      properties: {
        q: { type: 'string', description: 'Search query' },
        type: { type: 'string', description: 'Filter by page type (optional)' },
        pathPrefix: { type: 'string', description: 'Filter to paths under this prefix (optional)' },
        limit: { type: 'number', description: 'Max results (optional)' },
      },
      required: ['q'],
    },
  },
  {
    name: 'read_knowledge_pages',
    description: 'Fetch full content of wiki pages by path. Pass ["index.md"] for wiki orientation (a virtual index of all pages); "log.md" is also virtual (recent activity log). Unknown paths are silently omitted. The returned `version` feeds `baseVersion` on write_knowledge_pages.',
    inputSchema: {
      type: 'object',
      properties: {
        paths: { type: 'array', items: { type: 'string' }, description: 'Page paths to fetch' },
      },
      required: ['paths'],
    },
  },
  {
    name: 'write_knowledge_pages',
    description: "Create, update, or delete wiki pages atomically (a delete moves the page to the Workspace trash, where an editor can restore it for 30 days; a later write to its path makes a new page, and deleting needs the Editor role), plus settle the ingestion sources this batch reviewed. Updating an existing page requires its current version as baseVersion (read_knowledge_pages first) — a stale write returns a structured {conflict: true, conflicts: [{path, currentVersion, currentContent}]} result instead of throwing; merge and retry once. sourceIds are sources you filed into a page (marked PROCESSED); skipped (with a required reason each) are sources you reviewed and deliberately did not file (marked SKIPPED — the reason is shown to a human in the Inbox). Both may be set in one call; a source id belongs to exactly one — the same id in both is rejected. writes may be empty when sourceIds/skipped cover the batch, to settle sources with no page change. Verify with read_knowledge_sources.",
    inputSchema: {
      type: 'object',
      properties: {
        writes: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              path: { type: 'string', description: 'Wiki page path' },
              content: { type: 'string', description: 'Full page content (Markdown with frontmatter); omit when delete=true' },
              baseVersion: { type: 'number', description: 'Current version of the page being updated (required for updates; omit only when creating a new page)' },
              delete: { type: 'boolean', description: 'Move this page to the trash instead of writing content (optional)' },
            },
            required: ['path'],
          },
          description: 'Pages to write or delete; may be empty when sourceIds/skipped cover the batch (no wiki change needed)',
        },
        sourceIds: { type: 'array', items: { type: 'string' }, description: 'Knowledge-inbox source IDs to mark PROCESSED atomically with this write (optional)' },
        skipped: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              sourceId: { type: 'string' },
              reason: { type: 'string', description: "Why this source wasn't filed — required, shown to a human in the Inbox" },
            },
            required: ['sourceId', 'reason'],
          },
          description: 'Knowledge-inbox sources this batch reviewed and deliberately did not file; marked SKIPPED with the given reason atomically with this write (optional)',
        },
      },
      required: ['writes'],
    },
  },
  {
    name: 'list_knowledge_domains',
    description: "List this project's knowledge domains — slug, displayName, description, pathPrefix, schemaPagePath, sourceTypePatterns, state, owningAgentSlug. Call before suggest_knowledge_domain to check whether a domain (including a DISMISSED one) already exists, and to see each domain's filing conventions.",
    inputSchema: {
      type: 'object',
      properties: {},
      required: [],
    },
  },
  {
    name: 'get_knowledge_status',
    description: "Knowledge inbox status: counts of sources waiting (pending), being filed (processing), filed (processed), not filed (skipped) and needing attention (dead), plus `enabled` (false = Knowledge is off for the workspace; submit_knowledge_source returns 409), `librarianPaused` (true = nothing is filed until the librarian workflow is resumed) and a one-line summary. Call before submit_knowledge_source, and after it to see whether the librarian has caught up to see whether the librarian has caught up. Needs attention means filing failed repeatedly — check the librarian's AI provider credential, then retry from Knowledge > Activity > Inbox.",
    inputSchema: {
      type: 'object',
      properties: {},
      required: [],
    },
  },
  {
    name: 'suggest_knowledge_domain',
    description: 'Raise a gap report for a domain not yet in the registry. Claim-or-return on slug — calling this again for the same slug is safe and returns the existing row instead of erroring or resetting it. A DISMISSED result means an admin already declined this slug — do not call again for it. Verify with list_knowledge_domains.',
    inputSchema: {
      type: 'object',
      properties: {
        slug: { type: 'string', description: 'Lowercase, hyphenated (^[a-z0-9][a-z0-9-]*$) — becomes the domain\'s wiki path prefix' },
        displayName: { type: 'string', description: 'Human-readable domain name' },
        reason: { type: 'string', description: 'Why this domain is needed — shown to the admin reviewing the gap report' },
        description: { type: 'string', description: 'Optional longer description of the domain' },
        sourceTypePatterns: { type: 'array', items: { type: 'string' }, description: 'Optional glob patterns to seed routing with, if known upfront' },
      },
      required: ['slug', 'displayName', 'reason'],
    },
  },

  // --- Project Docs (the project's own document tree, not Work Item documents) ---
  {
    name: 'list_project_docs',
    description: "Map the project's Docs section: every document as a \"Folder/Title\" path with its docId, plus each folder with its docCount and lastUpdatedAt so you can judge which parts of the tree carry weight or have gone stale. Pass query to full-text search instead (Project Docs, Work Item documents and wiki pages; narrow with kind). Call this first to orient before reading or writing project docs.",
    inputSchema: {
      type: 'object',
      properties: {
        folder: { type: 'string', description: 'Limit to one folder path, e.g. "Plans/Q3" (omit for the whole tree)' },
        query: { type: 'string', description: 'Full-text search over titles and content; returns matches with snippets instead of the tree' },
        kind: { type: 'string', enum: ['project_doc', 'work_item_document', 'wiki_page', 'all'], description: 'With query: which kinds to search (default all). Work Item document matches name the Work Item and filename; wiki matches name the wiki path.' },
      },
      required: [],
    },
  },
  {
    name: 'read_project_doc',
    description: 'Read one project document by path ("Plans/Q3 Roadmap") or docId. Returns full Markdown content, contentHash and taskLines — every checkbox with its 1-based line number and state, which is what set_project_doc_task takes. Pass versionNumber (from list_project_doc_versions) to read an earlier version instead of the current one.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Document path, e.g. "Plans/Q3 Roadmap"' },
        docId: { type: 'string', description: 'Document ID — use instead of path when the title contains "/"' },
        versionNumber: { type: 'number', description: 'Read this historical version instead of current content' },
      },
      required: [],
    },
  },
  {
    name: 'write_project_doc',
    description: 'Create or replace a project document at a path, creating any missing folders (upsert). Replaces the whole document, records a version, and marks unresolved line comments stale — to tick a checkbox use set_project_doc_task instead, which does none of that. Overwriting an existing doc requires baseContentHash (from read_project_doc; the server answers 428 without it); creating one does not. Verify with read_project_doc.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Destination path, e.g. "Plans/Q3 Roadmap" — folder segments are created if missing' },
        content: { type: 'string', description: 'Full Markdown content' },
        baseContentHash: { type: 'string', description: 'contentHash from read_project_doc. Required to overwrite an existing doc (428 without it); not needed to create one. If the doc changed since, the write is refused (409) — read again and redo' },
      },
      required: ['path', 'content'],
    },
  },
  {
    name: 'move_project_doc',
    description: 'Rename a project document and/or move it to another folder, creating missing folders in the destination path. Verify with list_project_docs.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Current document path' },
        docId: { type: 'string', description: 'Document ID — use instead of path' },
        newPath: { type: 'string', description: 'New path, e.g. "Archive/Q2 Roadmap"' },
      },
      required: ['newPath'],
    },
  },
  {
    name: 'delete_project_doc',
    description: 'Move a project document to the Workspace trash, with its version history and comments. It disappears from lists, search and reads, and can be restored by an editor from the Trash page for 30 days. Verify with list_project_docs.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Document path' },
        docId: { type: 'string', description: 'Document ID — use instead of path' },
      },
      required: [],
    },
  },
  {
    name: 'set_project_doc_task',
    description: 'Check or uncheck one Markdown checkbox in a project document. lineNumber is 1-based against raw content including frontmatter — take it from read_project_doc\'s taskLines. Unlike write_project_doc this records no version and leaves comment anchors valid. Idempotent; returns conflict: true if that line is no longer a task item.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Document path' },
        docId: { type: 'string', description: 'Document ID — use instead of path' },
        lineNumber: { type: 'number', description: '1-based line number of the task item (from read_project_doc taskLines)' },
        checked: { type: 'boolean', description: 'true to check the box, false to uncheck' },
      },
      required: ['lineNumber', 'checked'],
    },
  },
  {
    name: 'list_project_doc_versions',
    description: 'List a project document\'s edit history, newest first, 50 per page: versionNumber, who wrote it (authorName), when, source (web, api, agent, suggestion, restore, migration), size, contentHash, name, restoredFrom. Never returns content. Pass the returned nextCursor as cursor for the next page, named=true for named versions only. Every full-content write adds a version; ticking a checkbox does not. Read one with read_project_doc_version, compare two with compare_project_doc_versions, or roll back with restore_project_doc_version.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Document path' },
        docId: { type: 'string', description: 'Document ID — use instead of path' },
        cursor: { type: 'string', description: 'nextCursor from the previous page. Omit for the newest versions' },
        named: { type: 'boolean', description: 'true: only versions that have a name (set with name_project_doc_version)' },
      },
      required: [],
    },
  },
  {
    name: 'restore_project_doc_version',
    description: 'Roll a project document back to an earlier version (from list_project_doc_versions). Appends the old content as a NEW version rather than rewinding, so the restore is itself undoable. Needs baseContentHash, the doc\'s current contentHash from read_project_doc: if the doc changed since, nothing is restored and the error gives the current hash. Returns newVersion (the number it wrote), or alreadyCurrent=true when that content is already current. Verify with read_project_doc.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Document path' },
        docId: { type: 'string', description: 'Document ID — use instead of path' },
        versionNumber: { type: 'number', description: 'Version to restore, from list_project_doc_versions' },
        baseContentHash: { type: 'string', description: 'The doc\'s current contentHash (from read_project_doc). Required' },
      },
      required: ['versionNumber', 'baseContentHash'],
    },
  },
  // Read / compare / name for project doc versions live in ./tools/project-doc-versions.ts.
  ...PROJECT_DOC_VERSION_TOOLS,
  ...KNOWLEDGE_REVISION_TOOLS,
  {
    name: 'upload_project_doc_image',
    description: 'Upload a local image file (png, jpeg, gif, webp) to a project document and get the Markdown snippet to embed. Include that snippet in the content you pass to write_project_doc — the link is stored as a stable reference and re-signed on every read, so it will not expire.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Document path the image belongs to' },
        docId: { type: 'string', description: 'Document ID — use instead of path' },
        filePath: { type: 'string', description: 'Path to the image file on this machine' },
      },
      required: ['filePath'],
    },
  },
  {
    name: 'move_project_folder',
    description: 'Rename a docs folder and/or move it under another one, taking its whole subtree with it. Missing folders in the destination path are created. Cannot move a folder into its own subtree. Verify with list_project_docs.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Current folder path, e.g. "Plans/Q3"' },
        newPath: { type: 'string', description: 'New folder path, e.g. "Archive/2026/Q3"' },
      },
      required: ['path', 'newPath'],
    },
  },
  {
    name: 'delete_project_folder',
    description: 'Delete a docs folder and its subfolders. Not destructive to content: documents inside are kept and resurface at the project root. Use it to clear away empty or obsolete folders after reorganising. Verify with list_project_docs.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Folder path to delete, e.g. "Archive/Old"' },
      },
      required: ['path'],
    },
  },
  {
    name: 'list_publish_targets',
    description: 'Accounts a project can publish to: platform, connectionId, label, lane, health, accepted options and post formats (a Pinterest account also lists its boards: its boardId option must be one of them; null boards means refresh them in the app first), plus a manual destination per platform. With issueId, also that Work Item\'s selected targets and their outcomes. Call before set_publish_targets or create_post.',
    inputSchema: {
      type: 'object',
      properties: {
        issueId: { type: 'string', description: 'Work Item ID — include to also return its selected targets and their outcomes (optional)' },
      },
    },
  },
  {
    name: 'set_publish_targets',
    description: 'Choose the accounts a Work Item publishes to, each with an optional format, caption override, media subset and platform options. Replaces the complete selection every time. Verify with list_publish_targets, then read get_post_status for what the gate still wants.',
    inputSchema: {
      type: 'object',
      properties: {
        issueId: { type: 'string', description: 'Work Item ID' },
        targets: {
          type: 'array',
          description: 'The complete selection. Empty array clears every target.',
          items: {
            type: 'object',
            properties: {
              platform: { type: 'string', description: 'Platform of the account, from list_publish_targets' },
              connectionId: { type: 'string', description: 'The connected account, from list_publish_targets. Omit for the platform\'s manual destination, which a person posts by hand.' },
              format: { type: 'string', enum: ['feed', 'reel', 'story'], description: 'The surface this destination publishes to (default feed). Must be one of that platform\'s formats in list_publish_targets, or the selection is refused.' },
              captionOverride: { type: 'string', description: 'Copy for this destination alone. Omit to use the Post\'s caption. Ignored by a story, which the platform publishes without one.' },
              assetIds: {
                type: 'array',
                items: { type: 'string' },
                description: 'Ordered subset of the Post\'s uploaded media for this destination (ids from upload_asset or list_assets). Omit or [] to inherit the whole set. Order is content: Instagram crops a carousel to its first item. A story takes one, or up to 7 for a story sequence (each posted as its own story, in order).',
              },
              publishOptions: {
                type: 'object',
                additionalProperties: true,
                description: 'Per-platform options, keyed exactly as list_publish_targets reports them under that platform\'s optionKeys. Never guess a key — read optionKeys first. Unknown keys are dropped. carouselAs: photos | video, for a target whose media comes from a CAROUSEL Creative with a track (photos cannot carry the track; video sends the slideshow MP4). TikTok privacy and interaction keys are the creator\'s own choice in their browser at consent; the server refuses them from an API key.',
              },
            },
            required: ['platform'],
          },
        },
      },
      required: ['issueId', 'targets'],
    },
  },
  {
    name: 'upload_asset',
    description: 'Add media to a Work Item in one call: upload a local path or public URL (mint, upload, confirm; the file also lands in the Media library), or pass mediaIds from list_creative_media to reuse library media without uploading (linked, not copied). Exactly one of filePath, url, mediaIds. Video is measured here (MP4/MOV) unless width, height and durationSeconds are passed. Returns the stored Asset; a warning names any measurement still missing. Use record_asset for a link.',
    inputSchema: {
      type: 'object',
      properties: {
        issueId: { type: 'string', description: 'Work Item ID' },
        filePath: { type: 'string', description: 'Absolute path to a file on this machine (use this, url or mediaIds)' },
        url: { type: 'string', description: 'Public http(s) URL to fetch and upload (use this, filePath or mediaIds)' },
        mediaIds: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 35, description: 'Media library ids (from list_creative_media) to add to the Work Item instead of uploading (use this, filePath or url)' },
        type: { type: 'string', description: 'Asset type from the Workflow\'s asset_types (optional — defaults to the first one)' },
        label: { type: 'string', description: 'Human label (optional — defaults to the filename)' },
        width: { type: 'number', description: 'Pixel width (optional; measured for MP4/MOV when omitted)' },
        height: { type: 'number', description: 'Pixel height (optional; measured for MP4/MOV when omitted)' },
        durationSeconds: { type: 'number', description: 'Playback length in seconds (optional; measured for MP4/MOV when omitted)' },
      },
      required: ['issueId'],
    },
  },
  {
    name: 'list_assets',
    description: 'Every Asset on a Work Item — uploaded media with id, mediaId (the Media library row a file links to), label, contentType, dimensions and uploadStatus, and recorded links. The ids set_publish_targets.assetIds takes.',
    inputSchema: {
      type: 'object',
      properties: {
        issueId: { type: 'string', description: 'Work Item ID' },
      },
      required: ['issueId'],
    },
  },
  {
    name: 'complete_manual_publish',
    description: 'Record that a manual-lane (or hand-off) publish target was posted by hand, storing its live URL. Refused for any other automated target. Returns the target as stored — call get_post_status to verify.',
    inputSchema: {
      type: 'object',
      properties: {
        issueId: { type: 'string', description: 'Work Item ID' },
        targetId: { type: 'string', description: 'The publish target\'s id, from list_publish_targets' },
        permalink: { type: 'string', description: 'Link to the post that went out (required — the only record it did)' },
        publishedAt: { type: 'string', description: 'ISO-8601 instant it went out (optional; defaults to now)' },
      },
      required: ['issueId', 'targetId', 'permalink'],
    },
  },
  {
    name: 'retry_failed_publish_targets',
    description: 'Re-fire only the FAILED targets on a Work Item with a fresh idempotency key; published ones are untouched. Asynchronous — read get_post_status afterwards.',
    inputSchema: {
      type: 'object',
      properties: {
        issueId: { type: 'string', description: 'Work Item ID' },
      },
      required: ['issueId'],
    },
  },
  // --- Posts: the publishing pipeline in one call each ---
  {
    name: 'create_post',
    description: 'Create, schedule and submit a Post in one call: caption, media, destinations, schedule, review. Returns the confirmation table (postId, status, time, destinations) plus blockers, warnings and nextStep. Poll get_post_status after.',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', description: 'The caption that goes out' },
        title: { type: 'string', description: 'Post title (optional — defaults to the caption\'s first line). Published as the YouTube title, TikTok headline and Pinterest Pin title.' },
        media: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              path: { type: 'string', description: 'A file on this machine' },
              url: { type: 'string', description: 'A public http(s) URL' },
              mediaId: { type: 'string', description: 'A Media library file id; see list_creative_media' },
              label: { type: 'string' },
              width: { type: 'number' },
              height: { type: 'number' },
              durationSeconds: { type: 'number' },
            },
          },
          description: 'Files to attach, in order; each item has exactly one of path, url, mediaId (mediaId reuses a Media library file; see list_creative_media). Every destination inherits all of them unless it names assetIds.',
        },
        targets: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              platform: { type: 'string', description: 'facebook, instagram, youtube, tiktok, pinterest, … (from list_publish_targets)' },
              account: { type: 'string', description: 'The account\'s label or connectionId from list_publish_targets. Omit for the manual destination.' },
              format: { type: 'string', enum: ['feed', 'reel', 'story'], description: 'The surface this destination publishes to (default feed). Must be one of that platform\'s formats in list_publish_targets.' },
              captionOverride: { type: 'string', description: 'Copy for this destination alone (optional). Ignored by a story.' },
              assetIds: { type: 'array', items: { type: ['string', 'number'] }, description: 'Ordered subset of media for this destination: 0-based indexes into `media`, or asset ids. Omit to inherit all; a story keeps only the first.' },
              options: { type: 'object', additionalProperties: true, description: 'Platform options, keyed exactly as list_publish_targets reports them under that platform\'s optionKeys. Never guess a key. carouselAs (photos | video) picks how a CAROUSEL Creative with a track is sent. TikTok privacy/interaction keys are ignored: the creator picks them in their browser when consenting.' },
            },
            required: ['platform'],
          },
          description: 'Where it goes. At least one.',
        },
        scheduledFor: { type: 'string', description: 'ISO-8601 fire time (optional — defaults to the next five-minute mark the chosen destinations accept; ignored when publishOnApproval is true)' },
        publishOnApproval: { type: 'boolean', description: 'Publish as soon as approved (optional, default false). No fire time is chosen here: entering the scheduled status stamps the earliest time every destination accepts.' },
        timezone: { type: 'string', description: 'IANA zone the schedule is authored in (optional — defaults to this machine\'s)' },
        submit: { type: 'boolean', description: 'Submit for review once ready (default true). false leaves it in Draft.' },
        reviewers: { type: 'array', items: { type: 'string' }, description: 'Reviewers to assign, by name, email or user id (must hold the Reviewer role, or be an Admin)' },
        workflow: { type: 'string', description: 'Workflow slug (optional — required only when more than one Workflow publishes)' },
      },
      required: ['text', 'targets'],
    },
  },
  {
    name: 'get_post_status',
    description: 'Where a Post stands, live from the server: status, schedule, every destination\'s state/permalink/errorMessage, the gate\'s blockers and warnings, review state and nextStep. The read-back after create_post, submit_post, an approval, a scheduled publish or a retry.',
    inputSchema: {
      type: 'object',
      properties: {
        postId: { type: 'string', description: 'The Post\'s Work Item ID' },
      },
      required: ['postId'],
    },
  },
  {
    name: 'submit_post',
    description: 'Hand a Post to review: assigns the named reviewers, then takes the move the gate names (In Review on a reviewed Workflow, Scheduled on one without a review gate) if nothing blocks it. Returns the same confirmation as create_post; blockers mean nothing moved.',
    inputSchema: {
      type: 'object',
      properties: {
        postId: { type: 'string', description: 'The Post\'s Work Item ID' },
        reviewers: { type: 'array', items: { type: 'string' }, description: 'Reviewers to assign, by name, email or user id (optional)' },
      },
      required: ['postId'],
    },
  },
  {
    name: 'request_tiktok_consent',
    description: 'Get TikTok consent for Posts: returns one link where the person consents to each Post in their own browser, then waits until they have. No tool records consent; only the person can, and the backend refuses it from an API key. Omit postIds for every Post pending consent. If it returns a link, show it to the person and call again with requestId to wait. If the call is interrupted or times out, call it again with requestId instead of starting a new request. Returns each Post\'s verdict; continue with submit_post once VALID.',
    inputSchema: {
      type: 'object',
      properties: {
        postIds: { type: 'array', items: { type: 'string' }, description: 'Posts to cover, by Work Item ID or display ID (e.g. RE-80). Omit for every Post awaiting the person\'s consent in their browser.' },
        requestId: { type: 'string', description: 'Resume waiting on a request from an earlier call instead of creating one' },
        waitSeconds: { type: 'number', description: 'How long to wait for the person (default 600, max 900)' },
      },
    },
  },
  {
    name: 'list_posts',
    description: 'Posts across every publishing Workflow, newest schedule first, each with its destinations\' state, permalinks and format (shown only when not feed). Filter by status, a scheduledFor window (since/until) or platform.',
    inputSchema: {
      type: 'object',
      properties: {
        status: { type: 'string', description: 'Workflow status, e.g. SCHEDULED, PUBLISHED, FAILED (optional)' },
        since: { type: 'string', description: 'ISO-8601; only Posts scheduled at or after this (optional)' },
        until: { type: 'string', description: 'ISO-8601; only Posts scheduled at or before this (optional)' },
        platform: { type: 'string', description: 'Only Posts with a destination on this platform (optional)' },
        limit: { type: 'number', description: 'Max rows, up to 50 (optional)' },
      },
    },
  },
  {
    name: 'get_post_analytics',
    description: 'What happened to a Post after it went out: views, likes, comments and shares per destination as the platform reports them, with the series of snapshots and the totals. Instagram Reels also give hookRate (share who did not skip in the first 3 s); Instagram, Facebook and YouTube give holdRate (watch time over length) when reported. Missing is null, never 0; TikTok reports neither. Each target may carry `audience` (YouTube only today): lifetime age x gender as % of viewers and top countries by views; null when the platform withholds it for small audiences. Empty until the connection\'s post_metrics feed has read the counters (every six hours after publishing).',
    inputSchema: {
      type: 'object',
      properties: {
        postId: { type: 'string', description: 'The Post\'s Work Item ID' },
        since: { type: 'string', description: 'ISO-8601; only snapshots observed at or after this (optional)' },
      },
      required: ['postId'],
    },
  },
  {
    name: 'list_top_posts',
    description: 'The project\'s best-performing published destinations ranked by one metric (views by default; likes, comments, shares, saves, reach, impressions, hook_rate), each with its Post, account and permalink.',
    inputSchema: {
      type: 'object',
      properties: {
        metric: { type: 'string', description: 'views (default), likes, comments, shares, saves, reach, impressions or hook_rate (share who did not skip in the first 3 s; Instagram Reels only; `rate` is the 0-1 fraction, `value` is basis points)' },
        platform: { type: 'string', description: 'Only destinations on this platform (optional)' },
        since: { type: 'string', description: 'ISO-8601; only destinations read at or after this (optional)' },
        limit: { type: 'number', description: 'Rows, up to 100 (default 20)' },
      },
    },
  },
  {
    name: 'get_marketing_insights',
    description: 'What is working in marketing. Default include ["posts"]: published Posts only (totals, engagement rate by platform, format and time, best and worst posts, top Creatives, movers vs the prior window; `audience` = YouTube only: top countries plus view-weighted age/gender, null when no data; topCreatives carry byPlatform with hookRate/holdRate per platform, since a top-level rate is null when several platforms report). Add "tags" to include for byTag (90-day settled posts vs this account\'s median, with a server verdict to report as given: HOOK_LIFT when most posts report a hook rate, which only Instagram Reels do), byTagWindow and playbookEffect; brandKitId filters them. Add "channels" for "how is marketing doing overall / per channel": per-channel status (LIVE, STALE, NOT_CONNECTED, COMING_SOON, MISMATCH; `noDataYet` = connected but no complete day of data yet), the acquisition funnel (every stage and `window` share one window ending at the earliest complete day of the channels that feed the funnel, so conversions compare the same days; each channel\'s own metrics keep that channel\'s window), and per metric value, previous, changePct, noise (true = within normal variation, do not call it a trend) and target. Channels are WEB, SEARCH, SOCIAL, ADS, STORE, PRODUCT (the in-app numbers a connected product backend reports: `stages` in funnel order from first open to paid, plus metrics such as cost per trial; the funnel continues into them after store downloads). A metric with `provisional` has newest days that may still change; `smallSample` means too few users or events to call a change real. A metric with a target carries `status` (ON_TRACK = met; WATCH = close, or a rate miss too small a sample to call real; OFF_TRACK = missed by more; TOO_EARLY = no value, or a rate on fewer than 20 observations; STOPPED = a snapshot the feed stopped sending, so it is not judged; `note` says when it was last reported) and `missPct`, the shortfall as a fraction of the target (a count or money total is judged against the target prorated to the window). `basis` COHORT means each day counts the people who first opened that day, followed to now; `funnelBasis` says the in-app funnel is counted that way. A target with `readOnly` is set by the product backend (`setIn` says where) and cannot be changed here. A MISMATCH channel carries `mismatch`: the Conductor figure vs the product backend reference over the same settled days; treat the connector number as the one to trust until the gap is explained. Numbers are platform-reported and cover complete days only (see dataCompleteThrough), so they can differ from a platform UI that shows today. Pass `channel` with "channels" to also get that channel\'s series (weekly buckets: sums for counts and money, means for rates and positions; provisional = may still change) and its top 10 rows per breakdown (referrers, queries, campaigns, platforms, App Store traffic sources). Windows: 7d, 30d, 90d. For channels, 30d is read as the 28-day window, and 90d is valid only with `channel`. Read-only. Use get_post_analytics for one Post\'s series and list_top_posts for a full ranking by one metric.',
    inputSchema: {
      type: 'object',
      properties: {
        include: { type: 'array', items: { type: 'string', enum: ['posts', 'channels', 'tags'] }, description: 'Sections to return (default ["posts"], the original output; "tags" adds the tag sections to the posts)' },
        window: { type: 'string', enum: ['7d', '30d', '90d'], description: 'How far back to look (default 30d). Channels: 30d means 28 days; 90d only with `channel`' },
        platform: { type: 'string', description: 'Restrict posts to one platform, from the project\'s connected platforms (optional; needs "posts"); also applies to byTag, playbookEffect and topCreatives' },
        brandKitId: { type: 'string', description: 'Count only destinations published from Creatives on this Brand Kit in byTag, playbookEffect and topCreatives (optional; the default kit is addressed by its own id; needs "posts")' },
        channel: { type: 'string', enum: ['WEB', 'SEARCH', 'SOCIAL', 'ADS', 'STORE', 'PRODUCT'], description: 'With "channels": add this channel\'s series and breakdown tables (optional)' },
      },
    },
  },
  {
    name: 'get_budget_pacing',
    description: 'Paid spend against the month\'s budget cap, per paid channel (any channel with a spend metric; Apple Ads is one). Returns the cap (null when none is set: then there is no pace), settled month-to-date spend (provisionalSpend is kept apart and never counted), pacePct against a straight-line expectation (1.0 = on pace), projected month-end spend, the last 7 days, and per channel: compliance (spend with no active stop rule is non-compliant), each stop rule with its observed value and state (TRIPPED, BELOW_MIN_SAMPLE, NO_DATA, OK), and marginal cost per install (last 7 settled days vs the prior 7 vs month-to-date; cpiNote "no installs" when a window has none). Read-only. Conductor only proposes and records: a tripped rule is a prompt for a human to change the bid or budget in the ad platform (or Rexipe\'s gated tool). Set the cap with set_marketing_budget and rules with set_stop_rule.',
    inputSchema: {
      type: 'object',
      properties: {
        month: { type: 'string', description: 'YYYY-MM, UTC (default: the current month)' },
      },
    },
  },
  {
    name: 'set_marketing_budget',
    description: 'Set or replace the paid budget cap for a month (idempotent per month). capAmount must be above 0; to have no cap, set none. Spend is summed as the ad platform reports it, so give the cap in that account\'s currency. Records the cap only; it does not change any ad platform. Requires the Editor role (or Admin). Verify with get_budget_pacing.',
    inputSchema: {
      type: 'object',
      properties: {
        month: { type: 'string', description: 'YYYY-MM, UTC' },
        capAmount: { type: 'number', description: 'The month\'s cap, above 0' },
        currency: { type: 'string', description: 'Three-letter code (default USD)' },
      },
      required: ['month', 'capAmount'],
    },
  },
  {
    name: 'set_stop_rule',
    description: 'Add a stop rule for a paid channel: it trips when `metric` is above (GT) or below (LT) `threshold` over the last `windowDays` settled days, once the window holds at least `minSample` taps. A rule below its minSample never trips, so set one for any rate or cost per install. A paid channel with spend needs at least one active rule or get_budget_pacing flags it non-compliant. Rates are fractions (0.05 = 5%). scope narrows it to one campaign or keyword by id. Conductor only evaluates and records: a tripped rule is a prompt for a human to change the bid or budget in the ad platform (or Rexipe\'s gated tool), never an action taken here. Requires the Editor role (or Admin). Verify with get_budget_pacing; remove with remove_stop_rule.',
    inputSchema: {
      type: 'object',
      properties: {
        channel: { type: 'string', description: 'The channel, e.g. ADS' },
        metric: { type: 'string', enum: ['cost_per_install', 'spend', 'installs', 'taps', 'tap_through_rate', 'install_rate'], description: 'What to watch. tap_through_rate = taps / impressions; install_rate = installs / taps' },
        comparator: { type: 'string', enum: ['GT', 'LT'], description: 'GT trips above the threshold, LT below' },
        threshold: { type: 'number', description: 'In the metric\'s own unit, 0 or more' },
        minSample: { type: 'number', description: 'Taps the window must hold before the rule can trip (default 0 = none)' },
        windowDays: { type: 'number', description: 'Settled days to read, 1 to 90 (default 7)' },
        scope: { type: 'string', description: 'channel (default), campaign:<id> or keyword:<id>' },
        note: { type: 'string', description: 'What a human should consider when it trips (optional)' },
      },
      required: ['channel', 'metric', 'comparator', 'threshold'],
    },
  },
  {
    name: 'remove_stop_rule',
    description: 'Remove a stop rule by id (it stays on record but stops being evaluated). Removing the last active rule of a paid channel makes it non-compliant again. Requires the Editor role (or Admin). Find ruleId in get_budget_pacing (channels[].rules); verify there afterwards.',
    inputSchema: {
      type: 'object',
      properties: { ruleId: { type: 'string', description: 'The rule id from get_budget_pacing or set_stop_rule' } },
      required: ['ruleId'],
    },
  },
  {
    name: 'get_marketing_definitions',
    description: 'What each marketing metric counts: per metric (metricRef CHANNEL.key) its source report or field, numerator and denominator, source type (ALL or one App Store traffic source), what it excludes and the time zone of its days. Check it before comparing a metric with a benchmark or another source: two figures compare only when numerator, denominator and source type match. Read-only. Use get_marketing_report or get_marketing_insights for the numbers.',
    inputSchema: {
      type: 'object',
      properties: {
        channel: { type: 'string', enum: ['WEB', 'SEARCH', 'SOCIAL', 'ADS', 'STORE', 'PRODUCT'], description: 'Only this channel\'s metrics (default all)' },
      },
    },
  },
  {
    name: 'get_marketing_report',
    description: 'The whole-funnel marketing report in one payload: sources, headline, acquisition (organic search net of Apple Ads over the same settled days, see derivation), funnel, store downloads of record, scorecard, keywords (with cost per activated install, week-2 retained install and trial), payback (cohort proceeds over spend per paid channel, 12-month horizon), exclusions (likely App Review installs), asoKeywords (organic rank and popularity, best 20), email, shares and link_family acquisition rows, a verification tally, adsCoverage, ads, benchmarks (judged only against a metric with the same definition), changes (dueForReview with all fields; open and reviewedInWindow listed briefly, soonest due 25, read one in full with get_work_item by its id) with changeMarkers, and definitions for every metric. A figure the source did not send is absent or null, never 0. Percent values are fractions. Read-only. Use get_marketing_insights for per-Post performance; set_marketing_benchmark to record an industry benchmark.',
    inputSchema: {
      type: 'object',
      properties: {
        window: { type: 'string', description: 'Report window: "7d", "28d" (default) or a fixed range "YYYY-MM-DD..YYYY-MM-DD" (at most 92 days, ending yesterday or earlier), e.g. to check a past window against platform numbers' },
      },
    },
  },
  {
    name: 'set_marketing_benchmark',
    description: 'Record or replace the industry benchmark for one metric. The value must come from a source you read in this session, never from memory: sourceUrl (the page) and checkedOn (the day you read it) are required. metricRef is CHANNEL.metric (e.g. STORE.conversion_rate) or PRODUCT.<key>. A count or currency total (downloads, spend) is stated per 28 days and prorated to the report window; a rate or ratio is compared as stated. Say what it measures with numerator, denominator and sourceType: a benchmark is judged only against a metric with the same definition, and one without them shows as "definition missing". Each call replaces the whole benchmark, so repeat the definition when you update the value. Requires the Editor role (or Admin). Verify with get_marketing_report (benchmarks).',
    inputSchema: {
      type: 'object',
      properties: {
        metricRef: { type: 'string', description: '{source.channel}.{key} of a scorecard row (e.g. STORE.conversion_rate) or PRODUCT.{key}' },
        label: { type: 'string', description: 'Display name (optional)' },
        value: { type: 'number', description: 'The benchmark in the metric\'s own unit (a rate is a fraction: 0.03 = 3%); for a count or currency total, the figure per 28 days' },
        rangeText: { type: 'string', description: 'The published range the value summarises, e.g. "2-4%" (optional)' },
        segment: { type: 'string', description: 'What it covers: category, store, country, model (optional)' },
        sourceName: { type: 'string', description: 'Who published it' },
        sourceUrl: { type: 'string', description: 'http(s) URL of the page you read' },
        checkedOn: { type: 'string', description: 'YYYY-MM-DD, the day you read the source (not in the future)' },
        notes: { type: 'string', description: 'Caveats (optional)' },
        numerator: { type: 'string', description: 'What the benchmark counts (optional): impressions, unique_impressions, page_views, unique_page_views, first_time_downloads, redownloads, total_downloads, downloads_of_record, tap_installs, tap_new_downloads, view_through_installs, taps, spend, visitors, sessions, pageviews, conversion_sessions, conversion_events, clicks, followers, posts, likes, channel_views, website_clicks, rating_count, rating_avg, position, engaged_accounts, or product:<key> for an in-app metric. AppFollow example: total_downloads' },
        denominator: { type: 'string', description: 'What the numerator is divided by (optional; same names as numerator; omit for a count; needs numerator). AppFollow example: unique_impressions' },
        sourceType: { type: 'string', description: 'The traffic source it covers (optional; needs numerator): ALL (default), APP_STORE_SEARCH, APP_STORE_BROWSE, APP_REFERRER, WEB_REFERRER, APP_CLIP, INSTITUTIONAL_PURCHASE or OTHER. AppFollow example: APP_STORE_SEARCH' },
      },
      required: ['metricRef', 'value', 'sourceName', 'sourceUrl', 'checkedOn'],
    },
  },
  {
    name: 'delete_marketing_benchmark',
    description: 'Remove the stored benchmark for a metric (idempotent). Requires the Editor role (or Admin). Verify with get_marketing_report (benchmarks).',
    inputSchema: {
      type: 'object',
      properties: { metricRef: { type: 'string', description: 'CHANNEL.metric or PRODUCT.<key>' } },
      required: ['metricRef'],
    },
  },
  {
    name: 'get_verification_ledger',
    description: 'Which marketing numbers to trust: per metric (CHANNEL.key) Conductor\'s value, the product backend\'s value over the settled days both have, the latest direct platform read and a verdict. BOTH: every second source agrees. CONNECTOR: trust the connector (a read agrees with it, or only the backend disagrees). BACKEND: backend and read agree, the connector does not. PLATFORM: the read disagrees with every other source. UNCHECKED: no second source, never verified. `mismatch` means a second source disagrees; `stale` means the read is over 7 days old; `over` is set when a row covers other days than the window. Cite a number only when its verdict is not UNCHECKED and it has no mismatch. Read-only. Each read shows its `id`. Use record_platform_read to log a direct read and retract_platform_read to retract a wrong one.',
    inputSchema: {
      type: 'object',
      properties: {
        window: { type: 'string', description: '7d, 28d (default), 90d, or a range of whole days YYYY-MM-DD..YYYY-MM-DD ending yesterday or earlier (at most 92 days)' },
        channel: { type: 'string', enum: ['WEB', 'SEARCH', 'SOCIAL', 'ADS', 'STORE', 'PRODUCT'], description: 'Only this channel\'s rows (default all)' },
        onlyProblems: { type: 'boolean', description: 'Only rows that are UNCHECKED, have a mismatch or have a stale read (default false)' },
      },
    },
  },
  {
    name: 'record_platform_read',
    description: 'Log a direct read: what the platform\'s own UI or API shows for one metric over an exact day range. Look at the platform for that range; never copy Conductor\'s number. from and to are whole days, to yesterday or earlier, at most 92 days apart (a level such as followers is read on `to`; unique visitors need a range of 7, 28 or 90 days). A newer read supersedes this one; a wrong read can be retracted with retract_platform_read. Only read a platform the workspace\'s product actually uses for that metric (a retired platform reads 0, not the truth). Returns the metric\'s row with its verdict. Requires the Editor role (or Admin). Always call get_verification_ledger after to verify.',
    inputSchema: {
      type: 'object',
      properties: {
        channel: { type: 'string', enum: ['WEB', 'SEARCH', 'SOCIAL', 'ADS', 'STORE', 'PRODUCT'], description: 'The channel the metric belongs to' },
        metric: { type: 'string', description: 'Metric key within the channel, e.g. installs (ADS), clicks (SEARCH), downloads (STORE); a sum, a level or visitors, not a ratio' },
        from: { type: 'string', description: 'First day the platform figure covers, YYYY-MM-DD' },
        to: { type: 'string', description: 'Last day the platform figure covers, YYYY-MM-DD (yesterday or earlier)' },
        value: { type: 'number', description: 'The platform\'s figure for those days (zero or more)' },
        sourceName: { type: 'string', description: 'Where you read it, e.g. Apple Ads console or Search Console UI' },
        note: { type: 'string', description: 'Caveats, e.g. the filter or time zone the platform used (optional)' },
      },
      required: ['channel', 'metric', 'from', 'to', 'value', 'sourceName'],
    },
  },
  {
    name: 'retract_platform_read',
    description: 'Retract a wrong direct platform read (for example one taken from a platform the product no longer uses, which reads a dead 0). The read stays in the history but stops counting: the previous read of that metric (if any) applies, otherwise the metric has no platform read. One-way and idempotent (retracting again changes nothing). Get the read id from get_verification_ledger (read.id). Requires the Editor role (or Admin). Verify with get_verification_ledger.',
    inputSchema: {
      type: 'object',
      properties: {
        readId: { type: 'string', description: 'The read\'s id, from get_verification_ledger (read.id)' },
        reason: { type: 'string', description: 'Why the read is wrong (required, at most 500 characters)' },
      },
      required: ['readId', 'reason'],
    },
  },
  {
    name: 'propose_marketing_change',
    description: 'Propose one marketing change, backed by exactly two signals on two different metrics, as a PLANNED change with a review date. It refuses a signal whose metric get_verification_ledger does not verify (UNCHECKED, a MISMATCH or no row; it names the metric and verdict), a value that is not the ledger\'s figure for that window, and more than 3 a week per workspace (ISO week, UTC). A human approves every change: it stays PLANNED and moving it to LIVE is a human step this tool cannot take. It changes nothing on an ad platform. Requires the Editor role (or Admin). Verify with get_work_item (workItemId) or get_marketing_report (changes).',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Short name of the change (at most 255 characters)' },
        type: { type: 'string', description: 'A type of the workspace\'s MARKETING_CHANGES workflow (LISTING, ADS, PRICING, PRODUCT, CONTENT, BASELINE or OTHER by default)' },
        hypothesis: { type: 'string', description: 'What to change and what you expect it to do' },
        reviewOn: { type: 'string', description: 'YYYY-MM-DD, the day to review the result; after today' },
        signals: {
          type: 'array',
          minItems: 2,
          maxItems: 2,
          description: 'The evidence: two figures on two different metrics, each verified by the ledger for its window',
          items: {
            type: 'object',
            properties: {
              metricRef: { type: 'string', description: 'CHANNEL.metric as in get_verification_ledger, e.g. ADS.installs' },
              window: { type: 'string', description: '7d, 28d, 90d or YYYY-MM-DD..YYYY-MM-DD: the window the figure is for' },
              value: { type: 'number', description: 'The ledger\'s figure for that metric over that window' },
              note: { type: 'string', description: 'What the figure shows (optional)' },
            },
            required: ['metricRef', 'window', 'value'],
          },
        },
        runId: { type: 'string', description: 'The workflow run making the proposal (optional)' },
      },
      required: ['title', 'type', 'hypothesis', 'reviewOn', 'signals'],
    },
  },
  {
    name: 'install_weekly_growth_workflow',
    description: 'Install the "Weekly growth review" workflow from Conductor\'s template: every Monday 07:30 UTC a Claude Code step reads the report, the verification ledger and the budget, and proposes at most 3 changes with propose_marketing_change. It is created disabled, so nothing runs until a person enables it, and its Claude Code step needs a runtime target. Safe to repeat: an existing workflow with that name is returned unchanged. Requires the Admin role. Verify with get_workflow (workflowId).',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'get_growth_signals',
    description: 'Growth signals from public data: seasonal moments with their surfaces and overdue warnings, the weekly ratings program (our app and each competitor: latest and previous snapshot, weeklyGrowth = rating-count change, null until two snapshots), recent reviews, what changed on competitor listings, and App Store keyword positions. Read-only. Change the inputs with set_marketing_moment, link_moment_change, add_competitor, remove_competitor and set_tracked_keywords.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'set_marketing_moment',
    description: 'Record or replace a dated moment (for example Thanksgiving, 2026-11-26) and the surfaces that must change for it, each with a due date. A surface past its due date with no linked change shows a warning. surfaces is the whole list: a surface kept by name keeps its linked change, one left out is removed. Requires the Editor role (or Admin). Verify with get_growth_signals (moments).',
    inputSchema: {
      type: 'object',
      properties: {
        key: { type: 'string', description: 'Stable id: lower-case letters, digits, hyphens, underscores (e.g. thanksgiving-2026)' },
        name: { type: 'string', description: 'Display name' },
        date: { type: 'string', description: 'YYYY-MM-DD, the day of the moment' },
        leadDays: { type: 'integer', description: 'Days ahead the moment counts as upcoming (default 21)' },
        surfaces: {
          type: 'array',
          description: 'Where a change is needed and by when',
          items: {
            type: 'object',
            properties: {
              surface: { type: 'string', description: 'e.g. App Store promotional text, TikTok post, Email' },
              dueOn: { type: 'string', description: 'YYYY-MM-DD, the day the change must be recorded by' },
            },
            required: ['surface', 'dueOn'],
          },
        },
      },
      required: ['key', 'name', 'date', 'surfaces'],
    },
  },
  {
    name: 'link_moment_change',
    description: 'Record the marketing change (a MARKETING_CHANGES Work Item of this project) that handled a moment surface, which clears its warning. A Work Item of another project or workflow is refused. Requires the Editor role (or Admin). Verify with get_growth_signals (moments).',
    inputSchema: {
      type: 'object',
      properties: {
        key: { type: 'string', description: 'The moment key' },
        surfaceId: { type: 'string', description: 'The surface id from get_growth_signals' },
        workItemId: { type: 'string', description: 'The change Work Item: its id or display id (e.g. RE-12)' },
      },
      required: ['key', 'surfaceId', 'workItemId'],
    },
  },
  {
    name: 'add_competitor',
    description: 'Watch a competitor app: each week its public App Store listing, rating count, reviews and keyword positions are recorded. Idempotent per appId (re-adding updates the name and country). Requires the Editor role (or Admin). Verify with get_growth_signals (ratings.competitors); data appears after the next weekly run.',
    inputSchema: {
      type: 'object',
      properties: {
        appId: { type: 'string', description: 'Numeric App Store id, digits only' },
        name: { type: 'string', description: 'Display name' },
        country: { type: 'string', description: 'Two-letter App Store country (default: our app\'s)' },
      },
      required: ['appId', 'name'],
    },
  },
  {
    name: 'remove_competitor',
    description: 'Stop watching a competitor app (idempotent); its stored history is kept. Requires the Editor role (or Admin). Verify with get_growth_signals (ratings.competitors).',
    inputSchema: {
      type: 'object',
      properties: { appId: { type: 'string', description: 'Numeric App Store id' } },
      required: ['appId'],
    },
  },
  {
    name: 'set_tracked_keywords',
    description: 'Replace the App Store keywords whose search position is recorded weekly for our app and each competitor (at most 25; an empty list clears it). Used only while the product feed has no aso:<keyword> rows; otherwise those keywords are tracked. Requires the Editor role (or Admin). Verify with get_growth_signals (trackedKeywords, keywordPresence).',
    inputSchema: {
      type: 'object',
      properties: {
        keywords: { type: 'array', items: { type: 'string' }, description: 'The full list of keywords' },
        country: { type: 'string', description: 'Two-letter App Store country to search in (default: our app\'s)' },
      },
      required: ['keywords'],
    },
  },
  {
    name: 'get_ai_visibility',
    description: 'Whether AI assistants name the brand when asked a fixed set of questions, checked weekly: per question and assistant the latest answer (named or not, list rank, excerpt) and a weekly trend. An assistant the workspace has no provider key for is listed under skipped and has no readings; it is never shown as not named. Read-only. Change the questions with set_ai_questions.',
    inputSchema: {
      type: 'object',
      properties: {
        weeks: { type: 'integer', description: 'ISO weeks back to read, 1-52 (default 8)' },
      },
    },
  },
  {
    name: 'set_ai_questions',
    description: 'Replace the questions put to the AI assistants each week (at most 20; an empty list switches all off; dropped questions keep their history), and optionally the brand terms that count as naming the brand (default: the workspace name; an empty list goes back to it). Requires the Editor role (or Admin). Verify with get_ai_visibility.',
    inputSchema: {
      type: 'object',
      properties: {
        questions: { type: 'array', items: { type: 'string' }, description: 'The full list of questions, e.g. "best app to save recipes from TikTok"' },
        brandTerms: { type: 'array', items: { type: 'string' }, description: 'Words that count as naming the brand, whole word in any case with an optional plural s (omit to leave unchanged)' },
      },
      required: ['questions'],
    },
  },
  {
    name: 'run_ai_visibility_check',
    description: 'Run this week\'s AI-assistant checks now instead of waiting for Monday. Spends the workspace\'s own AI provider keys (at most 20 calls a week) and needs the Admin role. Safe to repeat: a question and assistant already read this week is not asked again. Returns what was recorded, skipped (no credential, weekly limit) and failed. Call get_ai_visibility after to read the results.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'create_switchback_test',
    description: 'Declare a weekly on/off test of one Apple Ads keyword to see whether paid adds installs or only relabels organic ones. Give weeks, or startWeek (a Monday) with weekCount (2-12, alternating, first week ON). The rule and minimum n are fixed up front (defaults: total installs up by at least 1 a week, organic down by at most 20%, 20 search downloads). Creates a draft; call start_switchback_test to freeze it. A person switches the keyword in the ad platform or through Rexipe\'s gated tool; Conductor never does. Requires the Editor role (or Admin). Verify with get_switchback_test.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'A label for the test' },
        keywordId: { type: 'string', description: 'The Apple Ads keyword id' },
        keywordText: { type: 'string', description: 'The keyword text' },
        weeks: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              weekStart: { type: 'string', description: 'A Monday, yyyy-MM-dd (UTC)' },
              on: { type: 'boolean', description: 'true = keyword on that week, false = off' },
            },
            required: ['weekStart', 'on'],
          },
          description: 'Consecutive Mondays with at least one on and one off week (omit when using startWeek and weekCount)',
        },
        startWeek: { type: 'string', description: 'First Monday, yyyy-MM-dd; use with weekCount instead of weeks' },
        weekCount: { type: 'integer', description: 'How many weeks, 2-12; used with startWeek' },
        minN: { type: 'integer', description: 'Fewest first-time search downloads across all weeks a verdict may rest on (default 20)' },
        minLift: { type: 'number', description: 'Extra total first-time installs a week paid must add (default 1)' },
        maxCannibalisationPct: { type: 'number', description: 'Most the on-week organic mean may fall, in percent (default 20)' },
      },
      required: ['name', 'keywordId', 'keywordText'],
    },
  },
  {
    name: 'start_switchback_test',
    description: 'Start a drafted switchback test: from now its weeks and rule cannot change (edits are refused). The first week must not have begun. The test then settles itself once its last week has ended and the daily data is settled, recording the verdict as a reviewed change; no polling needed. Requires the Editor role (or Admin). Verify with get_switchback_test, which also says which state the keyword should be in this week.',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string', description: 'The test id' } },
      required: ['id'],
    },
  },
  {
    name: 'get_switchback_test',
    description: 'One switchback test: its plan, the rule, which state (ON, OFF or not running) the keyword should be in this week, what it is waiting for when its last week has ended but data is not settled, and once settled the verdict, per-week figures, n reached and the change Work Item that records it. Read-only.',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string', description: 'The test id' } },
      required: ['id'],
    },
  },
  {
    name: 'list_switchback_tests',
    description: 'The workspace\'s switchback tests, newest first, with status, this week\'s state and any verdict. Read-only. Read one with get_switchback_test.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'import_marketing_changes',
    description: 'Import a marketing change log from a local JSONL file (one record per line: id, date, type, title, status, changed, evidence[], hypothesis, baseline, control, live_since, review_on, outcome, verdict, lesson, stop_rules, stop_rules_note) as Changes on the MARKETING_CHANGES workflow, each in the status its record has. Reference records are skipped; an unknown status or verdict refuses that record and names it, never guessed. A bad line stops everything before anything is sent. Safe to run again: a record already imported (same source and id) is left alone. Requires the Editor role (or Admin). Verify with get_marketing_report (changes).',
    inputSchema: {
      type: 'object',
      properties: {
        filePath: { type: 'string', description: 'Absolute path to the .jsonl file on this machine' },
        source: { type: 'string', description: 'Names the log the records come from (default "rexipe"); a record id is unique within its source' },
      },
      required: ['filePath'],
    },
  },
  {
    name: 'get_creator_results',
    description: 'What one creator (a Work Item on the CREATORS workflow) has produced: its posts with views, the downloads of its campaign links, and the redemptions of its offer code over a window of settled days (default the 28 days ending yesterday). An unknown figure is null with a note (Apple omits links under its reporting threshold; the product backend may not send redemptions), never 0. Read-only. Fill in the creator\'s fields with update_work_item.',
    inputSchema: {
      type: 'object',
      properties: {
        creatorId: { type: 'string', description: 'The creator Work Item: its id or display id (e.g. RE-12)' },
        from: { type: 'string', description: 'First day, YYYY-MM-DD (default 27 days before to)' },
        to: { type: 'string', description: 'Last day, YYYY-MM-DD, yesterday or earlier (default yesterday); at most 92 days from from' },
      },
      required: ['creatorId'],
    },
  },
  {
    name: 'create_tracked_link',
    description: 'Create an App Store campaign link (pt/ct) for a bio, creator, email or any other place, and return its url. Every new Post already gets one automatically, so use this for the rest. token is the ct (lowercase letters, digits, dashes, at most 40); family groups tokens so their downloads add up past Apple\'s reporting threshold (about 5 per token). One kind per family. Needs an App Store Connect connection with its provider token set. Requires the Editor role (or Admin). Verify with list_tracked_links.',
    inputSchema: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['POST', 'BIO', 'CREATOR', 'EMAIL', 'OTHER'], description: 'What the link is for. POST needs workItemId' },
        family: { type: 'string', description: 'The group the token rolls up into, e.g. creators (lowercase letters, digits, dashes, at most 64)' },
        token: { type: 'string', description: 'The campaign token (ct)' },
        label: { type: 'string', description: 'What the link is for, at most 200 characters (optional)' },
        workItemId: { type: 'string', description: 'The Work Item it belongs to, e.g. the creator (optional; required for POST)' },
      },
      required: ['kind', 'family', 'token'],
    },
  },
  {
    name: 'list_tracked_links',
    description: 'List tracked App Store links, newest first, with their urls. withPerformance adds per family: tokens, first-time downloads over the last 28 settled days and, for Post links, views. A family Apple reported nothing for has downloads null and belowThreshold true ("below Apple\'s reporting threshold"), which is not 0. Read-only. Create more with create_tracked_link; a Post\'s own link is also in get_post_status.',
    inputSchema: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['POST', 'BIO', 'CREATOR', 'EMAIL', 'OTHER'], description: 'Only this kind (optional)' },
        workItemId: { type: 'string', description: 'Only the links of this Work Item (optional)' },
        withPerformance: { type: 'boolean', description: 'Add downloads and views per family (default false)' },
      },
    },
  },
  {
    name: 'tag_message',
    description: 'Tag a target with the message it makes (a short tag such as save-from-tiktok): an Apple Ads keyword, a custom product page, a Post, a creative or a paywall headline. list_promises then joins the message to installs, intent picks, trial rate and D7. A target carries one message: tagging it again moves it and replaces its label. targetRef is the keyword id, product page id, Post id or creative id, or the headline text for a paywall headline. Requires the Editor role (or Admin). Verify with list_promises.',
    inputSchema: {
      type: 'object',
      properties: {
        message: { type: 'string', description: 'The message, at most 120 characters (stored lower-case). Match the product feed\'s message:<tag> value to see outcomes' },
        targetKind: { type: 'string', enum: ['CREATIVE', 'PRODUCT_PAGE', 'KEYWORD', 'PAYWALL_HEADLINE', 'POST'], description: 'What is being tagged' },
        targetRef: { type: 'string', description: 'The target\'s id, or the headline text for PAYWALL_HEADLINE' },
        label: { type: 'string', description: 'A human name for the target, at most 200 characters (optional)' },
      },
      required: ['message', 'targetKind', 'targetRef'],
    },
  },
  {
    name: 'untag_message',
    description: 'Remove the message from a target. Safe to repeat: untagging a target with no tag changes nothing. Requires the Editor role (or Admin). Verify with list_promises.',
    inputSchema: {
      type: 'object',
      properties: {
        targetKind: { type: 'string', enum: ['CREATIVE', 'PRODUCT_PAGE', 'KEYWORD', 'PAYWALL_HEADLINE', 'POST'], description: 'What was tagged' },
        targetRef: { type: 'string', description: 'The id (or headline text) the tag was made with' },
      },
      required: ['targetKind', 'targetRef'],
    },
  },
  {
    name: 'list_promises',
    description: 'The promise ledger: per message, the tagged targets by kind, installs (Apple Ads tap installs of tagged keywords and product pages plus first-time downloads of tagged Posts\' links), intent mix, trial rate and D7, each rate with its 95% range and n, flagged "small sample" under n=20. A figure with no data is null, never 0. Default window: the last 28 settled days. Read-only. Tag targets with tag_message.',
    inputSchema: {
      type: 'object',
      properties: {
        from: { type: 'string', description: 'First day, YYYY-MM-DD (default 27 days before to)' },
        to: { type: 'string', description: 'Last day, YYYY-MM-DD (default the latest settled day)' },
      },
    },
  },
  {
    name: 'submit_review',
    description: 'Record a review verdict on a Post as this API key\'s user, who must be an assigned member holding the Reviewer role (or an Admin). Approving on a reviewed Workflow schedules it in the same call. TikTok consent is a human step the person does in their own browser (request_tiktok_consent hands them the link), not this tool. Returns the confirmation table.',
    inputSchema: {
      type: 'object',
      properties: {
        postId: { type: 'string', description: 'The Post\'s Work Item ID' },
        verdict: { type: 'string', enum: ['approve', 'request_changes'], description: 'The verdict' },
        summary: { type: 'string', description: 'Review notes (optional)' },
      },
      required: ['postId', 'verdict'],
    },
  },
  // --- Creatives: Brand Kit + Creative library + local rendering ---
  {
    name: 'get_brand_kit',
    description: "Read a workspace Brand Kit: colour tokens, font, logo/wordmark/badge URLs, CTA claim, copy rules, approved lines, enabled placements, and the Knowledge page path holding its prose context. Omit kitId for the project's default kit; when the project has several kits, that response also carries `otherKits` ([{id, name, configured, hasSlideshowStyle}], every kit except the one returned) so you can offer a choice — pass the chosen kit's id as `brandKitId` on preview_creative_draft / create_creative. Carries `slideshowStyle` (null when unset). Also carries `configured: false` plus a `nextStep` when the kit looks unset — check this before writing a Creative against it.",
    inputSchema: {
      type: 'object',
      properties: {
        kitId: { type: 'string', description: "Brand Kit id (optional — omit for the project's default kit)" },
      },
    },
  },
  {
    name: 'update_brand_kit',
    description: "Patch a workspace Brand Kit's name, tokens, font, CTA claim, copy rules, approved lines, enabled placements, Knowledge page path or slideshow style. Every field is set-replace and optional — omit to leave it unchanged — except tokens, which merges onto the kit's existing set (only the keys given change). A 422 names the failing field. Call get_brand_kit after to verify.",
    inputSchema: {
      type: 'object',
      properties: {
        kitId: { type: 'string', description: "Brand Kit id (optional — omit for the project's default kit)" },
        name: { type: 'string', description: 'Kit display name (optional)' },
        fontFamily: { type: 'string', description: 'Font family name (optional)' },
        fontUrl: { type: 'string', description: 'URL the renderer loads the font from (optional)' },
        tokens: {
          type: 'object',
          additionalProperties: { type: 'string' },
          description: 'CSS custom properties the renderer maps to (e.g. accent, accent2, darkBg, darkInk, lightBg, lightCard, ink, ink2), each a #RRGGBB hex colour. Only the keys given here change — every other existing token is kept (optional).',
        },
        ctaClaim: { type: 'string', description: 'The call-to-action line rendered on a Creative (optional)' },
        accentPhraseRequired: { type: 'boolean', description: 'Whether a Creative headline must mark exactly one *accent phrase* (optional)' },
        copyRules: {
          type: 'array',
          description: "Replaces the whole list of brand copy rules (optional). Each is enforced against every field it names on every Creative write.",
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              pattern: { type: 'string', description: 'Regex tested against the field text' },
              flags: { type: 'string', description: 'Any of "i" (case-insensitive), "m" (multiline) — optional' },
              message: { type: 'string', description: 'Shown verbatim when the rule fails' },
              fields: { type: 'array', items: { type: 'string', enum: ['headline', 'body', 'caption'] } },
              exceptPattern: { type: 'string', description: 'Matches stripped from the text before pattern is tested (optional)' },
            },
            required: ['id', 'pattern', 'message', 'fields'],
          },
        },
        approvedLines: { type: 'array', items: { type: 'string' }, description: 'Replaces the whole list of pre-cleared verbatim lines (optional). Mutually exclusive with addApprovedLines.' },
        addApprovedLines: { type: 'array', items: { type: 'string' }, description: 'Appends to the existing approved lines instead of replacing them (optional). Mutually exclusive with approvedLines.' },
        enabledPlacements: { type: 'array', items: { type: 'string' }, description: 'Placement keys (from the creative registry) this kit exports by default (optional)' },
        knowledgePagePath: { type: 'string', description: "Wiki page path holding this brand's prose context (optional)" },
        slideshowStyle: { type: ['object', 'null'], description: "Same fields as compose_slideshow's style; null clears" },
      },
    },
  },
  {
    name: 'create_brand_kit',
    description: "Create an additional Brand Kit (never the default). copyFrom (a kit id) carries over its voice, tokens and font; fields passed here win. Images are not copied: add them with upload_brand_image. Call get_brand_kit after to verify.",
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Kit display name' },
        slug: { type: 'string', description: 'URL-safe id: lowercase a-z, 0-9 and hyphens, 1-64 characters (optional; omit to derive it from the name)' },
        copyFrom: { type: 'string', description: 'Brand Kit id to copy the voice, tokens and font from (optional)' },
        slideshowStyle: { type: ['object', 'null'], description: "Same fields as compose_slideshow's style; null means no slideshow style" },
        tokens: { type: 'object', additionalProperties: { type: 'string' }, description: 'CSS colour tokens, #RRGGBB (optional)' },
        fontFamily: { type: 'string' },
        fontUrl: { type: 'string' },
        ctaClaim: { type: 'string' },
        accentPhraseRequired: { type: 'boolean' },
        copyRules: { type: 'array', items: { type: 'object' }, description: 'Same shape as update_brand_kit copyRules (optional)' },
        approvedLines: { type: 'array', items: { type: 'string' } },
        enabledPlacements: { type: 'array', items: { type: 'string' } },
        knowledgePagePath: { type: 'string' },
      },
      required: ['name'],
    },
  },
  {
    name: 'upload_brand_image',
    description: "Upload a workspace's logo mark, wordmark or badge into a Brand Kit image slot from a local file or a public URL (mint, PUT, confirm in one call). wordmark_light is light-coloured lettering, for a dark frame; wordmark_dark is dark lettering, for a light frame. Call get_brand_kit after to verify.",
    inputSchema: {
      type: 'object',
      properties: {
        kitId: { type: 'string', description: "Brand Kit id (optional — omit for the project's default kit)" },
        slot: {
          type: 'string',
          enum: ['mark', 'wordmark_dark', 'wordmark_light', 'badge'],
          description: 'mark: standalone logomark. wordmark_dark: dark lettering, for light frames. wordmark_light: light lettering, for dark frames. badge: a compact combined lockup.',
        },
        filePath: { type: 'string', description: 'A file on this machine (use this or url)' },
        url: { type: 'string', description: 'A public http(s) URL (use this or filePath)' },
      },
      required: ['slot'],
    },
  },
  {
    name: 'list_creative_media',
    description: "The project's media library (photos, videos, audio) — id, label, kind, dimensions/duration, checked/blocked review state (with reason), provenance, how many posts and creatives use it (postCount, creativeCount) and a URL to look at it. For music call with kind AUDIO and reuse a track before uploading another. Call before upload_creative_media to reuse existing, already-checked media instead of uploading a duplicate; add it to a Post with upload_asset({mediaIds}).",
    inputSchema: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['IMAGE', 'VIDEO', 'AUDIO'], description: 'Filter to one kind (optional — omit for every kind)' },
        includeBlocked: { type: 'boolean', description: 'Include media a human has marked blocked (optional, default false)' },
        labelPrefix: { type: 'string', description: 'Only media whose label starts with this, case-insensitive (optional) — finds an uploaded set without paging the whole library' },
      },
    },
  },
  {
    name: 'list_creatives',
    description: "List the project's Creatives (photo + headline + layout), newest display number first, lettered variants grouped together. Filter by state or brandKitId.",
    inputSchema: {
      type: 'object',
      properties: {
        state: { type: 'string', enum: ['DRAFT', 'READY', 'ARCHIVED'], description: 'Filter by state (optional)' },
        brandKitId: { type: 'string', description: 'Filter to Creatives on one Brand Kit (optional)' },
      },
    },
  },
  {
    name: 'delete_media',
    description: "Permanently delete a Media item from the library, and its stored file, only when nothing links to it. Refused (naming the Creatives and Posts) while any Creative or Post uses it; remove it there first. Never delete unless the person asked. Verified after.",
    inputSchema: {
      type: 'object',
      properties: {
        mediaId: { type: 'string', description: 'Media library id, from list_creative_media' },
      },
      required: ['mediaId'],
    },
  },
  {
    name: 'delete_creative',
    description: "Permanently delete a Creative with its renders, frames and experiments. Never deletes the Media it used. Refused while any of its renders is on a Post, or while other lettered variants exist (delete those first). Never delete unless the person asked. Verified after.",
    inputSchema: {
      type: 'object',
      properties: {
        creativeId: { type: 'string', description: 'Creative id, or its display id such as 12a' },
      },
      required: ['creativeId'],
    },
  },
  {
    name: 'get_creative',
    description: "One Creative in full: its fields (including audio, slideshow and, for a CAROUSEL or CLIP, renderedVideo — the latest video frame), for a CAROUSEL composed with compose_slideshow, slideshowSpec (the editable spec; summarised when large) and textFields (each editable text as {slide, path, text}, slides from 1), latestRevision (the newest slide-text edit: status PENDING / APPLIED / FAILED, error, and failingChecks by slide, ratio and rule) and pendingRevision while one renders, its readiness checklist (what still blocks it going to review), the other lettered variants in its family, each variant's attributed performance (posts, views, engagement rate, average view percentage, 72h views, plus settled-post lift and a server verdict; hookRate/holdRate are null when more than one platform reports one, so read them from the entry's byPlatform list, which holds views, hookRate and holdRate per platform), and the family's active or most recent hook experiment (state, and once decided, the winner and its numbers). Call after create_creative/update_creative/create_experiment to verify.",
    inputSchema: {
      type: 'object',
      properties: {
        creativeId: { type: 'string', description: 'Creative id, or its display id such as 12a' },
      },
      required: ['creativeId'],
    },
  },
  {
    name: 'create_creative',
    description: "Create a Creative (photo, headline, layout, theme, body, caption, alt text, optional story/carousel sequence), or, with variantOf, cut a lettered variant of an existing one instead (inherits everything but headline/name — every other field here is ignored). Set kind to CLIP to use a finished video as-is via clipMedia, or CAROUSEL to use finished images as-is via slides (per-placement lists, default as the fallback; one slide is a finished still) — no photo, headline or layout needed. Refused with the failing rule's message on a bad layout/theme/placement, the kit's accent-phrase rule, a copy rule, or (when state is READY) a readiness rule. Call get_creative after to verify.",
    inputSchema: {
      type: 'object',
      properties: {
        variantOf: { type: 'string', description: 'Cut a lettered variant of this existing Creative instead of creating a fresh one (optional)' },
        ...CREATIVE_FIELD_PROPERTIES,
      },
    },
  },
  {
    name: 'update_creative',
    description: "Patch a Creative's fields. version is optional: omitted, the Creative's current version is read first (one extra call); pass the version from get_creative to guard against edits made since you read it — a stale version is refused with a conflict, so reread and reapply rather than retrying blind. A failing structural or readiness rule is refused with the rule's own message. Call get_creative after to verify.",
    inputSchema: {
      type: 'object',
      properties: {
        creativeId: { type: 'string', description: 'Creative id, or its display id such as 12a' },
        version: { type: 'number', description: "Optional. The Creative's version from get_creative, for optimistic locking; omit to patch against its current version" },
        brandKitId: { type: 'string' },
        name: { type: 'string' },
        state: { type: 'string', enum: ['DRAFT', 'READY', 'ARCHIVED'] },
        kind: { type: 'string', enum: ['STILL', 'MOTION', 'CLIP', 'CAROUSEL'] },
        clipMedia: { type: 'object', additionalProperties: { type: 'string' } },
        slides: CREATIVE_FIELD_PROPERTIES.slides,
        slideAltText: CREATIVE_FIELD_PROPERTIES.slideAltText,
        motion: {
          type: 'object',
          properties: {
            preset: { type: 'string', enum: ['fade-up', 'word-by-word', 'accent-pop', 'none'] },
            durationSec: { type: 'number' },
            background: {
              type: 'object',
              properties: {
                source: { type: 'string', enum: ['photo', 'clip'] },
                motion: { type: 'string', enum: ['zoom-in', 'zoom-out', 'pan-left', 'pan-right', 'none'] },
                clipMediaId: { type: 'string' },
                clipStartSec: { type: 'number' },
              },
            },
            endCard: { type: 'boolean' },
          },
        },
        audio: CREATIVE_FIELD_PROPERTIES.audio,
        slideshow: CREATIVE_FIELD_PROPERTIES.slideshow,
        slideStyle: CREATIVE_FIELD_PROPERTIES.slideStyle,
        tags: CREATIVE_FIELD_PROPERTIES.tags,
        layout: { type: 'string' },
        theme: { type: 'string', enum: ['dark', 'light'] },
        photoId: { type: 'string' },
        focalOverride: { type: 'object', additionalProperties: { type: 'string' } },
        headline: { type: 'string' },
        body: { type: 'string' },
        caption: { type: 'string' },
        altText: { type: 'string' },
        placements: { type: 'array', items: { type: 'string' } },
        sequenceKind: { type: 'string', enum: ['story', 'carousel'] },
        sequence: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              headline: { type: 'string' },
              body: { type: 'string' },
              photoId: { type: 'string' },
              cta: { type: 'boolean' },
            },
          },
        },
        carouselRatio: { type: 'string' },
        lockup: { type: 'string', enum: ['plain', 'chip'] },
        layoutOverrides: {
          type: 'object',
          properties: {
            band: { type: 'object', additionalProperties: { type: 'integer' } },
            padBottom: { type: 'object', additionalProperties: { type: 'integer' } },
          },
        },
        typeOverrides: CREATIVE_FIELD_PROPERTIES.typeOverrides,
      },
      required: ['creativeId', 'version'],
    },
  },
  {
    name: 'upload_creative_media',
    description: "Upload a photo, video or audio file into the project's media library from a local file or a public URL, recording its provenance (source, licence, aiGenerated) for the readiness checklist. Kind, dimensions, duration and audio presence are detected automatically; a video also gets an extracted poster frame. Use the returned media's id as a Creative's photoId (STILL), a clipMedia entry (CLIP), a slides entry (CAROUSEL) or audio.trackId (record source and licence for audio). Pass files (up to 100) or a folder to upload many at once, in name order: every file gets its own result, and one failure does not stop the rest. A file's <file>.provenance.json sidecar (written by generate_creative_image) supplies its provenance; source/licence/aiGenerated apply only when there is none. Pass exactly one of filePath, url, files or folder.",
    inputSchema: {
      type: 'object',
      properties: {
        filePath: { type: 'string', description: 'A file on this machine (use this, url, files or folder)' },
        url: { type: 'string', description: 'A public http(s) URL (use this, filePath, files or folder)' },
        label: { type: 'string', description: 'Human label, max 200 chars (optional — defaults to the filename, without its extension)' },
        source: { type: 'string', description: 'Provenance note, e.g. a URL or "Generated with <model> on <date>" (optional; with files/folder it applies to every file without its own). Over 200 chars is shortened to 200 on upload, with a warning' },
        licence: { type: 'string', description: 'e.g. "Own work", "Unsplash Licence", "Generated, house use" (optional; shared across a batch like source). Over 200 chars is shortened to 200 on upload, with a warning' },
        aiGenerated: { type: 'boolean', description: 'Whether the file is AI-generated (optional, informational only; shared across a batch like source)' },
        files: {
          type: 'array',
          maxItems: 100,
          description: 'Batch: files to upload, each with filePath or url and optionally its own label, source, licence, aiGenerated',
          items: {
            type: 'object',
            properties: {
              filePath: { type: 'string' },
              url: { type: 'string' },
              label: { type: 'string' },
              source: { type: 'string' },
              licence: { type: 'string' },
              aiGenerated: { type: 'boolean' },
            },
          },
        },
        folder: { type: 'string', description: 'Batch: a folder on this machine; uploads its image/video files sorted by name (max 100)' },
        glob: { type: 'string', description: 'With folder: only filenames matching this pattern, e.g. "slide-*.png" (optional)' },
        labelTemplate: { type: 'string', description: 'With folder: label for each file; {stem} is the filename without its extension (optional, default "{stem}")' },
      },
    },
  },
  {
    name: 'upload_creative_photo',
    description: 'Deprecated alias for upload_creative_media (same behavior, including for video/audio now) — prefer that name.',
    inputSchema: {
      type: 'object',
      properties: {
        filePath: { type: 'string' },
        url: { type: 'string' },
        label: { type: 'string' },
        source: { type: 'string' },
        licence: { type: 'string' },
        aiGenerated: { type: 'boolean' },
      },
    },
  },
  {
    name: 'render_creative',
    description: 'Render a Creative to upload-ready frames — one JPEG per placement for STILL (Playwright on this machine), or one MP4 with a poster per placement for MOTION (ffmpeg-encoded on this machine) — or a small contact sheet with previewOnly. Runs synchronously: a STILL placement takes seconds; a MOTION placement takes roughly 20s per 8s of video, so a multi-placement MOTION render can take a couple of minutes. CLIP and CAROUSEL render on the server in one call (previewOnly is refused), unless the Creative has audio that needs encoding: a CAROUSEL with a track (adds one 9x16 slideshow MP4) or a CLIP with track, mix or none (re-muxed on this machine, with ffmpeg). Returns the render id, state, frame URLs (MOTION frames also carry durationSeconds/hasAudio/posterUrl) and any warnings. For a CAROUSEL or CLIP with a 9x16 placement it also reports checks for text under the platform UI (reported only, never blocking). Call preview_creative to actually look at the result.',
    inputSchema: {
      type: 'object',
      properties: {
        creativeId: { type: 'string', description: 'Creative id, or its display id such as 12a' },
        previewOnly: { type: 'boolean', description: 'Render one small contact sheet instead of full-size placement frames (optional, default false)' },
        renderer: { type: 'string', description: 'Attribution tag stored on the render (optional, default "mcp")' },
        workflowRunId: { type: 'string', description: 'Attribute this render to a Workflow run (optional)' },
      },
      required: ['creativeId'],
    },
  },
  {
    name: 'preview_creative',
    description: "Look at a Creative: returns its latest contact sheet as an image (rendering a fresh previewOnly one first if none exists yet). For MOTION this is three key moments across the animation, not the finished video, with a text note giving the duration and — once a full render of the current version exists — its rendered MP4 URLs. Use this to judge the actual artwork — does the headline read at a glance, is the copy sitting on the subject's face — not just the data. If the image is too large to inline it returns the URL instead, with a note saying so. For a saved CAROUSEL or CLIP with a 9x16 placement it also downloads the 9x16 slides or video, checks them for text under the platform UI (checks, passed) and writes the Instagram/TikTok UI overlay sheets to disk (overlaySheets).",
    inputSchema: {
      type: 'object',
      properties: {
        creativeId: { type: 'string', description: 'Creative id, or its display id such as 12a' },
        uiOverlay: { type: 'string', enum: ['instagram', 'tiktok', 'both', 'none'], description: 'Which platform UI sheets to write for a CAROUSEL or CLIP (default both).' },
      },
      required: ['creativeId'],
    },
  },
  {
    name: 'generate_creative_image',
    description: "Generate a photo on this machine. Uses the OpenAI Images API when a key is configured (billed to that key; cost grows with size). Default is 9:16 at 1440x2560, large enough that no placement upscales it; the result reports size, sizeNote and placementFit (full-bleed scale per placement; above 1.0 is upscaled). useCodex: true runs the person's Codex CLI instead (about a minute per image, on their ChatGPT plan allowance); without it and with no key it returns CODEX_CONFIRMATION_REQUIRED. Quality is `high` unless you pass low/medium for a throwaway draft. The image never contains text, logos or screens. Check the result for an AI look before using it. Returns the image plus local file paths, each with a .provenance.json sidecar marking it AI-generated. Next: pass a path as photoPath (or sequence[].photoPath) to preview_creative_draft.",
    inputSchema: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: 'The scene to photograph: subject, setting, light, mood' },
        aspect: { type: 'string', enum: ['9:16', '4:5', '1:1', '2:3', '3:2', '16:9', 'portrait', 'square', 'landscape'], description: 'Ratio, default 9:16. portrait=2:3, square=1:1, landscape=3:2 are aliases' },
        size: { type: 'string', description: 'Custom WIDTHxHEIGHT (optional, overrides aspect): edges multiples of 16, ratio within 1:3-3:1, max edge 3840, 655360-8294400 px; above 2560x1440 is experimental. Falls back to a standard size on other models' },
        count: { type: 'number', description: 'How many images, 1-3 (default 1)' },
        quality: { type: 'string', enum: ['low', 'medium', 'high'], description: 'Image quality, default high; low/medium only for throwaway drafts' },
        referenceImagePaths: { type: 'array', items: { type: 'string' }, description: 'Local images to stay faithful to, such as a real product shot (optional)' },
        useCodex: { type: 'boolean', description: "Use the person's local Codex CLI (ChatGPT plan allowance; cheaper than the API). The Conductor skills pass it by default; other callers only after the person agrees (see CODEX_CONFIRMATION_REQUIRED)." },
      },
      required: ['prompt'],
    },
  },
  {
    name: 'generate_creative_video',
    description: "Generate a short video clip from a still, on this machine's Google credentials (billed to the person). Use only when the person asked for motion or a video. It costs money: the first call returns VIDEO_COST_CONFIRMATION_REQUIRED with an estimate; tell the person, then call again with confirmCost: true. Routes: Veo 3.1 on Vertex AI (tier lite/fast/standard, 4/6/8 s) or Gemini Omni (3-10 s, always makes audio, which is stripped unless generateAudio), chosen by `conductor config`; with neither set it returns VIDEO_ROUTE_NOT_CONFIGURED with the setup commands. Per-call and daily caps apply. Returns local .mp4 paths (size, duration, fps, hasAudio), a 4 fps contact sheet, placementFit, cost and warnings, each file with a .provenance.json sidecar marking it AI-generated. Next: run the video realism check (retry at most twice), trim, then use the path as MOTION clipPath in preview_creative_draft or upload it as a CLIP.",
    inputSchema: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: 'The motion, subject and any sound to hear' },
        imagePath: { type: 'string', description: 'First-frame still (JPEG/PNG, up to 20 MB); strongly recommended' },
        lastFramePath: { type: 'string', description: 'Optional end frame; needs imagePath' },
        aspect: { type: 'string', enum: ['9:16', '16:9'], description: 'Default 9:16' },
        durationSeconds: { type: 'number', description: 'Veo: 4, 6 or 8 (default 4). Omni: whole seconds 3-10' },
        resolution: { type: 'string', enum: ['720p', '1080p'], description: 'Default 1080p' },
        tier: { type: 'string', enum: ['lite', 'fast', 'standard'], description: 'Veo only, default fast; ignored on Omni' },
        generateAudio: { type: 'boolean', description: 'Keep native sound, default false' },
        count: { type: 'number', description: 'Clips, 1-2 (default 1)' },
        negativePrompt: { type: 'string', description: 'What to avoid (folded into the prompt on Omni)' },
        seed: { type: 'number', description: 'Veo only; whole number for repeatable takes' },
        confirmCost: { type: 'boolean', description: 'Only after the person agreed to the estimate' },
      },
      required: ['prompt'],
    },
  },
  {
    name: 'generate_voice_line',
    description: "Make a spoken line (a hook or short narration, up to 60 words / 400 characters) as a voice file for compose_video, on this machine's Google Cloud credentials (billed to the person; fractions of a cent, so no confirmation under $0.05 and the cost is in the result). A hook line is about 8 words per 3 s. Returns audioPath (wav), durationSec, words [{w, fromSec, toSec}], timing (provider | estimated), captionBeats ready for compose_video spec.texts, and a provenance sidecar marking the voice AI-generated. Next: pass audioPath as spec.audio.voicePath with duck: true and paste captionBeats into spec.texts. A synthetic voice in realistic content needs the AI label (compliance checklist). Without a configured Google project or with the Text-to-Speech API disabled it returns a structured error with the fix.",
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', description: 'The words to speak; plain text, punctuation shapes the pacing' },
        voice: { type: 'string', description: 'Voice name <locale>-<family>-<voice> (default en-US-Chirp3-HD-Aoede; others: Kore, Puck, Charon, Leda, Fenrir). Families: Chirp3-HD, Neural2, Wavenet, Standard' },
        speakingRate: { type: 'number', description: '0.25 to 2, default 1' },
        offsetSec: { type: 'number', description: 'Where the voice starts in the video, default 0; shifts the caption beats and is recorded with the voice file, so compose_video delays the voice to match (no need to pass it there)' },
        outDir: { type: 'string', description: 'Output folder (optional)' },
        confirmCost: { type: 'boolean', description: 'Only after the person agreed to an estimate above $0.05' },
      },
      required: ['text'],
    },
  },
  {
    name: 'compose_slideshow',
    description: "Compose organic slideshow slides (TikTok/Reels style, no brand lockup) from a spec on this machine: PNGs at 9x16 and 4x5, plus layout checks (safe zones, spill, text size, words per line, images, font). Native look by default; brandKitId applies that kit's slideshowStyle and style overrides on top. Slide types: photo, screen, notes, grid, stack, tier, week, receipt, placard, messages. Returns paths, checks, passed, the resolved `style` (spec.json keeps your input style and adds it as `resolvedStyle`) and the first slide as an image. If passed is false, fix and call again. Next: preview_creative_draft({kind: \"CAROUSEL\", slidePaths, slideStyle: style}); the spec.json beside the slides travels with the Creative at commit, which makes its text editable later. Nothing is sent to Conductor.",
    inputSchema: {
      type: 'object',
      properties: {
        spec: { type: 'object', description: 'The slideshow: { id, grain?, slides: [{ type?, bg?, texts?: [{t, y?, fs?, style?}], ...type fields }] } (use this or specPath). y is % of the 9:16 frame; max 35 slides; image paths are local files.' },
        specPath: { type: 'string', description: 'A spec .json file; relative image paths resolve against its folder (use this or spec)' },
        ratios: { type: 'array', items: { type: 'string', enum: ['9x16', '4x5'] }, description: 'Default both' },
        brandKitId: { type: 'string', description: "Style the slides from this Brand Kit's slideshowStyle (optional; errors if the kit has none; omit for the native look)" },
        style: { ...SLIDESHOW_STYLE_SCHEMA, type: ['object', 'null'], description: 'One-off style, applied over the kit style, the spec\'s own style and the native look (optional). A field you leave out inherits from the layer below; a field set to null resets that field to the native value (fontFamily: null = bundled TikTok Sans and no fontUrl).' },
        draftDir: { type: 'string', description: 'Output folder (optional; defaults to <project>/.conductor/slideshows/<timestamp>-<id>/)' },
      },
    },
  },
  {
    name: 'compose_video',
    description: "Compose one hook-first 1080x1920 MP4 on this machine from a timeline: trimmed clips and still images joined by hard cuts (or a fade), timed text on screen from 0 s in the compose_slideshow look, and optional music, voice and clip sound. Use it for a short-form video that needs a moving opening or edits; use compose_slideshow for a photo post and MOTION for a brand ad. Checks it returns (errors fail it): text on screen in the first second, motion in the opening, stretches over 5 s with no change (warning), text clear of the platform UI. Returns videoPath, frame0Path, a 0-3 s contact sheet image, the timeline, checks, passed and the provenance. If passed is false, fix the spec and call again BEFORE showing anything. Next: preview_creative_draft({kind: \"CLIP\", clipPath: videoPath}), then upload_creative_media + create_creative (a CLIP has no commit step). Nothing is sent to Conductor.",
    inputSchema: {
      type: 'object',
      properties: {
        spec: {
          type: 'object',
          description: 'The timeline (local file paths; relative ones resolve against the project root).',
          properties: {
            id: { type: 'string', description: 'Names the output folder and file (optional)' },
            segments: {
              type: 'array',
              description: 'In order, 1-20, 3-90 s in all. A clip is trimmed to startSec-endSec and centre-cropped to fill the frame; a still holds for durationSec (zoom adds a slow push-in).',
              items: {
                type: 'object',
                properties: {
                  clip: { type: 'string', description: 'A video file (use this or image)' },
                  startSec: { type: 'number', description: 'Clip trim start, default 0' },
                  endSec: { type: 'number', description: 'Clip trim end, default the clip end' },
                  mute: { type: 'boolean', description: "Drop this clip's own sound" },
                  image: { type: 'string', description: 'A PNG, JPEG or WebP still (use this or clip)' },
                  durationSec: { type: 'number', description: 'Still only, required, 1-10' },
                  zoom: { type: 'boolean', description: 'Still only: slow push-in' },
                  transition: { type: 'string', enum: ['cut', 'fade'], description: 'How this segment follows the previous one: cut (default) or a 0.5 s cross-fade' },
                },
              },
            },
            texts: {
              type: 'array',
              description: 'Timed text beats, up to 40. Beats that overlap in time must not overlap in the frame. One beat must start at 0 s and last past 1 s.',
              items: {
                type: 'object',
                properties: {
                  fromSec: { type: 'number' },
                  toSec: { type: 'number' },
                  t: { type: 'string', description: 'The words; \\n starts a new line' },
                  y: { type: 'number', description: '% of the frame height, keeping clear of the top 15% and bottom 22%' },
                  fs: { type: 'number', description: 'Font size in px (default from the style)' },
                  style: { type: 'string', enum: ['box', 'dark', 'stroke', 'sub'] },
                },
                required: ['fromSec', 'toSec', 't', 'y'],
              },
            },
            audio: {
              type: 'object',
              properties: {
                clipAudio: { type: 'string', enum: ['keep', 'mute'], description: "Clips' own sound, default keep" },
                track: { type: 'string', description: 'A music file on this machine, looped to the length' },
                voicePath: { type: 'string', description: 'A voice-over file on this machine, mixed over the music' },
                voiceOffsetSec: { type: 'number', description: 'Seconds into the video where the voice starts, 0-60, default 0 (optional: defaults to the offsetSec generate_voice_line recorded with the voice file; a different value is refused)' },
                duck: { type: 'boolean', description: 'Duck the music under clip sound and voice, default true' },
              },
            },
          },
          required: ['segments'],
        },
        draftDir: { type: 'string', description: 'Output folder (optional; defaults to <project>/.conductor/videos/<timestamp>-<id>/)' },
      },
      required: ['spec'],
    },
  },
  {
    name: 'preview_creative_draft',
    description: "Look at a Creative BEFORE anything is saved: renders a draft on this machine and returns the contact sheet as an image plus the draftDir, readiness gaps and warnings. Takes the create_creative fields, plus local files (photoPath, clipPath, audioPath, per-beat photoPath) that are used for the render only. It never writes to Conductor — no Creative, no upload. It also runs the full render's per-placement checks (text spill, platform safe zones such as TikTok/Reels' overlay band, contrast, fonts, images) without saving anything and returns them as checks plus a passed flag. If passed is false, fix the design (copy, layout, layoutOverrides, typeOverrides) and call this again BEFORE showing the image or asking for approval — a failing check would fail the real render. Only when passed is true, show the image to the person; only after they approve, call commit_creative_draft. To change something, call this again. With baseCreativeId, previews edits on top of a saved Creative. For kind CAROUSEL pass slidePaths instead of a photo (the spec.json compose_slideshow wrote beside them is kept with the draft, or pass slideshowSpecPath): it returns one contact sheet per placement (slides in order), readiness and per-slide aspect violations; with a track (audio.trackId or audioPath) it also renders the slideshow MP4 on this machine and returns its path as slideshowVideoPath, timing each slide from its text when slideDurations is omitted (returns slideDurations, slideshowDurationSeconds and pacing; say the total length when showing it). Finished 9:16 slides (CAROUSEL) and videos (kind CLIP, via clipPath or clipPaths: nothing is sent to Conductor, no commit; then upload_creative_media + create_creative) are read for text under the platform UI: checks with rule safeZoneText (top y<290 is an error on slide 1 and in the first 3 s) or safeZoneUnchecked (could not look); passed false means fix the files and re-preview BEFORE showing them. The image shown for them is the Instagram UI drawn over the slides or the first seconds and each cut; overlaySheets lists the Instagram and TikTok sheets on disk (uiOverlay: instagram | tiktok | both (default) | none). Violations come back as a structured error and nothing is rendered.",
    inputSchema: {
      type: 'object',
      properties: {
        ...CREATIVE_FIELD_PROPERTIES,
        sequence: {
          type: 'array',
          description: 'Story beats (2-7) or carousel cards (2-10); each inherits the Creative and overrides only what changes (optional)',
          items: {
            type: 'object',
            properties: {
              headline: { type: 'string' },
              body: { type: 'string' },
              photoPath: { type: 'string', description: 'A photo on this machine for this beat (optional; use instead of photoId)' },
              photoId: { type: 'string' },
              cta: { type: 'boolean', description: 'Forces the CTA row on/off for this beat (optional)' },
            },
          },
        },
        photoPath: { type: 'string', description: 'A photo on this machine (optional; use instead of photoId)' },
        clipPath: { type: 'string', description: 'MOTION: a video clip on this machine used as the background (optional; use instead of motion.background.clipMediaId). kind CLIP: the finished video to check (9:16 unless its aspect says otherwise).' },
        clipPaths: { type: 'object', additionalProperties: { type: 'string' }, description: 'kind CLIP only: finished videos on this machine per placement, e.g. {"9x16": "/clips/a.mp4"}.' },
        uiOverlay: { type: 'string', enum: ['instagram', 'tiktok', 'both', 'none'], description: 'Platform UI drawn over 9:16 frames (default both, written to disk; the Instagram sheet is the image shown for a CAROUSEL or CLIP).' },
        audioPath: { type: 'string', description: 'MOTION or CAROUSEL: an audio file on this machine used as the music track (optional; use instead of audio.trackId). For a CAROUSEL, set audio.source to track too. Committing uploads it into the library — record its source and licence.' },
        slidePaths: {
          type: 'object',
          additionalProperties: { type: 'array', items: { type: 'string' } },
          description: 'CAROUSEL only: slide image files on this machine in order per placement (keys default, 4x5, 9x16, 1x1); an entry may also be an existing media id. Use instead of slides.',
        },
        slideshowSpecPath: { type: 'string', description: "CAROUSEL only: the slideshow spec these slides were composed from (a compose_slideshow output spec.json or a source spec). Default: the spec.json beside slidePaths. It is stored on the Creative at commit (its images uploaded), so the text can be edited later." },
        baseCreativeId: { type: 'string', description: 'Preview edits on top of this saved Creative: only the fields given here change (optional). commit_creative_draft then updates it.' },
        draftDir: { type: 'string', description: 'Folder to write the draft into (optional — defaults to <project>/.conductor/drafts/<timestamp>-<slug>/)' },
        full: { type: 'boolean', description: 'Render every placement at full size instead of one contact sheet (optional, default false; slower, and the image shown is the first placement)' },
      },
    },
  },
  {
    name: 'commit_creative_draft',
    description: "Save a draft the person has APPROVED: uploads its local files (and, for a CAROUSEL, the images of its slideshow spec, stored with the Creative), creates the Creative (or updates baseCreativeId's), then renders the real frames (a CAROUSEL's are assembled on the server, plus its slideshow MP4 here when it has a track). Call only after preview_creative_draft's image was shown and approved — this is the first write to Conductor. A draft can be committed once. A file's <file>.provenance.json sidecar (written by generate_creative_image) supplies its provenance; the params below cover files without one. Returns the Creative id, display id, frames and readiness; call get_creative to verify.",
    inputSchema: {
      type: 'object',
      properties: {
        draftDir: { type: 'string', description: 'The draftDir preview_creative_draft returned' },
        source: { type: 'string', description: 'Provenance note recorded on each uploaded file, e.g. a URL or "Generated with <model> on <date>" (optional)' },
        licence: { type: 'string', description: 'Licence recorded on each uploaded file, e.g. "Own work" (optional)' },
        aiGenerated: { type: 'boolean', description: 'Whether the uploaded files are AI-generated (optional, informational only)' },
        photoChecked: { type: 'boolean', description: 'true only when the person approved the draft after looking at it — records their check that the uploaded photo(s) carry no burned-in text, logo or claim (readiness item photoChecked).' },
        tags: CREATIVE_FIELD_PROPERTIES.tags,
      },
      required: ['draftDir'],
    },
  },
  {
    name: 'attach_slideshow_spec',
    description: "Backfill: store a slideshow spec on a CAROUSEL Creative that was committed without one, so its text becomes editable. Re-composes the spec here at each ratio the Creative has, compares every slide with the stored image (lowest tile SSIM) and refuses if any is below 0.95 unless force is true. Uploads the spec's images and saves the spec with the Creative's current version. Returns what was attached and the per-slide similarity summary. Call get_creative after to verify slideshowSpec and textFields.",
    inputSchema: {
      type: 'object',
      properties: {
        creativeId: { type: 'string', description: 'Creative id, or its display id such as 12a' },
        specPath: { type: 'string', description: 'A slideshow spec .json: a source spec (relative image paths resolve against its folder) or a compose_slideshow output spec.json' },
        force: { type: 'boolean', description: 'Attach even when slides differ from a fresh render, or when the Creative already has a spec (optional)' },
      },
      required: ['creativeId', 'specPath'],
    },
  },
  {
    name: 'update_creative_slide_text',
    description: "Edit the text of a slideshow (CAROUSEL) Creative's slides. Only a Creative with a stored slideshow spec can be edited (get_creative shows slideshowSpec and textFields; attach_slideshow_spec adds one to an older Creative). Each edit names a slide (from 1), the field (a textFields path such as texts[0].t) and the new text; it replaces an existing text and never adds or removes one. Starts a render of just the changed slides in the workspace's render Workflow and returns at once with revisionId, the diff, and where it renders; the Creative does not change until the render passes its layout checks (text spill, safe zones, size). Call get_creative to follow it: latestRevision.status is APPLIED when done, or FAILED with failingChecks (then nothing changed; shorten the text and retry). Refused with a conflict while another edit or render of this Creative is running, or when version is stale. Refused (422) for a Creative with 1x1 slides, which the composer does not re-render: re-compose it locally with compose_slideshow (get_creative says textEditable: false).",
    inputSchema: {
      type: 'object',
      properties: {
        creativeId: { type: 'string', description: 'Creative id, or its display id such as 12a' },
        edits: {
          type: 'array',
          description: 'Up to 50 text replacements',
          minItems: 1,
          maxItems: 50,
          items: {
            type: 'object',
            properties: {
              slide: { type: 'number', description: 'Slide number, from 1' },
              field: { type: 'string', description: 'The path of one of get_creative textFields, e.g. texts[0].t or rows[1].items[0]' },
              text: { type: 'string', description: 'The new text (at most 500 characters; keep line breaks as \\n)' },
            },
            required: ['slide', 'field', 'text'],
          },
        },
        version: { type: 'number', description: "The Creative's version from get_creative (optional — defaults to the current version; pass it to refuse if the Creative changed since you read it)" },
      },
      required: ['creativeId', 'edits'],
    },
  },
  {
    name: 'attach_creative_to_post',
    description: "Attach a Creative's rendered frames to a Post as its media — placement to platform (9x16 to TikTok/Instagram Reels, 4x5 to Instagram feed, 1x1 to Facebook, 2x3 to Pinterest, story to story targets; sequence frames in order) — for every destination that has not set its own custom media. A Post holds one render of a Creative: attaching a newer render replaces the Post's assets from the older render (a destination with its own media keeps its choice but its old-render frame is swapped for the new one). A CAROUSEL goes to Instagram feed (4x5), Facebook feed (1x1, else 4x5) TikTok (9x16) and Pinterest (2x3, up to 5 slides); Reels, Stories and YouTube cannot take its photos. Video frames never go to Pinterest. A CAROUSEL with a track also has a slideshow video: per target, carouselAs (photos | video) in publish options picks which is sent (default video for TikTok and YouTube, photos for Instagram and Facebook feed). Uses the latest SUCCEEDED, non-preview render unless renderId is given (a CLIP or CAROUSEL with none is rendered first). A DRAFT Creative that passes readiness becomes READY on attach; the result's creativeState is its state afterwards and stateNote, when set, says why it stayed DRAFT. Call get_post_status (postId) to verify. Pre-flight for a CAROUSEL or CLIP with a 9x16 placement: the rendered pixels are read for text under the platform UI, and an error (top y<290 on slide 1 or in the first 3 s) is refused with code SAFE_ZONE_TEXT and the checks; fix the media, or pass ignoreSafeZone: true only after the person accepts it. Warnings are returned as safeZoneChecks.",
    inputSchema: {
      type: 'object',
      properties: {
        creativeId: { type: 'string', description: 'Creative id, or its display id such as 12a' },
        ignoreSafeZone: { type: 'boolean', description: 'Attach despite a SAFE_ZONE_TEXT refusal. Only after the person has seen the checks and accepts them.' },
        postId: { type: 'string', description: "The Post's Work Item id — same value get_post_status takes as postId" },
        workItemId: { type: 'string', description: 'Deprecated alias for postId' },
        renderId: { type: 'string', description: 'A specific render to attach (optional — defaults to the latest SUCCEEDED render)' },
      },
      required: ['creativeId'],
    },
  },
  {
    name: 'create_experiment',
    description: "Start a hook experiment comparing every lettered variant of a Creative's family (needs at least two; only one RUNNING experiment per family at a time — refused with a conflict otherwise). It settles itself once every variant has published and reported, or via the weekly insights job — nothing to poll. Call get_creative to see its state and, once decided, the winner and numbers.",
    inputSchema: {
      type: 'object',
      properties: {
        creativeId: { type: 'string', description: 'Any Creative in the family — a lettered variant or the root; resolved automatically' },
        metric: { type: 'string', enum: ['views', 'engagement_rate', 'avg_view_pct', 'hook_rate'], description: 'Optional — defaults to views. The decision prefers avg_view_pct whenever every variant reports it, regardless of this choice, unless hook_rate is chosen and the variants share a platform that reports one (Instagram Reels only; compared on that platform).' },
        windowHours: { type: 'number', description: 'Hours after each variant fires before it counts toward the decision (optional, default 72)' },
      },
      required: ['creativeId'],
    },
  },
]

function authErrorResponse() {
  return {
    content: [
      {
        type: 'text' as const,
        text: JSON.stringify({ error: 'Not authenticated — run conductor login' }),
      },
    ],
  }
}

function successResponse(data: unknown) {
  return {
    content: [
      {
        type: 'text' as const,
        text: JSON.stringify(data),
      },
    ],
  }
}

/**
 * An image content block (base64-encoded bytes + MIME type) plus an optional text block of
 * metadata — the shape a client needs to actually render the image rather than just read about it.
 * `preview_creative` is the first tool to need this; every other tool emits text only.
 */
export function imageResponse(image: { data: Buffer; mimeType: string }, meta?: unknown) {
  const content: Array<{ type: 'image'; data: string; mimeType: string } | { type: 'text'; text: string }> = [
    { type: 'image', data: image.data.toString('base64'), mimeType: image.mimeType },
  ]
  if (meta !== undefined) {
    content.push({ type: 'text', text: JSON.stringify(meta) })
  }
  return { content }
}

/**
 * A shorthand string keeps every existing call site working; the richer object form lets the dispatch
 * catch hand back the server's own status/code/title alongside its message, without changing the
 * top-level `{ error: ... }` JSON shape callers and tests already rely on.
 */
function errorResponse(error: string | { error: string; status?: number; code?: string; title?: string; [extra: string]: unknown }) {
  const payload = typeof error === 'string' ? { error } : error
  return {
    content: [
      {
        type: 'text' as const,
        text: JSON.stringify(payload),
      },
    ],
    isError: true,
  }
}

export async function runMcpServer(): Promise<void> {
  refreshInstalledPluginAssets({ log: (message) => process.stderr.write(`${message}\n`) })

  // Background only: never awaited, never touches stdout; a failed check is silent.
  const updateNotifier = startUpdateNotifier(getPackageVersion())

  const server = new Server(
    { name: 'conductor-mcp', version: '0.1.0' },
    { capabilities: { tools: {} } }
  )

  server.setRequestHandler(ListToolsRequestSchema, async () => {
    return { tools: TOOLS }
  })

  // The notice rides on the first successful result after the background check resolved (see withUpdateNotice).
  server.setRequestHandler(CallToolRequestSchema, async (request, extra) =>
    withUpdateNotice(await handleCallTool(request, extra), updateNotifier)
  )

  const handleCallTool = async (request: CallToolRequest, extra: RequestHandlerExtra<ServerRequest, ServerNotification>) => {
    let config
    try {
      config = getConfig()
    } catch {
      return authErrorResponse()
    }

    // Fail closed: never guess the project. If the cwd is inside a git repo that
    // is not linked to any configured project, refuse rather than silently
    // writing to whatever project is "active" (the cross-project mis-stamp bug).
    const resolution = resolveProject(config)
    if (resolution.mismatch) {
      return errorResponse(
        `Conductor refused to act: the current directory (${process.cwd()}) is a git ` +
          `repository that is not linked to any configured Conductor project, so targeting ` +
          `the active project "${config.projectName}" (${config.projectId}) is unsafe. ` +
          `Run \`conductor init\` in this repository to link it (this also pins the project ` +
          `in .mcp.json), or set CONDUCTOR_PROJECT_ID.`
      )
    }
    config.projectId = resolution.projectId

    const { name, arguments: args } = request.params
    const params = (args ?? {}) as Record<string, unknown>

    try {
      // Creative tools accept a display id ("12a") wherever they take a Creative.
      for (const key of ['creativeId', 'variantOf', 'baseCreativeId'] as const) {
        if (typeof params[key] === 'string' && (CREATIVE_TOOLS as readonly string[]).includes(name)) {
          params[key] = await resolveCreativeId(params[key] as string, config)
        }
      }
      const documentHandler = findDocumentHandler(name)
      if (documentHandler) return successResponse(await documentHandler(params, config))
      const projectDocVersionHandler = findProjectDocVersionHandler(name)
      if (projectDocVersionHandler) return successResponse(await projectDocVersionHandler(params, config))
      const knowledgeRevisionHandler = findKnowledgeRevisionHandler(name)
      if (knowledgeRevisionHandler) return successResponse(await knowledgeRevisionHandler(params, config))
      const taskHandler = findTaskHandler(name)
      if (taskHandler) return successResponse(await taskHandler(params, config))
      switch (name) {
        case 'create_work_item': {
          const workflow = params['workflow'] as string | undefined
          if (!workflow && !params['parentWorkItemId']) {
            return errorResponse(
              'create_work_item requires an explicit `workflow` slug unless parentWorkItemId is set. Call list_workflows({kind:"LIFECYCLE"}) ' +
                'and pass the slug of the Workflow that governs this Work Item.'
            )
          }
          const result = await createWorkItem(
            {
              workflow,
              type: params['type'] as string,
              title: params['title'] as string,
              description: params['description'] as string | undefined,
              tags: params['tags'] as string[] | undefined,
              fields: params['fields'] as Record<string, unknown> | undefined,
              dueOn: params['dueOn'] as string | undefined,
              parentWorkItemId: params['parentWorkItemId'] as string | undefined,
              priority: params['priority'] as string | undefined,
              milestoneId: params['milestoneId'] as string | undefined,
              appetite: params['appetite'] as string | undefined,
              criteria: params['criteria'] as Array<{ text: string; kind?: string; externalRef?: string }> | undefined,
              blockedBy: params['blockedBy'] as string[] | undefined,
            },
            config
          )
          return successResponse(result)
        }
        case 'list_integration_tools': {
          return successResponse(await listIntegrationTools({}, config))
        }
        case 'list_connector_catalog': {
          return successResponse(await listConnectorCatalog({}, config))
        }
        case 'list_workflows': {
          return successResponse(
            await listWorkflows(
              { kind: params['kind'] as 'LIFECYCLE' | 'AUTOMATION' | undefined },
              config
            )
          )
        }
        case 'list_agents': {
          return successResponse(await listAgents({}, config))
        }
        case 'create_agent': {
          return successResponse(
            await createAgent(
              {
                name: params['name'] as string,
                provider: params['provider'] as string,
                slug: params['slug'] as string | undefined,
                description: params['description'] as string | undefined,
                model: params['model'] as string | undefined,
                systemPrompt: params['systemPrompt'] as string | undefined,
                config: params['config'] as
                  | {
                      temperature?: number
                      maxTokens?: number
                      maxToolTurns?: number
                      runtime?: 'api' | 'claude-code'
                    }
                  | undefined,
                toolIds: params['toolIds'] as string[] | undefined,
                state: params['state'] as 'DRAFT' | 'ACTIVE' | undefined,
                avatarEmoji: params['avatarEmoji'] as string | undefined,
                avatarColor: params['avatarColor'] as string | undefined,
              },
              config
            )
          )
        }
        case 'update_agent': {
          return successResponse(
            await updateAgent(
              {
                agentId: params['agentId'] as string,
                name: params['name'] as string | undefined,
                provider: params['provider'] as string | undefined,
                slug: params['slug'] as string | undefined,
                description: params['description'] as string | undefined,
                model: params['model'] as string | undefined,
                systemPrompt: params['systemPrompt'] as string | undefined,
                config: params['config'] as
                  | {
                      temperature?: number
                      maxTokens?: number
                      maxToolTurns?: number
                      runtime?: 'api' | 'claude-code'
                    }
                  | undefined,
                toolIds: params['toolIds'] as string[] | undefined,
                state: params['state'] as 'DRAFT' | 'ACTIVE' | undefined,
                avatarEmoji: params['avatarEmoji'] as string | undefined,
                avatarColor: params['avatarColor'] as string | undefined,
              },
              config
            )
          )
        }
        case 'delete_agent': {
          return successResponse(
            await deleteAgent({ agentId: params['agentId'] as string }, config)
          )
        }
        case 'list_skills': {
          return successResponse(await listSkills({}, config))
        }
        case 'register_skill': {
          return successResponse(
            await registerSkill(
              {
                skillId: params['skillId'] as string,
                label: params['label'] as string | undefined,
                description: params['description'] as string | undefined,
              },
              config
            )
          )
        }
        case 'create_workflow': {
          return successResponse(
            await createWorkflow(
              {
                name: params['name'] as string,
                area: params['area'] as string,
                yaml: params['yaml'] as string | undefined,
                definition: params['definition'] as Record<string, unknown> | undefined,
              },
              config
            )
          )
        }
        case 'get_workflow': {
          return successResponse(
            await getWorkflow({ workflowId: params['workflowId'] as string }, config)
          )
        }
        case 'update_workflow': {
          return successResponse(
            await updateWorkflow(
              {
                workflowId: params['workflowId'] as string,
                name: params['name'] as string | undefined,
                area: params['area'] as string | undefined,
                yaml: params['yaml'] as string | undefined,
                definition: params['definition'] as Record<string, unknown> | undefined,
              },
              config
            )
          )
        }
        case 'delete_workflow': {
          return successResponse(
            await deleteWorkflow({ workflowId: params['workflowId'] as string }, config)
          )
        }
        case 'publish_workflow': {
          return successResponse(
            await publishWorkflow({ workflowId: params['workflowId'] as string }, config)
          )
        }
        case 'dispatch_workflow': {
          return successResponse(
            await dispatchWorkflow(
              {
                workflowId: params['workflowId'] as string,
                inputs: params['inputs'] as Record<string, unknown> | undefined,
              },
              config
            )
          )
        }
        case 'cancel_workflow_run': {
          return successResponse(
            await cancelWorkflowRun(
              {
                workflowId: params['workflowId'] as string,
                runId: params['runId'] as string,
              },
              config
            )
          )
        }
        case 'get_workflow_run': {
          return successResponse(
            await getWorkflowRun(
              {
                workflowId: params['workflowId'] as string,
                runId: params['runId'] as string,
              },
              config
            )
          )
        }
        case 'list_workflow_runs': {
          return successResponse(
            await listWorkflowRuns(
              {
                workflowId: params['workflowId'] as string,
                page: params['page'] as number | undefined,
                size: params['size'] as number | undefined,
                state: params['state'] as string | undefined,
                status: params['status'] as string | string[] | undefined,
              },
              config
            )
          )
        }
        case 'list_workflow_secrets': {
          return successResponse(await listWorkflowSecrets({}, config))
        }
        case 'get_workflow_step_schema': {
          return successResponse(await getWorkflowStepSchema({}, config))
        }
        case 'get_available_transitions': {
          return successResponse(
            await getAvailableTransitions({ issueId: params['issueId'] as string }, config)
          )
        }
        case 'transition_work_item': {
          return successResponse(
            await transitionWorkItem(
              { issueId: params['issueId'] as string, toStatus: params['toStatus'] as string },
              config
            )
          )
        }
        case 'record_asset': {
          return successResponse(
            await recordAsset(
              {
                issueId: params['issueId'] as string,
                type: params['type'] as string,
                kind: params['kind'] as string,
                ref: params['ref'] as string,
                label: params['label'] as string | undefined,
                done: params['done'] as boolean | undefined,
              },
              config
            )
          )
        }
        case 'report_step_run': {
          return successResponse(
            await reportStepRun(
              {
                issueId: params['issueId'] as string,
                stepKind: params['stepKind'] as string,
                status: params['status'] as string,
                inputBrief: params['inputBrief'] as string,
                reportedBy: params['reportedBy'] as string,
                workflow: params['workflow'] as string | undefined,
                fromStatus: params['fromStatus'] as string | undefined,
                toStatus: params['toStatus'] as string | undefined,
                skill: params['skill'] as string | undefined,
                startedAt: params['startedAt'] as string | undefined,
                finishedAt: params['finishedAt'] as string | undefined,
                produced: params['produced'] as unknown[] | undefined,
                beforeAfter: params['beforeAfter'],
                flags: params['flags'] as unknown[] | undefined,
              },
              config
            )
          )
        }
        case 'update_work_item': {
          const result = await updateWorkItem(
            {
              issueId: params['issueId'] as string,
              title: params['title'] as string | undefined,
              description: params['description'] as string | undefined,
              scheduledFor: params['scheduledFor'] as string | undefined,
              scheduleTimezone: params['scheduleTimezone'] as string | undefined,
              publishOnApproval: params['publishOnApproval'] as boolean | undefined,
              tags: params['tags'] as string[] | undefined,
              fields: params['fields'] as Record<string, unknown> | undefined,
              dueOn: params['dueOn'] as string | null | undefined,
              assigneeId: params['assigneeId'] as string | undefined,
              parentWorkItemId: params['parentWorkItemId'] as string | null | undefined,
              priority: params['priority'] as string | null | undefined,
              milestoneId: params['milestoneId'] as string | null | undefined,
              appetite: params['appetite'] as string | null | undefined,
            },
            config
          )
          return successResponse(result)
        }
        case 'set_work_item_status': {
          const result = await setWorkItemStatus(
            {
              issueId: params['issueId'] as string,
              status: params['status'] as string,
            },
            config
          )
          return successResponse(result)
        }
        case 'list_work_items': {
          const result = await listWorkItems(
            {
              type: params['type'] as string | undefined,
              status: params['status'] as string | undefined,
              workflow: params['workflow'] as string | undefined,
              tag: params['tag'] as string | undefined,
              dueBefore: params['dueBefore'] as string | undefined,
              parentId: params['parentId'] as string | undefined,
              rootId: params['rootId'] as string | undefined,
              milestoneId: params['milestoneId'] as string | undefined,
              priority: params['priority'] as string | undefined,
              assigneeId: params['assigneeId'] as string | undefined,
              ready: params['ready'] as boolean | undefined,
              blocked: params['blocked'] as boolean | undefined,
              stale: params['stale'] as boolean | undefined,
              sort: params['sort'] as string | undefined,
            },
            config
          )
          return successResponse(result)
        }
        case 'get_work_item_tree':
          return successResponse(await getWorkItemTree({ issueId: params['issueId'] as string }, config))
        case 'add_dependency':
          return successResponse(
            await addDependency(
              {
                issueId: params['issueId'] as string,
                kind: params['kind'] as string,
                relatedIssueId: params['relatedIssueId'] as string,
              },
              config
            )
          )
        case 'remove_dependency':
          return successResponse(
            await removeDependency(
              { issueId: params['issueId'] as string, dependencyId: params['dependencyId'] as string },
              config
            )
          )
        case 'set_criteria':
          return successResponse(
            await setCriteria(
              {
                issueId: params['issueId'] as string,
                criteria: params['criteria'] as Array<{ text: string; kind?: string; externalRef?: string }>,
              },
              config
            )
          )
        case 'mark_criterion_met': {
          const result = await markCriterionMet(
            {
              issueId: params['issueId'] as string,
              criterionId: params['criterionId'] as string | undefined,
              externalRef: params['externalRef'] as string | undefined,
              met: params['met'] as boolean,
              evidence: params['evidence'] as string | undefined,
            },
            config
          )
          return 'error' in result ? errorResponse(result as { error: string }) : successResponse(result)
        }
        case 'list_milestones':
          return successResponse(await listMilestones({}, config))
        case 'set_milestone':
          return successResponse(
            await setMilestone(
              {
                name: params['name'] as string,
                targetOn: params['targetOn'] as string | undefined,
                description: params['description'] as string | undefined,
                state: params['state'] as string | undefined,
              },
              config
            )
          )
        case 'report_agent_activity':
          return successResponse(
            await reportAgentActivity(
              {
                issueId: params['issueId'] as string,
                sessionKey: params['sessionKey'] as string,
                activity: params['activity'] as string,
                mode: params['mode'] as string | undefined,
                note: params['note'] as string | undefined,
                agentLabel: params['agentLabel'] as string | undefined,
              },
              config
            )
          )
        case 'get_forecast':
          return successResponse(await getForecast({ issueId: params['issueId'] as string }, config))
        case 'draft_health_update':
          return successResponse(
            await draftHealthUpdate(
              {
                issueId: params['issueId'] as string,
                health: params['health'] as string,
                note: params['note'] as string,
              },
              config
            )
          )
        case 'get_work_item': {
          const result = await getWorkItem(
            { issueId: params['issueId'] as string },
            config
          )
          return successResponse(result)
        }
        case 'list_comments': {
          const result = await listComments(
            {
              issueId: params['issueId'] as string | undefined,
              filename: params['filename'] as string | undefined,
              docId: params['docId'] as string | undefined,
              status: params['status'] as 'open' | 'resolved' | 'all' | undefined,
            },
            config
          )
          return successResponse(result)
        }
        case 'add_comment': {
          const result = await addComment(
            {
              issueId: params['issueId'] as string | undefined,
              filename: params['filename'] as string | undefined,
              docId: params['docId'] as string | undefined,
              body: params['body'] as string,
              quote: params['quote'] as string | undefined,
              suggestion: params['suggestion'] as string | undefined,
            },
            config
          )
          return successResponse(result)
        }
        case 'respond_to_comment': {
          const result = await respondToComment(
            {
              commentId: params['commentId'] as string,
              reply: params['reply'] as string | undefined,
              resolve: params['resolve'] as boolean | undefined,
              reopen: params['reopen'] as boolean | undefined,
            },
            config
          )
          return successResponse(result)
        }
        case 'submit_knowledge_source': {
          const result = await submitKnowledgeSource(
            {
              sourceType: params['sourceType'] as string,
              sourceRef: params['sourceRef'] as string | undefined,
              title: params['title'] as string | undefined,
              contentType: params['contentType'] as string | undefined,
              payload: params['payload'] as string | undefined,
              occurredAt: params['occurredAt'] as string | undefined,
              dedupKey: params['dedupKey'] as string | undefined,
              metadata: params['metadata'] as Record<string, unknown> | undefined,
              domain: params['domain'] as string | undefined,
            },
            config
          )
          return successResponse(result)
        }
        case 'read_knowledge_sources': {
          const result = await readKnowledgeSources(
            {
              ids: params['ids'] as string[] | undefined,
              status: params['status'] as string | undefined,
              domain: params['domain'] as string | undefined,
              limit: params['limit'] as number | undefined,
            },
            config
          )
          return successResponse(result)
        }
        case 'search_knowledge': {
          const result = await searchKnowledge(
            {
              q: params['q'] as string,
              type: params['type'] as string | undefined,
              pathPrefix: params['pathPrefix'] as string | undefined,
              limit: params['limit'] as number | undefined,
            },
            config
          )
          return successResponse(result)
        }
        case 'read_knowledge_pages': {
          const result = await readKnowledgePages(
            { paths: (params['paths'] as string[] | undefined) ?? [] },
            config
          )
          return successResponse(result)
        }
        case 'write_knowledge_pages': {
          const result = await writeKnowledgePages(
            {
              writes: (params['writes'] as KnowledgePageWrite[] | undefined) ?? [],
              sourceIds: params['sourceIds'] as string[] | undefined,
              skipped: params['skipped'] as KnowledgeSkippedSource[] | undefined,
            },
            config
          )
          return successResponse(result)
        }
        case 'list_knowledge_domains': {
          const result = await listKnowledgeDomains(config)
          return successResponse(result)
        }
        case 'get_knowledge_status': {
          const result = await getKnowledgeStatus(config)
          return successResponse(result)
        }
        case 'suggest_knowledge_domain': {
          const result = await suggestKnowledgeDomain(
            {
              slug: params['slug'] as string,
              displayName: params['displayName'] as string,
              reason: params['reason'] as string,
              description: params['description'] as string | undefined,
              sourceTypePatterns: params['sourceTypePatterns'] as string[] | undefined,
            },
            config
          )
          return successResponse(result)
        }

        // --- Project Docs ---
        case 'list_project_docs': {
          const result = await listProjectDocs(
            {
              folder: params['folder'] as string | undefined,
              query: params['query'] as string | undefined,
              kind: params['kind'] as string | undefined,
            },
            config
          )
          return successResponse(result)
        }
        case 'read_project_doc': {
          const result = await readProjectDoc(
            {
              path: params['path'] as string | undefined,
              docId: params['docId'] as string | undefined,
              versionNumber: params['versionNumber'] as number | undefined,
            },
            config
          )
          return successResponse(result)
        }
        case 'write_project_doc': {
          const result = await writeProjectDoc(
            {
              path: params['path'] as string,
              content: params['content'] as string,
              baseContentHash: params['baseContentHash'] as string | undefined,
            },
            config
          )
          return successResponse(result)
        }
        case 'move_project_doc': {
          const result = await moveProjectDoc(
            {
              path: params['path'] as string | undefined,
              docId: params['docId'] as string | undefined,
              newPath: params['newPath'] as string,
            },
            config
          )
          return successResponse(result)
        }
        case 'delete_project_doc': {
          const result = await deleteProjectDoc(
            {
              path: params['path'] as string | undefined,
              docId: params['docId'] as string | undefined,
            },
            config
          )
          return successResponse(result)
        }
        case 'set_project_doc_task': {
          const result = await setProjectDocTask(
            {
              path: params['path'] as string | undefined,
              docId: params['docId'] as string | undefined,
              lineNumber: params['lineNumber'] as number,
              checked: params['checked'] as boolean,
            },
            config
          )
          return successResponse(result)
        }
        case 'list_project_doc_versions': {
          const result = await listProjectDocVersions(
            {
              path: params['path'] as string | undefined,
              docId: params['docId'] as string | undefined,
              cursor: params['cursor'] as string | undefined,
              named: params['named'] === true,
            },
            config
          )
          return successResponse(result)
        }
        case 'restore_project_doc_version': {
          const result = await restoreProjectDocVersion(
            {
              path: params['path'] as string | undefined,
              docId: params['docId'] as string | undefined,
              versionNumber: params['versionNumber'] as number,
              baseContentHash: params['baseContentHash'] as string,
            },
            config
          )
          return successResponse(result)
        }
        case 'move_project_folder': {
          const result = await moveProjectFolder(
            {
              path: params['path'] as string,
              newPath: params['newPath'] as string,
            },
            config
          )
          return successResponse(result)
        }
        case 'delete_project_folder': {
          const result = await deleteProjectFolder({ path: params['path'] as string }, config)
          return successResponse(result)
        }
        case 'list_publish_targets': {
          return successResponse(
            await listPublishTargets({ issueId: params['issueId'] as string | undefined }, config)
          )
        }
        case 'set_publish_targets': {
          return successResponse(
            await setPublishTargets(
              {
                issueId: params['issueId'] as string,
                targets: params['targets'] as PublishTargetSelection[],
              },
              config
            )
          )
        }
        case 'list_assets': {
          return successResponse(await listAssets({ issueId: params['issueId'] as string }, config))
        }
        case 'create_post': {
          return successResponse(await createPost(params as unknown as CreatePostParams, config))
        }
        case 'get_post_status': {
          return successResponse(await getPostStatus({ postId: params['postId'] as string }, config))
        }
        case 'request_tiktok_consent': {
          const progressToken = request.params._meta?.progressToken
          const canElicit = Boolean(server.getClientCapabilities()?.elicitation?.url)
          return successResponse(
            await requestTikTokConsent(
              {
                postIds: params['postIds'] as string[] | undefined,
                requestId: params['requestId'] as string | undefined,
                waitSeconds: params['waitSeconds'] as number | undefined,
              },
              config,
              {
                elicitUrl: canElicit
                  ? async ({ message, url, elicitationId, timeoutMs, signal }) =>
                      (await server.elicitInput({ mode: 'url', message, url, elicitationId }, { timeout: timeoutMs, signal })).action
                  : undefined,
                notifyComplete: canElicit
                  ? (elicitationId) => server.createElicitationCompletionNotifier(elicitationId)()
                  : undefined,
                onProgress:
                  progressToken === undefined
                    ? undefined
                    : (done, total, message) => {
                        void extra
                          .sendNotification({
                            method: 'notifications/progress',
                            params: { progressToken, progress: done, total, message },
                          })
                          .catch(() => {})
                      },
              }
            )
          )
        }
        case 'submit_post': {
          return successResponse(
            await submitPost(
              { postId: params['postId'] as string, reviewers: params['reviewers'] as string[] | undefined },
              config
            )
          )
        }
        case 'list_posts': {
          return successResponse(
            await listPosts(
              {
                status: params['status'] as string | undefined,
                since: params['since'] as string | undefined,
                until: params['until'] as string | undefined,
                platform: params['platform'] as string | undefined,
                limit: params['limit'] as number | undefined,
              },
              config
            )
          )
        }
        case 'get_marketing_insights': {
          return successResponse(
            await getMarketingInsights(config, {
              window: params['window'] as '7d' | '30d' | '90d' | undefined,
              platform: params['platform'] as string | undefined,
              brandKitId: params['brandKitId'] as string | undefined,
              include: params['include'] as ('posts' | 'channels' | 'tags')[] | undefined,
              channel: params['channel'] as string | undefined,
            })
          )
        }
        case 'get_budget_pacing': {
          return successResponse(await getBudgetPacing(config, { month: params['month'] as string | undefined }))
        }
        case 'set_marketing_budget': {
          return successResponse(
            await setMarketingBudget(config, {
              month: params['month'] as string,
              capAmount: params['capAmount'] as number,
              currency: params['currency'] as string | undefined,
            })
          )
        }
        case 'set_stop_rule': {
          return successResponse(
            await setStopRule(config, {
              channel: params['channel'] as string,
              metric: params['metric'] as string,
              comparator: params['comparator'] as string,
              threshold: params['threshold'] as number,
              minSample: params['minSample'] as number | undefined,
              windowDays: params['windowDays'] as number | undefined,
              scope: params['scope'] as string | undefined,
              note: params['note'] as string | undefined,
            })
          )
        }
        case 'remove_stop_rule': {
          return successResponse(await removeStopRule(config, { ruleId: params['ruleId'] as string }))
        }
        case 'get_marketing_definitions': {
          return successResponse(await getMarketingDefinitions(config, { channel: params['channel'] as string | undefined }))
        }
        case 'get_marketing_report': {
          return successResponse(await getMarketingReport(config, { window: params['window'] as string | undefined }))
        }
        case 'set_marketing_benchmark': {
          return successResponse(
            await setMarketingBenchmark(config, {
              metricRef: params['metricRef'] as string,
              label: params['label'] as string | undefined,
              value: params['value'] as number,
              rangeText: params['rangeText'] as string | undefined,
              segment: params['segment'] as string | undefined,
              sourceName: params['sourceName'] as string,
              sourceUrl: params['sourceUrl'] as string,
              checkedOn: params['checkedOn'] as string,
              notes: params['notes'] as string | undefined,
              numerator: params['numerator'] as string | undefined,
              denominator: params['denominator'] as string | undefined,
              sourceType: params['sourceType'] as string | undefined,
            })
          )
        }
        case 'delete_marketing_benchmark': {
          return successResponse(await deleteMarketingBenchmark(config, { metricRef: params['metricRef'] as string }))
        }
        case 'get_verification_ledger': {
          return successResponse(
            await getVerificationLedger(config, {
              window: params['window'] as string | undefined,
              channel: params['channel'] as string | undefined,
              onlyProblems: params['onlyProblems'] as boolean | undefined,
            })
          )
        }
        case 'record_platform_read': {
          return successResponse(
            await recordPlatformRead(config, {
              channel: params['channel'] as string,
              metric: params['metric'] as string,
              from: params['from'] as string,
              to: params['to'] as string,
              value: params['value'] as number,
              sourceName: params['sourceName'] as string,
              note: params['note'] as string | undefined,
            })
          )
        }
        case 'retract_platform_read': {
          return successResponse(
            await retractPlatformRead(config, {
              readId: params['readId'] as string,
              reason: params['reason'] as string,
            })
          )
        }
        case 'propose_marketing_change': {
          return successResponse(
            await proposeMarketingChange(config, {
              title: params['title'] as string,
              type: params['type'] as string,
              hypothesis: params['hypothesis'] as string,
              reviewOn: params['reviewOn'] as string,
              signals: params['signals'] as ProposalSignal[],
              runId: params['runId'] as string | undefined,
            })
          )
        }
        case 'install_weekly_growth_workflow': {
          return successResponse(await installWeeklyGrowthWorkflow(config))
        }
        case 'get_growth_signals': {
          return successResponse(await getGrowthSignals(config))
        }
        case 'set_marketing_moment': {
          return successResponse(
            await setMarketingMoment(config, {
              key: params['key'] as string,
              name: params['name'] as string,
              date: params['date'] as string,
              leadDays: params['leadDays'] as number | undefined,
              surfaces: params['surfaces'] as Array<{ surface: string; dueOn: string }>,
            })
          )
        }
        case 'link_moment_change': {
          return successResponse(
            await linkMomentChange(config, {
              key: params['key'] as string,
              surfaceId: params['surfaceId'] as string,
              workItemId: params['workItemId'] as string,
            })
          )
        }
        case 'add_competitor': {
          return successResponse(
            await addCompetitor(config, {
              appId: params['appId'] as string,
              name: params['name'] as string,
              country: params['country'] as string | undefined,
            })
          )
        }
        case 'remove_competitor': {
          return successResponse(await removeCompetitor(config, { appId: params['appId'] as string }))
        }
        case 'set_tracked_keywords': {
          return successResponse(
            await setTrackedKeywords(config, {
              keywords: params['keywords'] as string[],
              country: params['country'] as string | undefined,
            })
          )
        }
        case 'get_ai_visibility': {
          return successResponse(await getAiVisibility(config, { weeks: params['weeks'] as number | undefined }))
        }
        case 'set_ai_questions': {
          return successResponse(
            await setAiQuestions(config, {
              questions: params['questions'] as string[],
              brandTerms: params['brandTerms'] as string[] | undefined,
            })
          )
        }
        case 'run_ai_visibility_check': {
          return successResponse(await runAiVisibilityCheck(config))
        }
        case 'create_switchback_test': {
          return successResponse(
            await createSwitchbackTest(config, {
              name: params['name'] as string,
              keywordId: params['keywordId'] as string,
              keywordText: params['keywordText'] as string,
              weeks: params['weeks'] as Array<{ weekStart: string; on: boolean }> | undefined,
              startWeek: params['startWeek'] as string | undefined,
              weekCount: params['weekCount'] as number | undefined,
              minN: params['minN'] as number | undefined,
              minLift: params['minLift'] as number | undefined,
              maxCannibalisationPct: params['maxCannibalisationPct'] as number | undefined,
            })
          )
        }
        case 'start_switchback_test': {
          return successResponse(await startSwitchbackTest(config, { id: params['id'] as string }))
        }
        case 'get_switchback_test': {
          return successResponse(await getSwitchbackTest(config, { id: params['id'] as string }))
        }
        case 'list_switchback_tests': {
          return successResponse(await listSwitchbackTests(config))
        }
        case 'import_marketing_changes': {
          return successResponse(
            await importMarketingChanges(config, {
              filePath: params['filePath'] as string,
              source: params['source'] as string | undefined,
            })
          )
        }
        case 'get_creator_results': {
          return successResponse(
            await getCreatorResults(config, {
              creatorId: params['creatorId'] as string,
              from: params['from'] as string | undefined,
              to: params['to'] as string | undefined,
            })
          )
        }
        case 'create_tracked_link': {
          return successResponse(
            await createTrackedLink(config, {
              kind: params['kind'] as string,
              family: params['family'] as string,
              token: params['token'] as string,
              label: params['label'] as string | undefined,
              workItemId: params['workItemId'] as string | undefined,
            })
          )
        }
        case 'list_tracked_links': {
          return successResponse(
            await listTrackedLinks(config, {
              kind: params['kind'] as string | undefined,
              workItemId: params['workItemId'] as string | undefined,
              withPerformance: params['withPerformance'] as boolean | undefined,
            })
          )
        }
        case 'tag_message': {
          return successResponse(
            await tagMessage(config, {
              message: params['message'] as string,
              targetKind: params['targetKind'] as string,
              targetRef: params['targetRef'] as string,
              label: params['label'] as string | undefined,
            })
          )
        }
        case 'untag_message': {
          return successResponse(
            await untagMessage(config, {
              targetKind: params['targetKind'] as string,
              targetRef: params['targetRef'] as string,
            })
          )
        }
        case 'list_promises': {
          return successResponse(
            await listPromises(config, {
              from: params['from'] as string | undefined,
              to: params['to'] as string | undefined,
            })
          )
        }
        case 'get_post_analytics': {
          return successResponse(
            await getPostAnalytics({ postId: params['postId'] as string, since: params['since'] as string | undefined }, config)
          )
        }
        case 'list_top_posts': {
          return successResponse(
            await listTopPosts(
              {
                metric: params['metric'] as string | undefined,
                platform: params['platform'] as string | undefined,
                since: params['since'] as string | undefined,
                limit: params['limit'] as number | undefined,
              },
              config
            )
          )
        }
        case 'submit_review': {
          return successResponse(
            await submitReview(
              {
                postId: params['postId'] as string,
                verdict: params['verdict'] as string,
                summary: params['summary'] as string | undefined,
              },
              config
            )
          )
        }
        case 'upload_asset': {
          return successResponse(
            await uploadAsset(
              {
                issueId: params['issueId'] as string,
                filePath: params['filePath'] as string | undefined,
                url: params['url'] as string | undefined,
                mediaIds: params['mediaIds'] as string[] | undefined,
                type: params['type'] as string | undefined,
                label: params['label'] as string | undefined,
                width: params['width'] as number | undefined,
                height: params['height'] as number | undefined,
                durationSeconds: params['durationSeconds'] as number | undefined,
              },
              config
            )
          )
        }
        case 'complete_manual_publish': {
          return successResponse(
            await completeManualPublish(
              {
                issueId: params['issueId'] as string,
                targetId: params['targetId'] as string,
                permalink: params['permalink'] as string,
                publishedAt: params['publishedAt'] as string | undefined,
              },
              config
            )
          )
        }
        case 'retry_failed_publish_targets': {
          return successResponse(
            await retryFailedPublishTargets({ issueId: params['issueId'] as string }, config)
          )
        }
        case 'get_brand_kit': {
          return successResponse(await getBrandKit({ kitId: params['kitId'] as string | undefined }, config))
        }
        case 'create_brand_kit': {
          return successResponse(await createBrandKit(params as unknown as CreateBrandKitParams, config))
        }
        case 'update_brand_kit': {
          return successResponse(await updateBrandKit(params as unknown as UpdateBrandKitParams, config))
        }
        case 'upload_brand_image': {
          return successResponse(await uploadBrandImage(params as unknown as UploadBrandImageParams, config))
        }
        case 'list_creative_media': {
          return successResponse(await listCreativeMedia(params as unknown as ListCreativeMediaParams, config))
        }
        case 'list_creatives': {
          return successResponse(
            await listCreatives(
              { state: params['state'] as string | undefined, brandKitId: params['brandKitId'] as string | undefined },
              config
            )
          )
        }
        case 'delete_media': {
          return successResponse(await deleteMedia({ mediaId: params['mediaId'] as string }, config))
        }
        case 'delete_creative': {
          return successResponse(await deleteCreative({ creativeId: params['creativeId'] as string }, config))
        }
        case 'get_creative': {
          return successResponse(await getCreative({ creativeId: params['creativeId'] as string }, config))
        }
        case 'create_creative': {
          return successResponse(await createCreative(params as unknown as CreateCreativeParams, config))
        }
        case 'update_creative': {
          return successResponse(await updateCreative(params as unknown as UpdateCreativeParams, config))
        }
        case 'upload_creative_media':
        case 'upload_creative_photo': {
          const upload = name === 'upload_creative_media' ? uploadCreativeMediaAny : uploadCreativePhoto
          return successResponse(
            await upload(
              {
                filePath: params['filePath'] as string | undefined,
                url: params['url'] as string | undefined,
                label: params['label'] as string | undefined,
                source: params['source'] as string | undefined,
                licence: params['licence'] as string | undefined,
                aiGenerated: params['aiGenerated'] as boolean | undefined,
                ...(name === 'upload_creative_media'
                  ? {
                      files: params['files'] as BatchFileSpec[] | undefined,
                      folder: params['folder'] as string | undefined,
                      glob: params['glob'] as string | undefined,
                      labelTemplate: params['labelTemplate'] as string | undefined,
                    }
                  : {}),
              },
              config
            )
          )
        }
        case 'render_creative': {
          // A MOTION render runs past a minute. When the client asked for progress, each render log line
          // goes out as a progress notification, so clients that time out idle tool calls (60s is common)
          // see a live call instead of giving up on it.
          const progressToken = request.params._meta?.progressToken
          let step = 0
          const onProgress = progressToken === undefined
            ? undefined
            : (message: string) => {
                step += 1
                void extra.sendNotification({
                  method: 'notifications/progress',
                  params: { progressToken, progress: step, message },
                }).catch(() => {})
              }
          return successResponse(
            await renderCreativeTool(
              {
                creativeId: params['creativeId'] as string,
                previewOnly: params['previewOnly'] as boolean | undefined,
                renderer: params['renderer'] as string | undefined,
                workflowRunId: params['workflowRunId'] as string | undefined,
              },
              config,
              onProgress
            )
          )
        }
        case 'preview_creative': {
          const result = await previewCreative(
            { creativeId: params['creativeId'] as string, uiOverlay: params['uiOverlay'] as UiOverlay | undefined },
            config
          )
          if (result.image) {
            return imageResponse(result.image, {
              renderId: result.renderId,
              state: result.state,
              url: result.url,
              note: result.note,
              ...(result.checks ? { checks: result.checks, passed: result.passed } : {}),
              ...(result.overlaySheets ? { overlaySheets: result.overlaySheets } : {}),
            })
          }
          return successResponse(result)
        }
        case 'generate_creative_image': {
          const progressToken = request.params._meta?.progressToken
          let step = 0
          const onProgress = progressToken === undefined
            ? undefined
            : (message: string) => {
                step += 1
                void extra.sendNotification({
                  method: 'notifications/progress',
                  params: { progressToken, progress: step, message },
                }).catch(() => {})
              }
          try {
            const { image, ...meta } = await generateCreativeImage(params as unknown as GenerateCreativeImageParams, { log: onProgress })
            return image ? imageResponse(image, meta) : successResponse(meta)
          } catch (err) {
            if (!(err instanceof CodexConfirmationRequired)) throw err
            return errorResponse({
              code: 'CODEX_CONFIRMATION_REQUIRED',
              error: "No OpenAI API key is configured. Codex can make this image on the person's ChatGPT plan, but each image uses part of the weekly Codex allowance, which is shared with coding.",
              options: [
                { choice: 'set-api-key', how: 'conductor config set-openai-api-key <key> (or OPENAI_API_KEY), then call again', cost: 'billed per image, more at larger sizes' },
                { choice: 'use-codex', how: 'call again with useCodex: true', cost: 'Codex weekly allowance' },
                { choice: 'skip', how: 'use a library photo instead' },
              ],
              nextStep: 'Ask the person which they want. Only if they choose Codex, call again with useCodex: true.',
            })
          }
        }
        case 'generate_creative_video': {
          const progressToken = request.params._meta?.progressToken
          let step = 0
          const onProgress = progressToken === undefined
            ? undefined
            : (message: string) => {
                step += 1
                void extra.sendNotification({
                  method: 'notifications/progress',
                  params: { progressToken, progress: step, message },
                }).catch(() => {})
              }
          try {
            const { image, ...meta } = await generateCreativeVideo(params as unknown as VideoParams, { log: onProgress })
            return image ? imageResponse(image, meta) : successResponse(meta)
          } catch (err) {
            if (!(err instanceof VideoError)) throw err
            return errorResponse({ code: err.code, error: err.message, ...err.details })
          }
        }
        case 'generate_voice_line': {
          try {
            return successResponse(await generateVoiceLine(params as unknown as VoiceParams))
          } catch (err) {
            if (!(err instanceof VoiceError)) throw err
            return errorResponse({ code: err.code, error: err.message, ...err.details })
          }
        }
        case 'compose_slideshow': {
          const result = await composeSlideshowTool(params as unknown as ComposeSlideshowParams, { config })
          if (!result.ok) return errorResponse(result)
          const { image, ...meta } = result
          return image ? imageResponse(image, meta) : successResponse(meta)
        }
        case 'compose_video': {
          const progressToken = request.params._meta?.progressToken
          let step = 0
          const onProgress = progressToken === undefined
            ? undefined
            : (message: string) => {
                step += 1
                void extra.sendNotification({
                  method: 'notifications/progress',
                  params: { progressToken, progress: step, message },
                }).catch(() => {})
              }
          const result = await composeVideoTool(params as unknown as ComposeVideoParams, { log: onProgress })
          if (!result.ok) return errorResponse(result)
          const { image, ...meta } = result
          return image ? imageResponse(image, meta) : successResponse(meta)
        }
        case 'preview_creative_draft': {
          const progressToken = request.params._meta?.progressToken
          let step = 0
          const onProgress = progressToken === undefined
            ? undefined
            : (...args: unknown[]) => {
                step += 1
                void extra.sendNotification({
                  method: 'notifications/progress',
                  params: { progressToken, progress: step, message: args.map(String).join(' ') },
                }).catch(() => {})
              }
          const result = await previewCreativeDraft(params as unknown as PreviewCreativeDraftParams, config, { log: onProgress })
          if (!result.ok) {
            return errorResponse({
              error: result.error,
              ...(result.status ? { status: result.status } : {}),
              ...(result.violations ? { violations: result.violations } : {}),
              rendered: false,
              ...(result.draftDir ? { draftDir: result.draftDir } : {}),
            })
          }
          const { image, ...meta } = result
          return image ? imageResponse(image, meta) : successResponse(meta)
        }
        case 'commit_creative_draft': {
          return successResponse(
            await commitCreativeDraft(
              {
                draftDir: params['draftDir'] as string,
                source: params['source'] as string | undefined,
                licence: params['licence'] as string | undefined,
                aiGenerated: params['aiGenerated'] as boolean | undefined,
                photoChecked: params['photoChecked'] as boolean | undefined,
                tags: params['tags'] as Record<string, string> | undefined,
              },
              config
            )
          )
        }
        case 'attach_slideshow_spec': {
          const result = await attachSlideshowSpec(params as unknown as AttachSlideshowSpecParams, config)
          return result.ok ? successResponse(result) : errorResponse(result)
        }
        case 'update_creative_slide_text': {
          return successResponse(await updateCreativeSlideText(params as unknown as UpdateCreativeSlideTextParams, config))
        }
        case 'attach_creative_to_post': {
          const attached = await attachCreativeToPost(
            {
              creativeId: params['creativeId'] as string,
              postId: params['postId'] as string | undefined,
              workItemId: params['workItemId'] as string | undefined,
              renderId: params['renderId'] as string | undefined,
              ignoreSafeZone: params['ignoreSafeZone'] as boolean | undefined,
            },
            config
          )
          return attached['code'] === 'SAFE_ZONE_TEXT' ? errorResponse(attached as { error: string }) : successResponse(attached)
        }
        case 'create_experiment': {
          return successResponse(
            await createExperiment(
              {
                creativeId: params['creativeId'] as string,
                metric: params['metric'] as string | undefined,
                windowHours: params['windowHours'] as number | undefined,
              },
              config
            )
          )
        }
        case 'upload_project_doc_image': {
          const result = await uploadProjectDocImage(
            {
              path: params['path'] as string | undefined,
              docId: params['docId'] as string | undefined,
              filePath: params['filePath'] as string,
            },
            config
          )
          return successResponse(result)
        }
        default:
          return errorResponse(`Unknown tool: ${name}`)
      }
    } catch (err) {
      if (err instanceof ApiError) {
        return errorResponse({ error: err.message, status: err.status, code: err.code, title: err.title })
      }
      const message = err instanceof Error ? err.message : String(err)
      return errorResponse(message)
    }
  }

  // The OCR worker (safe-zone checks) stays warm for the session and is stopped when the client disconnects,
  // so the process can exit.
  server.onclose = () => {
    void closeOcr().catch(() => {})
  }
  const transport = new StdioServerTransport()
  await server.connect(transport)
  // Background, once, after connect: never delays or breaks startup. The first-run document upgrade moves
  // the old daemon's queued document writes aside BEFORE the replay starts, on every start (a daemon left
  // on the old version keeps queueing). The replay skips any such entry the step could not move, so it
  // runs regardless. The local-file check then runs GET-only, once.
  void (async () => {
    await runQueueUpgrade(getConfig)
    await replayQueuedMcpCalls(getConfig)
    await scanDifferingDocuments(getConfig)
  })()
}

// Only auto-run if executed directly
if (import.meta.url === new URL(process.argv[1], 'file:').href) {
  runMcpServer().catch((err) => {
    process.stderr.write(`Fatal error: ${String(err)}\n`)
    process.exit(1)
  })
}
