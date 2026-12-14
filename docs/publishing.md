# Publishing

How a Post gets from a draft to something live on a platform — and how it works when there is no
platform integration at all.

The pipeline is defined by a **lifecycle Workflow**, not by anything hardcoded. `MARKETING` is the
built-in one (`schema/examples/marketing.workflow.json`): noun `Post`, `default_view: calendar`,
`asset_types` naming the four publishable platforms. Any Workflow declaring an asset type named for a
publishable platform gets the whole pipeline; a Workflow that does not (`ENGINEERING`, which declares
`github_pr`) never sees it.

## The shape

```
DRAFT ──► IN_REVIEW ──► APPROVED ──► SCHEDULED ──► PUBLISHED
              ▲   │         │            │    └──► FAILED ──┐
              └───┘         │            │                  │
        CHANGES_REQUESTED   └────────────┘◄─────────────────┘
                              (unschedule / retry)
```

`IN_REVIEW → APPROVED` is the review-gated edge. Every publishing rule is enforced there **and on every
edge into the scheduled status** (`APPROVED → SCHEDULED`, `FAILED → SCHEDULED`): a Post approved with
time to spare and scheduled once its fire time had crept inside the floor used to enter Scheduled
unvalidated and then sit forever, because the native hand-off refused it. Edges *out of* Scheduled
("Unschedule") are never gated, so a human can always pull a post back. Passing a gate edge requires:

- at least one **publish target** selected,
- at least one uploaded media file,
- a fire time far enough out for every selected destination, with an IANA timezone — the floor is the
  longest lead any of them needs (Facebook's native scheduler wants **10 minutes**, an app-managed
  Instagram or TikTok destination one minute, YouTube and a manual destination only "in the future"),
  and ten minutes while no destination is selected yet,
- media on **every** target, which each selected platform will actually accept and can publish as one
  post (`MediaTargetValidator`),
- for an API TikTok target: a privacy level, and the creator's recorded consent (given by the creator themselves in their own browser; see [TikTok consent](#tiktok-consent-from-mcp)).

**Approve, and the rest is automatic.** MARKETING declares `trigger: review_approved` on
`IN_REVIEW → APPROVED` and `APPROVED → SCHEDULED`, so the moment a reviewer approves, the Post is approved
*and* scheduled — native hand-offs included — in the same request. The review response carries
`autoTransition` saying how far it got. If the gate refuses a hop (the fire time crept inside the floor
while the review was pending, say) the approval still stands, the Post stays put, `blockedReason` names
the problem, and the Publishing channel gets an `AUTO_TRANSITION_BLOCKED` notification; fix the Post and
take the edge — nobody has to approve again. Approving over the API works with a **user** API key held by
an assigned member holding the Reviewer role, or an Admin; a member can hold Editor and Reviewer together,
and self-approval counts unless the transition sets `requireIndependentReviewer` (see
[workflows](workflows.md#review-gate-requireindependentreviewer)). A
project-scoped key is refused with a 403 rather than a 500.

**Ask before you move.** `GET …/work-items/{id}/publish-preflight` runs the same validators without
transitioning and returns every blocker and warning with a stable `code`, the next gate move, whether a
review currently satisfies the gate, whether the creator's consent stands, and `earliestFireTime` — "as
soon as possible" for the current destinations, which a client sets as `scheduledFor` rather than
guessing a lead. The 422 a refused transition throws is the same list, so what a client shows beforehand
and what the transition says cannot disagree.

### Publish as soon as it's approved

A Post does not have to carry a date. With `publishOnApproval: true` (`PATCH …/work-items/{id}`, the
compose card's checkbox, or `create_post`'s flag) the gate skips its two fire-time checks
(`NO_FIRE_TIME`, `FIRE_TIME_TOO_SOON`), and the moment the Post enters its scheduled status the server
stamps `scheduledFor` with `earliestFireTime` for its destinations at that instant — the same number the
preflight would have reported. Leaving the scheduled status (an unschedule, an edit-revert) forgets the
stamped time again, so a re-approval computes a fresh one rather than re-using a slot that is now in the
past. The flag is part of the *schedule*, not the bundle: turning it on or off — like moving `scheduledFor`
itself — never reverts the Post or voids its approval, in review, once approved, or once scheduled (see
"Content freezes when it goes for review" below). The stamped time was never in the bundle hash to begin
with; now neither is anything else about the schedule. On a Workflow whose approval takes the Post straight
through to scheduled (`"trigger": "review_approved"` on both edges, as in the seeded MARKETING lifecycle),
the reviewer's approval is the publish button.

### Which status is "scheduled"

The two edges out of it into the published and the failed status are the pipeline's own: the roll-up
takes them once every destination has reported. They are not offered in a status menu and a person
cannot take them; a by-hand destination is finished from its own row, and that roll-up moves the Post.

A publishing Workflow names the status its Posts wait in with `publishes_from` (MARKETING:
`"publishes_from": "SCHEDULED"`). The pollers dispatch from it, the validators guard every entry into it,
and everything from it onward is frozen. A snapshot pinned before the field existed falls back to a status
literally named `SCHEDULED`, so existing Posts keep dispatching. Publishing a definition whose
`asset_types` name a platform but that has neither is refused.

### A lifecycle with no review gate

`schema/examples/marketing-autopilot.workflow.json` is MARKETING with the review removed:
`DRAFT → SCHEDULED → PUBLISHED | FAILED`, `FAILED → SCHEDULED` to retry, `SCHEDULED → DRAFT` to pull a post
back. Because the schedule edge is a gate, it is validated exactly as MARKETING's approval is; because the
scheduled region freezes content, a scheduled Post refuses edits and names "unscheduled" as the way out
rather than a reviewer's send-back. Import it with `create_workflow` for a project whose agent is trusted
to publish without a human in the loop. It is not seeded by default.

## Content freezes when it goes for review

Everything a review is actually about — the caption, the media, the destinations — is frozen from the
moment the item enters its review status, and stays frozen through Approved, Scheduled and Published.
The only way to change any of it is for a reviewer to send it back; from Changes Requested the author has
the pen again.

**The schedule is not part of that freeze.** `scheduledFor`, `scheduleTimezone` and `publishOnApproval`
may all change while a Post is In Review, Approved or Scheduled, without sending it back for changes and
without touching its approval — a reviewer signs off on what goes out and where, not on when. Moving a
Post's time is a normal, always-available edit at every one of those statuses.

This is not merely tidiness. It was briefly the other way, and the gap was real: an author could rewrite
the caption while a reviewer was reading, and the approval that reviewer then gave — for what they had
read — attached to something else. Freezing at submit means an approval always describes the thing that
was approved, and "send it back" is the reviewer's decision rather than the author's. The same logic never
applied to the schedule — a reviewer approves the post going out, not the clock it goes out on — so it was
carved back out.

The rule is derived from the Workflow, not hardcoded: the freeze covers the review status and everything
reachable past the gate, so Draft and Changes Requested stay editable and a Workflow with no review gate
freezes nothing. Within that freeze, the schedule is the one field that is always exempt.

Everything after approval is bound to what was approved. `reviews.bundle_hash` is a SHA-256 over the
caption, targets and uploaded assets — deliberately not the schedule — so changing the caption, adding or
dropping a destination, or swapping media reverts the Post to review and revokes anything already handed
to a platform; moving the schedule touches none of it.

**One internal exception: a Creative's slide-text edit.** When someone fixes the text on a slideshow Creative,
every Post that uses it is re-pointed at the re-rendered slides even though media is frozen (`CreativeEditPropagator`;
see [Creatives](creatives.md)). This is not a loophole in the freeze, it reopens the review: the move passes an
internal-only `FreezeBypass` that no request can set (the public attach endpoint and the target editor still
refuse a frozen Post), and the same transaction sends the Post back the way any bundle edit would. Approved and
Scheduled Posts are unscheduled (a native hand-off is revoked first) and go back to the review status with a new
round; an In Review Post stays and opens a new round; a Draft or Changes Requested Post is simply updated; a
Published Post is never touched, and neither is a partly published one (any destination already `PUBLISHED`,
whatever the Post's status reads, such as Failed after one account went live): what is live cannot be taken back. The new assets change the bundle hash, so no earlier approval can stand over the
new slides. Each move is recorded in `post_content_change` (text diff, who, status and round before and after) and
read back on the Post page.

**Reviewer fix.** A reviewer of a Post that is In Review may fix a typo in the slideshow's text without sending the
Post back. That edit stays in the same review round: the status and round do not move, and the change is logged on
that round with `reviewRoundBefore == reviewRoundAfter`. Approvals already given in the round were bound to the old
bundle hash, so they stop counting (the review list shows them as not current) and the gate ignores them; the
reviewer's next approval binds the new hash and counts. Other Posts that use the same Creative are not "in this
reviewer's round": they get the normal treatment above, a new round or back to review. Because of that, a reviewer
who is not a project editor (ADMIN or CREATOR) may only make the fix when no other Post using the Creative would go
back to review (Approved or Scheduled): otherwise the save is refused with `slideTextEditNeedsEditor` ("Ask an
editor to make this change"), and the preview (`affected-posts`) says so in `blockedReason`. An editor is not
restricted. The fix needs the caller to be one of the Post's reviewers; an editor who is not one makes an ordinary
edit (a new round).

**Re-timing a Scheduled Post moves it in place.** A Post already in its scheduled status is live on its
destinations — a native-lane target may already be `HANDED_OFF` to Facebook or YouTube. Changing its
schedule there re-times it rather than reverting it: the new time is validated with the same gate a
transition into the scheduled status uses (so a time that has crept inside a destination's floor is
refused, 422, with the gate's own message), the current hand-offs are revoked, and the Post re-enters its
scheduled status — reviving revoked destinations, restamping every target's fire time, and re-arming
publish tasks, all inside the one request. A revoked destination is not lost: it comes back to `PENDING`
under a fresh idempotency key and is handed off again once the request commits. Outside the scheduled
status (Draft, In Review, Changes Requested, Approved), a schedule change just applies — there is nothing
live to re-time yet. A **terminal** Post (Published) refuses a schedule change outright, the same way it
refuses every other edit: its record is done.

## App credentials

A publishing connector authenticates to its platform as an **OAuth app**, and who owns that app differs
per platform. `OAuth2Connector.appOwnership()` names which of three models applies.

**`DEPLOYMENT_ONLY`, for TikTok, Meta, YouTube and Pinterest.** Conductor registers one app per platform and gets it
reviewed once; every workspace then authorizes its own account through that app. This is the model both
platforms are built around: the app is granted its scopes once, and each user separately grants the app
access to their account. It is also the only model that works. TikTok caps an unaudited client at
private-only posting and a handful of users per day, so a per-workspace app would need a per-workspace
audit, and an app whose only purpose is posting to its own owner's account is precisely what TikTok
declines to approve.

The credentials come from the deployment environment (`TIKTOK_CLIENT_KEY`/`TIKTOK_CLIENT_SECRET`,
`META_APP_ID`/`META_APP_SECRET`, `YOUTUBE_OAUTH_CLIENT_ID`/`YOUTUBE_OAUTH_CLIENT_SECRET`, `PINTEREST_APP_ID`/`PINTEREST_APP_SECRET`; Pinterest's redirect URI is `<OAUTH_CALLBACK_BASE_URL>/api/v1/oauth/callback`), bound from Secret Manager in `backend-cd.yml`. A workspace has nothing
to enter and no way to override it: the app-credential endpoints refuse writes for these connectors, and
the status they report carries neither the client id nor the secret's last four characters. That last
part matters because the integrations list and catalog are readable by any project **member**, not just
an admin, so returning Conductor's own app identifiers there would hand them to every tenant.

**YouTube follows the same model**, for three reasons. Google keeps videos uploaded through a YouTube API
project private until that project passes a YouTube API Services audit, so the audit belongs to one
Conductor project rather than to each workspace. Quota is per API project, and uploads have their own
small bucket (about 100 a day) that the whole deployment shares. And a Google API project holds one OAuth
client per use, so YouTube has its own client, in a Google Cloud project separate from the
`GOOGLE_OAUTH_*` client that Search Console and GCP Billing share. Members just click Authorize and sign
in with Google; each connection is one channel, chosen in Google's account picker.

**`WORKSPACE_ONLY`** is still an available ownership mode, with no connector using it today. A project
admin would enter the client id (public, shown back in full) and the client secret (stored under the
same KMS envelope as every other Integrations secret, and never returned, only its last four characters)
at **Settings → Integrations → *connector***, and **Verify** probes the provider. Until a pair is stored
the connector is offered but not connectable, and its card says so rather than sending anyone into a
consent flow that would fail. Choose it only where the platform grants verification to a single OAuth
client per workspace.

**`WORKSPACE_OR_DEPLOYMENT`, the default, for Google Search Console and GCP Billing.** They inherit the
deployment's `GOOGLE_OAUTH_CLIENT_ID`/`_SECRET` and a workspace may store its own pair to override it.
The credential is keyed on the connector, so YouTube leaving that shared client took nothing away from
them.

Two consequences worth knowing:

- **Consent, exchange and completion all run as the same app.** The credentials resolved when the
  consent URL is built are carried through the token exchange and into the connector's completion hook,
  which is what Meta's long-lived token swap authenticates with. Nothing re-reads them halfway.
- **Clearing a credential takes the connector offline for new connections.** Only a connector whose ownership allows
  a workspace credential (`WORKSPACE_OR_DEPLOYMENT` or `WORKSPACE_ONLY`) can be cleared. Connections that already exist keep working on their stored tokens
  until a refresh needs the app again.

## Publish targets and lanes

A **publish target** is one row per (Post, platform, account): the durable anchor the pipeline hangs
off, carrying the globally unique idempotency key that makes publishing at-most-once. A single Meta
connection yields two targets (a Facebook one and an Instagram one), which is why uniqueness is on the
(work item, platform, connection) triple.

Each target has a **lane**, which decides who does the posting:

| Lane | Who publishes | Platforms | At fire time |
|---|---|---|---|
| `NATIVE` | The platform's own scheduler | Facebook, YouTube | Conductor hands the post and its time over ahead of the window and stops being involved |
| `APP_MANAGED` | Conductor | Instagram, TikTok, Pinterest | Conductor holds the post and calls the platform when it comes due |
| `MANUAL` | A person | all five | Conductor calls nothing; the target is flagged for a human |

A native hand-off waits until the fire time is within the platform's maximum lead: 75 days for a Facebook
feed post, 29 for a reel, and **24 hours for YouTube**. YouTube accepts any `publishAt`, but the hand-off
*is* the video upload, and YouTube caps how many videos a channel may upload in a rolling 24 hours
(`uploadLimitExceeded`, a 400). Uploading the day before keeps a batch scheduled weeks ahead within that cap.

Automated targets are derived from the project's ACTIVE connections — connect an account and it
appears, disconnect it and it stops being offered. A manual target is derived from nothing and is
always offered, one per platform.

**Disconnecting a YouTube connection also revokes Conductor's Google grant** (YouTube Developer
Policies and Google's OAuth review expect it), so the app leaves the user's Google Account connections.
The revoke is sent after the disconnect commits and is best-effort: a failure is logged and never blocks
the disconnect. It is skipped if the same channel is still connected in another workspace, because Google
revokes per grant and would break that connection too, and it never runs on a duplicate-row merge for the
same reason. See `OAuthRevocationService`.

## Over MCP

An agent drives the whole pipeline with four tools, in the shape Blotato made familiar:
`list_publish_targets` (accounts, by name, each with the formats and `optionKeys` it accepts) →
`create_post` (caption, media from paths or URLs, destinations by account name and `format` — feed,
reel or story — fire time, reviewers — one call) → `get_post_status` (status, every destination's
outcome and format, the gate's blockers, review and consent state) → `submit_review` (as an assigned
user key of an assigned member with the Reviewer role (or an Admin); approval schedules the Post). `submit_post`, `list_posts`, `list_assets`,
`set_publish_targets`, `upload_asset`, `retry_failed_publish_targets` and `complete_manual_publish`
cover the rest. `format` defaults to `feed` and is omitted from a response when it is feed, to keep
the common case's output small. Giving a story target several media and no `assetIds` resolves to the
first file rather than guess a story sequence was meant, with a warning saying so (pass `assetIds`, up to 7 in order, to post a sequence); a captionOverride on a story
target gets its own warning, since the platform drops it. Nothing is decided client-side that the
server also decides: the asset type comes from the Workflow, the fire time from the preflight's
`earliestFireTime`, the readiness from the preflight. The one thing no tool does is record TikTok
consent — that stays a human act in the creator's own browser. `request_tiktok_consent` only hands the
person the link (see [TikTok consent](#tiktok-consent-from-mcp)).

## TikTok consent from MCP

TikTok requires the creator to consent personally to each Direct Post: they see the preview and the
destination account, pick a privacy level and the interaction switches, and confirm. No tool records
that, and the backend refuses it from any API key, project key or run token.

`request_tiktok_consent({postIds?, requestId?, waitSeconds?})` makes it one trip for many Posts. It asks
the backend for a consent request (24 hours, bound to the user the API key belongs to) and returns
`consentUrl`, a page that works only for that user's own login. Where the MCP client supports URL
elicitation the link is offered as a prompt; otherwise (common) the tool returns the link as text, the
agent shows it to the person, and a second call with `requestId` waits (polling every 5 seconds, 600 s by
default) until every Post is `VALID`. `postIds` takes Work Item ids or display ids; omit it for every Post
pending consent.

`create_post` drops the human-only TikTok keys (`privacyLevel`, `disableComment`, `disableDuet`,
`disableStitch`, `brandContentToggle`, `brandOrganicToggle`) with a warning, and the backend refuses them
from a machine credential.

**Open question for TikTok's audit:** nothing in TikTok's guidelines says whether consent may be given at
schedule time rather than at the moment of posting. Ask TikTok in the audit submission whether that is
acceptable.

## The manual lane

A manual destination is how a Post publishes with **no integration at all** — a project still waiting
on platform App Review, one posting through a personal account, or anything on a surface (a Story,
say) that no API reaches.

It is not a way around the pipeline. A manual Post goes through the same review gate, the same media
rules, the same schedule and the same calendar. The only thing a human takes over is the posting.

1. **Select it.** In *Destinations* on the Post, tick e.g. "TikTok (manual)". Over MCP:
   `set_publish_targets` with `{platform: "tiktok"}` and no `connectionId`.
2. **Approve and schedule** as normal.
3. **At fire time** the target moves `PENDING → AWAITING_MANUAL`. *Publishing results* shows it as
   **Post it now** and asks for the link.
4. **Post it yourself**, then record the live URL — the form on the Post, or
   `complete_manual_publish` over MCP. The URL is required: with no platform to ask, it is the only
   record the destination ever went out.

The target then moves to `PUBLISHED` exactly as an API one does: same destination Asset recorded, same
roll-up of the Post, same link on the calendar and the list. A manual publish is not a second class of
result.

Two rules worth knowing:

- **An automated target cannot be marked published by hand.** It has a poller that will publish it and
  report the real outcome; declaring it published would strand a post still queued to go out. Drop it
  with `set_publish_targets` instead.
- **Before TikTok's audit, an automated TikTok target may end up waiting on a person too.** TikTok lets
  an unaudited app post directly only to private accounts; when it refuses, Conductor uploads to the
  creator's TikTok inbox instead and the row moves to `AWAITING_MANUAL` with the reason, finished the same
  way as a manual target once the creator has posted the draft from the app.
- **TikTok's privacy-level and consent gates do not apply to a manual target**, and only to a manual
  one. Both exist because Conductor would be posting on the creator's behalf; on this lane the creator
  is in TikTok's own composer, seeing TikTok's own preview. An `APP_MANAGED` TikTok target alongside a
  manual one still trips both.

`AWAITING_MANUAL` counts as in-flight, so a Post waiting on a person is not rolled up as failed, and
unscheduling stands a flagged target back down to `PENDING`.

> The publishing pollers are off on the `local` profile
> (`conductor.post-publish.enabled=false`), so nothing fires — including the manual flagging pass.
> Run with `-Dconductor.post-publish.enabled=true` to exercise them on a laptop; the `local` profile's
> connectors are stubs, so nothing reaches a real platform.

## Per-target caption and media

A Post's media files are links to the Media library (see [creatives.md](creatives.md#media-library-page)):
an uploaded file also becomes a Media row, and `POST /work-items/{id}/assets/from-media` (MCP
`upload_asset({mediaIds})`, the UI's "From media") adds library files without uploading. Media blocked
in the library raises the `MEDIA_BLOCKED` blocker on any target using it (a file counts when it links the
blocked item or shares its storage path, as a Creative's render frame does). Blocking is also checked at
publish time: a Post already approved and scheduled whose media is blocked afterwards does not go out;
that target fails without calling the platform, with "<label> is blocked in Media — remove it from this
post, then retry.", and shows like any other failed target (retry once the file is removed).

A Post has one caption and one set of uploaded media, and by default every destination publishes all of
it. That default is a real behaviour, not just an initial value: an **inheriting** destination keeps
following the Post as files are added and removed.

Any destination can be given its own instead. On the Post, open the destination's row in *Destinations*
(the chevron) for a caption box and an ordered picker over the Post's own files; over MCP the same
thing is `captionOverride` and `assetIds` on `set_publish_targets`. Both are optional, and leaving them
out is what inherits.

Two rules follow from that, and they are the ones people trip over:

- **Order is content.** Instagram crops every carousel item to the first item's aspect ratio and TikTok
  takes a photo post's cover from the first image, so re-ordering a selection changes the post — and,
  like any other bundle edit, sends an approved Post back for review.
- **Selecting is set-replace, everywhere.** `set_publish_targets` sends the complete selection, so a
  target re-sent without `captionOverride` or `assetIds` has them cleared. The UI re-sends every
  destination's content on every save for exactly this reason.

A destination that chose files which were later deleted is **not** the same as one that never chose:
it has no media, and the approval gate says so rather than quietly publishing the whole Post there.
Deleting media is only possible before review, so this can never rewrite an approved bundle.

## Formats

A target doesn't just pick a platform and an account — on Facebook and Instagram it also picks a
**format**, which is the shape of the surface it publishes to, not just a media constraint. `feed`
is the default and needs nothing said. `set_publish_targets` and `create_post`'s `targets[]` take it
as `format: "feed" | "reel" | "story"`; a value a platform doesn't offer (`formats` on that account's
row in `list_publish_targets`) is refused at selection, before anything is uploaded.

- **Feed** is the platform's ordinary post: an image, a video, or a carousel/photo set. Every
  platform offers it, and it's what "just publish this" means with nothing else said.
- **Reel** is one vertical video, Facebook or Instagram only. Facebook now turns every Page video
  into a Reel regardless of which format was asked for (`FACEBOOK_VIDEO_IS_REEL`, a warning, not a
  refusal) — there is no longer a plain "video post" on Facebook. Facebook reels schedule at most
  **29 days** ahead (its Reels endpoint's own ceiling, tighter than the feed's); Instagram reels
  have no such cap. A reel that isn't close to vertical still publishes — `REEL_ASPECT` warns rather
  than blocks, the same way a mixed-aspect carousel does.
- **Story** is one image or clip, or on Instagram and Facebook a **story sequence** of up to 7. It **takes
  no caption** — the platform drops it even if one is sent (`STORY_CAPTION_IGNORED`, a warning) — and
  each story expires 24 hours after it goes out. Neither platform can schedule a story the way they
  schedule a feed post or a reel, so a story's lane is `APP_MANAGED` even on an otherwise `NATIVE`
  (Facebook) connection, and Conductor holds it and fires it itself at the fire time — with the same
  **1-minute** lead an app-managed destination always needs, not Facebook's native 10 minutes.
  Giving it no items or more than 7 is a blocker (`STORY_ITEM_COUNT`; `STORY_SINGLE_ITEM` remains the
  rule for any platform without sequences). Every item is checked on its own against that platform's
  story limits, so a sequence may mix images and clips when each is valid.

### Story sequences

Neither platform has a multi-item story: a sequence is N stories posted back to back, in the
destination's order, each through that platform's ordinary one-story path (Instagram: a `STORIES`
container, polled if it is a video, then `media_publish`; Facebook: `photo_stories` / `video_stories`).
A Creative's story sequence reaches this through the `story` placement, whose frames attach to a
`STORY` target in beat order (see [`creatives.md`](creatives.md#attach--use-in-post)).

A story is live the moment it publishes and can't be recalled in bulk, so a retry must not post the ones
that already went out. After **each** story the ids published so far are written to the target row's
`resume_checkpoint` (no new column), together with the ordered media paths. The checkpoint is on the
target, not the action invocation, because `retry_failed_publish_targets` mints a fresh idempotency key
and with it a fresh invocation. A retry reads it back and resumes at the first story without an id.
If the files changed in between, the stories whose file is still at the same position, counting from the
first, are kept (they are live, and posting them again would duplicate them) and the rest are published;
a change at the first position keeps nothing. A cancelled attempt (the invocation's deadline) stops
before its next story rather than racing the retry. An Instagram story whose `media_publish` answer was
lost but whose container is `PUBLISHED` takes its id from the account's live stories (`/stories`), not
from `/media`, which never lists stories.

- **Partial failure.** The target is `FAILED` with `Published 3 of 5 stories to Instagram (@acme);
  retrying resumes at story 4.` followed by the platform's reason, and its `platform_post_id` and
  permalink point at the first story that went live. A transient error (5xx, timeout) is retried in
  place and resumes the same way.
- **Success.** `platform_post_id` is the first story's id (so metrics and the permalink read the first
  story); the complete id list stays in the checkpoint, and the action output carries `story_ids` and
  `story_count`.
- **Approval.** The selection is part of the bundle: changing a target's items reverts approval
  (`PublishBundleGuard`) like any other media edit, so a sequence is always published as approved.
- **Instagram's 100-per-24-hours cap** counts each story. It is read once, before the first; a sequence
  that outruns it stops with the progress message and resumes after the window clears.

### Carousels from a Creative

A `CAROUSEL` Creative (see [`creatives.md`](creatives.md#finished-images-carousel)) attaches as an
ordered multi-image selection, one explicit list per destination, picked by format and platform:

| Destination | Slides used | Limit |
|---|---|---|
| Instagram feed | `4x5`, else `1x1` | 10 |
| Facebook feed | `1x1`, else `4x5` | 10 |
| TikTok (photo post) | `9x16`, else `4x5` | 35 |
| Pinterest feed | `2x3` only | 5 |
| Instagram reel, any story, YouTube | none | not supported |

A destination that cannot take a multi-image post gets an explicit empty selection and the preflight
raises the blocker `MULTI_IMAGE_UNSUPPORTED` ("Instagram Reel (@acct) can't take a multi-image post --
switch it to Feed or remove it."). A story is left empty even though Instagram and Facebook stories take
several items: a carousel's feed-shaped slides are not a story sequence. A story destination that is
handed several items directly (a story sequence) publishes them as that many stories instead, see
[Story sequences](#story-sequences). A one-slide carousel is a finished still and publishes as a
single image. Order is content: slides attach in the order of their list.

**A carousel with a music track.** No platform accepts a chosen track with photos: Instagram's carousel
container has no audio parameter (`audio_name` is for reels only), TikTok photo posts take only
`autoAddMusic` (TikTok picks the song), Facebook multi-photo posts have no audio, and YouTube has no
photo post. So a `CAROUSEL` with `audio.source: track` also has a 9:16 slideshow video (see
[`creatives.md`](creatives.md#music-on-carousels-and-clips)), and each target picks how it goes out with
the `carouselAs` option:

| `carouselAs` | Sent | Default for |
|---|---|---|
| `photos` | the slide images from the table above, silent; never the MP4 | Instagram feed, Facebook feed |
| `video` | the one `9x16` MP4 with the track, on every platform (a single video on an Instagram or Facebook feed target already publishes as a Reel) | TikTok, YouTube, any reel-format target |

Attach resolves it per target (an explicit value wins) and writes it into the target's options, so the
UI, `list_publish_targets` and the confirmation table show it. Without a track the key is never written
and nothing changes. If `video` is wanted but the Creative has no `9x16` video frame yet, the target falls
back to photos with a skip message. Changing `carouselAs` later (`set_publish_targets`, or editing the
target) re-selects that target's Creative media. Because `video` is a single video, the multi-image
blocker above does not apply to it, and the video rules do: the preflight warns on a `video` target when
the video is over 90 s or under 3 s for Facebook, under 3 s for Instagram, or over 60 s for YouTube (a
Short over 60 s with a copyright claim, which a track brings, is blocked). TikTok's own duration cap
applies as for any video. The same Creative's photo selection never includes the MP4.

Meanwhile the two long-standing Facebook feed numbers move: **75 days** is the actual scheduling
ceiling for a Page feed post (the doc previously said 30, which was never the real limit), and the
new 29-day figure is a Reels-only cap layered under it.

## What each platform accepts

Checked at the approval gate, per target, against that target's own media and format — so a PNG
uploaded for Facebook no longer blocks the Post because Instagram is also selected, and a feed
target's rules don't apply to a reel or story target on the same account.

| Platform / format | Media | Copy | Limits |
|---|---|---|---|
| **Instagram feed** | 1 item, or a carousel of 2–10 (images and video may mix). Feed images must be JPEG, aspect 4:5 to 1.91:1 | caption ≤ 2200 characters | — |
| **Instagram reel** | 1 vertical video (`REEL_SINGLE_VIDEO`; off-vertical warns, `REEL_ASPECT`) | caption ≤ 2200 characters | 3 seconds – 15 minutes |
| **Instagram story** | 1–7 images or clips, each its own story, in order (`STORY_ITEM_COUNT`; each checked alone; off-vertical warns, `STORY_ASPECT`) | none — dropped if sent (`STORY_CAPTION_IGNORED`) | expires 24h after publish; fired by Conductor, 1-minute lead |
| **Facebook feed** | 1 video, **or** any number of photos; never both. Video ≤ 1.5 GB | message effectively uncapped | schedulable up to 75 days ahead |
| **Facebook reel** | 1 vertical video (`REEL_SINGLE_VIDEO`; off-vertical warns, `REEL_ASPECT`). Every Page video publishes as a Reel (`FACEBOOK_VIDEO_IS_REEL`) | message effectively uncapped | 3–90 seconds; schedulable up to 29 days ahead |
| **Facebook story** | 1–7 images or clips, each its own story, in order (`STORY_ITEM_COUNT`; each checked alone; off-vertical warns, `STORY_ASPECT`) | none — dropped if sent (`STORY_CAPTION_IGNORED`) | expires 24h after publish; fired by Conductor, 1-minute lead |
| **TikTok video** | 1 video (≤ 4 GB, within the creator's own duration cap) | caption ≤ 2200 | — |
| **TikTok photo** | 1–35 images, **JPEG or WEBP only** — PNG is refused here and nowhere else | title ≤ 90 (cut, with a warning), description ≤ 4000 | — |
| **Pinterest Pin** | 1 image, or a carousel of 2-5 images; **JPEG or PNG**, each ≤ 20 MB. Video Pins are refused on the API lane (a manual target accepts video). A single image outside 1:2 to 4:5 warns (2:3 is ideal); a carousel of mixed aspect ratios warns (the first sets it) | title ≤ 100 (blocker), description ≤ 800 | — |
| **YouTube video** | exactly 1 video, no images | title ≤ 100 characters; description ≤ 5000 **bytes** of UTF-8 | — |

A carousel of mixed aspect ratios is a warning, not a refusal: Instagram will publish it, cropping every
item to the first one's shape, which may well be what was wanted. Selecting a format a platform doesn't
offer (`FORMAT_UNSUPPORTED`) is refused outright, at selection rather than at the gate.

> **TikTok photo posts need one piece of setup.** TikTok has no upload for images: a photo post hands over
> URLs and TikTok fetches them, and it fetches only from a host whose ownership the app's owner has
> verified — which Conductor's storage host can never be. The workspace therefore sets a **public media
> host** it owns (Settings → General → Publishing, e.g. `https://rexipe.io`), verified once in the TikTok
> developer portal, and puts a proxy behind `{host}/media/` that decodes the storage link carried in the
> path, checks it points at Conductor's bucket, and streams the bytes. TikTok is then handed
> `{host}/media/…` links. Without the setting every photo post fails naming this; video posts are
> unaffected, since they upload their bytes.

**TikTok photo links outlive a TikTok backlog.** The links in those `{host}/media/…` URLs are signed storage
links that TikTok may fetch long after init: on 2026-11-07/08 TikTok's photo download queue stalled for about
a day and then drained in init order, and every fetch hit an expired 90-minute link (502) before the queue
caught up. Links now live for `conductor.integrations.tiktok.photo-link-lifetime` (an ISO-8601 duration,
default `PT48H`, clamped to 7 days minus 5 minutes, the GCS V4 cap). They are signed fresh, never from the
shared signed-URL cache, so the lifetime recorded on the invocation checkpoint (`linksExpireAt`) is true.
While a failed photo target's links are live, a manual retry is refused (it could post the photos twice).

**Waiting as Handed off, and the late verdict check.** A photo publish attempt polls TikTok for about 10
minutes. If TikTok has not published or rejected the post by then and the image links are still live, the
attempt does **not** fail: it returns a success-shaped result flagged `platform_pending` (with the `publish_id`,
`post_kind`, `links_expire_at`, `init_at`), so the action invocation completes with no further attempt. A status
read that keeps erroring while the links are live is treated the same way. `PublishOutcomeService` then parks
the target as `HANDED_OFF` (in flight, so the Post stays Scheduled and nothing announces a failure) with a plain
note ("TikTok accepted the post and is downloading the images (queued at TikTok). Conductor checks until … UTC
and will mark it published or failed."), keeps the handle on the row's `resume_checkpoint` (the invocation's own
checkpoint is wiped on success), and arms a bounded chain of `TIKTOK_VERDICT` Cloud Tasks
(`/internal/v1/publish-targets/{id}/tiktok_verdict`, modelled on the PERMALINK follow-up, honouring
`conductor.post-publish.enabled`): 15 min, 30 min, then hourly, last check at `linksExpireAt` + 70 min (TikTok's
one-hour download window after a fetch starts). Per check:

- `PUBLISH_COMPLETE`: `HANDED_OFF → PUBLISHED` through the ordinary success path (Post rolls up; no link yet
  starts the PERMALINK follow-up). A WARN logs how late TikTok was.
- `FAILED`: the target goes `FAILED` with TikTok's reason in plain words and a retry is allowed at once.
- still processing: re-armed; after the last check the target goes `FAILED` with "TikTok never downloaded the
  images before the links expired. A retry is safe now."

A real TikTok failure (`FAILED`, a `fail_reason`, a permanent rejection) and a video post still fail in the
action as before. A task for a target that is no longer `HANDED_OFF`, or was retried since (its fire time
changed), does nothing. Only native-lane `HANDED_OFF` rows are touched by the confirmation poller and revoked on
unschedule; a TikTok API row is neither (the post is already at TikTok and cannot be taken back), and the retry
action ignores it while it waits. A `FAILED` photo target with live links from before this behaviour is still
refused a retry until its links expire.
Log lines carry `publish_id`: `TikTok photo post <id> images: <assetId->object>… initAt=… linksExpireAt=…`
(match the media proxy's access logs by object and `X-Goog-Date`) and one `TikTok verdict check` line per check.

## Options

`publishOptions` is a per-target bag, read only against that target's own platform (and, where noted,
its format). A key outside a platform's `optionKeys` — read from `list_publish_targets`, never
guessed — is dropped rather than acted on (`OPTION_UNKNOWN`, a warning); a value of the wrong shape
for a key that does apply refuses the write (`OPTION_INVALID`); a key that's real for the platform
but doesn't apply to this target's format or media (e.g. `coverAssetId` on a feed post) is dropped
with a warning naming why (`OPTION_IGNORED`).

| Platform | Key | Type | Applies to |
|---|---|---|---|
| Instagram | `shareToFeed` | boolean | reels |
| Instagram | `collaborators` | up to 3 usernames | not carousels |
| Instagram | `altText` | string, ≤ 1000 chars | single images |
| Instagram | `coverAssetId` | one of the Post's image assets | reels |
| Instagram | `audioName` | string | reels |
| YouTube | `notifySubscribers` | boolean | — |
| YouTube | `madeForKids` | boolean | — |
| YouTube | `containsSyntheticMedia` | boolean | — |
| YouTube | `playlistIds` | list of strings | — |
| YouTube | `thumbnailAssetId` | one of the Post's image assets | — |
| TikTok | `privacyLevel` | string, from the account's `privacyLevelOptions` | — |
| TikTok | `disableComment`, `disableDuet`, `disableStitch` | boolean | — |
| TikTok | `brandContentToggle`, `brandOrganicToggle` | boolean | — |
| TikTok | `isAigc` | boolean | — |
| TikTok | `videoCoverTimestampMs` | non-negative integer | video posts |
| TikTok | `autoAddMusic` | boolean | photo posts |
| TikTok | `photoCoverIndex` | zero-based integer | photo posts |
| Pinterest | `boardId` | string, one of the account's boards (required) | — |
| Pinterest | `link` | absolute http(s) URL, ≤ 2048 chars (no link is a warning) | — |
| Pinterest | `altText` | string, ≤ 500 chars | single images (dropped on a carousel) |
| Pinterest | `aiModified` | boolean; declares the `AI_MODIFIED` disclosure | — |
| TikTok, Instagram, Facebook, YouTube | `carouselAs` | `photos` or `video` | media from a CAROUSEL Creative with a music track |

`carouselAs` is Conductor's own key: it chooses between the slides and the slideshow video and is never
sent to the platform. It is accepted without `OPTION_UNKNOWN`, checked against its two values
(`OPTION_INVALID`), and dropped with `OPTION_IGNORED` when the target's media is not from such a
Creative. `autoAddMusic` applies only to photo posts and is not how a chosen track gets onto a carousel:
leave it unset unless the person picked it, since TikTok chooses the song.

### Pinterest

Pinterest publishes organic image and carousel Pins through the `publish_pin` action (`get_pin` reads one
back); video Pins are not built yet. The Post's title is the Pin title and its caption the description.

- **Boards.** Every Pin lands on a board, so `boardId` is required at the approval gate
  ("has no board chosen"). A connection's boards are cached on its config (`boards`: `[{id, name, privacy}]`)
  when the account is connected, and `GET /publish-targets` returns them on each Pinterest option as
  `boards: [{id, name, privacy?}]` (`null` when never cached, so the picker should offer a refresh).
  `POST /projects/{projectId}/publish-targets/connections/{connectionId}/board-syncs` (editor role) re-reads
  them from Pinterest and returns the refreshed option. A `boardId` that is not in a non-empty cache is
  refused; an empty or missing cache never blocks.
- **No idempotency key, so no blind retries.** Pinterest creates a duplicate Pin for a repeated request. Only
  a `429` and a connect failure that proves nothing was sent are thrown (and so retried by the invocation
  layer). A 5xx, a 408, a read timeout or a dropped connection becomes a permanent failure whose message
  starts "Check the Pinterest profile before retrying": the Pin may be live, and Retry would duplicate it.
- A personal (non-business) account is allowed with a warning; a missing link is a warning.
- Placement: a Creative's `2x3` slides attach to a Pinterest feed target (see [`creatives.md`](creatives.md)).
- **Metrics.** The `get_pin_metrics` action reads each Pin with one `GET /v5/pins/{id}/analytics` over the last
  89 days (the widest window Pinterest allows, which is a Pin's whole life, since Pins are read for 89 days after
  publishing). Pinterest's analytics budget is 60 calls a minute per user, so the feed reads at most 20 Pins an
  action call and 2 calls a pull (40 Pins, never more than 40 analytics calls). The multi-Pin analytics endpoint is beta and not open to every
  app, so it is not used. Mapping onto the snapshot: `IMPRESSION` is both `views` (what insights divide engagement by)
  and `impressions`; `SAVE` is `saves`; `TOTAL_REACTIONS` is `likes` and `TOTAL_COMMENTS` is `comments`; `PIN_CLICK` and
  `OUTBOUND_CLICK` ride in `extra` as `pin_clicks` and `outbound_clicks`. There is no `shares` or `reach`. A Pin Pinterest no
  longer returns (404) is recorded as unavailable. Pinterest analytics land one to two days late and Pins keep
  accruing for weeks, so a Pinterest destination counts as settled for baselines and verdicts after **7 days** (like
  Facebook), not 72 hours. Image Pins have no opening or watch time, so there is no hook or hold rate.

## Firing on time

A scheduled Post fires from a **Cloud Task**, not from a background thread. Production runs the backend
on Cloud Run at `min-instances=0` with CPU throttling: a `@Scheduled` thread only gets CPU while a
request is being served, and with no traffic there is no instance at all. Workflow job dispatch moved to
Cloud Tasks for that reason (#388, `CloudTasksJobDispatcher`); timed publishing uses the same shape.

**Arming.** Entering the scheduled status (and a retry of failed targets) hands every target of the Post
to `PublishTaskArmer`, which creates one task per target for its next step:

| Row | Task | Delivered at |
|---|---|---|
| `PENDING`, APP_MANAGED or MANUAL | `DISPATCH` | the fire time |
| `PENDING`, NATIVE | `HANDOFF` | fire time minus the platform's maximum lead (now, if already inside it) |
| `HANDED_OFF` | `CONFIRM` | the fire time, then every minute while the platform does not report it live |
| `PUBLISHED`, no link yet | `PERMALINK` | 2, 5, 10, 15, 15, 15 minutes after publishing (about an hour), then it stops |

A `PERMALINK` task covers a platform that reports a post live before it has a link. TikTok's `status/fetch`
returns `PUBLISH_COMPLETE` with no post id until moderation finishes, and only for public posts. The target
stays `PUBLISHED`; the publish id and post kind are kept on the row's `resume_checkpoint`
(`PermalinkFollowUp`), and each task re-reads the status. When the id appears the link goes through
`PublishOutcomeService.recordSuccess`, which fills `permalink` on an already-published row and records the
destination Asset (and so the Post's external link). TikTok photo posts live at `/@handle/photo/{id}`,
videos at `/@handle/video/{id}`.

Each task is an HTTP request to `POST /internal/v1/publish-targets/{id}/{dispatch|handoff|confirm|permalink}`
with a target-bound bearer token (`RunTokenService#generatePublishTaskToken`) and the target's fire time
as a snapshot in the URL. `PublishTaskHandler` receives it and runs **the same conditional claim the
poller runs** — `PENDING → PUBLISHING` in one `UPDATE … WHERE state = 'PENDING'` — so a duplicate
delivery, or a task racing the sweep, updates zero rows and publishes nothing twice.

**What makes a task safe to deliver late, early, or after the Post changed:**

- *Stale.* The row's fire time no longer matches the snapshot: the Post was rescheduled and a fresh task
  exists. Dropped. Unscheduling never cancels a task; the row's state does that on arrival.
- *Early.* The row's fire time is still ahead — Cloud Tasks caps `scheduleTime` at 30 days, so a Post
  scheduled further out is armed at the cap and re-armed on arrival; a platform's hand-off window may
  not have opened yet. Re-armed for the right moment, not acted on.
- *Owned elsewhere.* A `CONFIRM` whose attempt number is not the row's — another chain is already
  polling this row. Dropped, so the two never fork.

**The pollers stay on** (`PostPublishScheduler`, `NativeHandoffService`, `NativePublishConfirmationPoller`,
`PublishOutcomeService`'s stranded-row sweep) as the sweep behind this path. They cost nothing while the
instance is asleep, and they catch anything a failed task creation left behind, which is logged at ERROR.
Both paths honour the same `conductor.*.enabled` flags.

**Setup.** The queue is separate from `workflow-jobs` so it can retry on a cadence of seconds to minutes:

```bash
gcloud tasks queues create publish-tasks --location us-central1 \
  --max-attempts 20 --min-backoff 10s --max-backoff 300s --max-doublings 5 \
  --max-concurrent-dispatches 16
```

`GCP_TASKS_DISPATCH_BASE_URL` (the backend's own URL) and `GCP_PROJECT_ID` are the same variables the job
dispatcher already needs; `GCP_TASKS_PUBLISH_QUEUE_NAME` overrides the queue name. The runtime service
account needs `cloudtasks.tasks.create` on the queue. On the `local` profile, `LocalPublishTaskScheduler`
holds tasks on an in-process timer instead, gated by the same three flags, so a laptop with the pollers
switched on watches a Post fire on the minute.

## Outcomes

A Post's single status cannot describe a partial send, so every target keeps its own row. A Post that
reached Instagram and was refused by YouTube is *published to one account and needing attention on
another*, and both halves stay on screen. Retrying re-fires only the `FAILED` rows, with a fresh
idempotency key.

Each success records a typed **link Asset** on the Post whose `ref` is the permalink. That is what
puts the live link on the calendar chip and the list row (`externalLinks` on the Work Item response).
Those surfaces show only live-post links (an Asset type that starts with a publish platform); other link
Assets, such as an Issue's `github_pr`, appear on the item's detail page only.

## What happened afterwards

Each publishing connector declares a `post_metrics` **connector feed** (`ingest[]` in its tool spec, with
`sink: POST_METRICS`). Connect an account and the feed is provisioned for it like any other feed, shows up
on the Integrations page's Feeds panel with the same health and backoff, and every six hours reads the
counters of that connection's published destinations — views, likes, comments and shares where the
platform reports them — filing one `post_publish_target_metric` row per destination per period. Posts are
read newest first, at most ten platform calls per pull (fifty ids a call on Meta and YouTube, twenty on
TikTok; Pinterest is one analytics call per Pin, so twenty Pins a call and two calls a pull), and only posts that fired in the last ninety days (eighty-nine on Pinterest); a post the platform no longer returns is
recorded as unavailable rather than failing the pull. Every call carries a period-scoped idempotency key,
so a retried pull replays the stored answer instead of spending the budget twice.

Read it back with `GET …/work-items/{id}/publish-metrics` (a series per destination plus the latest
totals) and `GET /projects/{id}/publish-metrics/top-posts?metric=views` (every destination's latest
snapshot, ranked) and `GET /projects/{id}/marketing/insights?window=30d` (totals, engagement rate by
platform, format, hour and weekday, best and worst destinations, and movers against the prior window — the
"What's working" tab on the Posts list, `?view=insights`); over MCP, `get_post_analytics`, `list_top_posts` and
`get_marketing_insights`.

The insights response also carries an `audience` ("Who's watching" on the What's working tab): over the same
destinations and window, top countries (lifetime views summed, 0-view rows dropped, top 10; the tab shows 5) and age/gender shares
weighted by each video's views, each from the destination's latest snapshot that holds `extra.audience`. YouTube
only today; `null` (and the section hidden) when no destination has audience data, and the age/gender lists are
empty when YouTube withheld demographics for small audiences.

A target may also carry `audience` (nullable; YouTube only today): `observedAt`, `ageGender[]` (`ageGroup` such as `age18-24`, `gender` `female`/`male`/`user_specified`, `pct` of viewers, rows summing to about 100) and `countries[]` (ISO-2 `country`, `views`). It is lifetime and aggregated, read from the YouTube Analytics API; it is null when YouTube withholds it for small audiences or the connection predates `yt-analytics.readonly`. The destination row shows it under a collapsed "Audience" disclosure; MCP `get_post_analytics` returns it.

Three things to know: TikTok's read needs the `video.list` scope, so a TikTok account connected before this
feed existed reports *setup required* until the creator reconnects it; Instagram now reads views, reach,
saves and shares through the insights edge (`instagram_manage_insights`) alongside likes and comments — a
connection made before that scope was added keeps its likes and comments flowing and just gets a reconnect
prompt for the rest, rather than the pull failing outright; Instagram Reels also read `reels_skip_rate`, `ig_reels_avg_watch_time` and `ig_reels_video_view_total_time` in a separate insights call, so a refusal never costs the views; and YouTube adds watch time, average view
percentage, `engagedViews` and the opening of the retention curve from the Analytics API (`yt-analytics.readonly`), with the same reconnect-for-the-rest treatment
for a connection that predates it. Facebook's like count (all reactions, what Facebook displays) needs `pages_read_engagement` and its comment
count `pages_read_user_content`; its views and reach come from the Page post `/insights` edge (feed posts:
`post_media_view`, `post_total_media_view_unique`) and the Reel `/video_insights` edge (views are
`fb_reels_total_plays`, which counts replays as Facebook's own "Views" does, falling back to
`blue_reels_play_count`; reach is `post_impressions_unique`; watch time is `post_video_view_time`; the hook numbers `post_video_avg_time_watched`, the 3 s point of `post_video_retention_graph` and the Reel's `length` are read alongside and left absent when refused), which need `read_insights` — a connection
made before it keeps its likes and comments and gets the reconnect prompt for the rest. A count Graph refuses (a connection made before that scope, or an app whose
permission isn't approved yet) is left a gap — shown as a dash, never 0 — rather than marking the post gone.

A second, built-in connector reads that same `post_publish_target_metric` table from the other
direction: `conductor-marketing` (no credential, provisioned automatically onto every project that has the
Knowledge Center enabled and has published at least one Post) declares a `what_works_weekly` **metric** feed — `AuthType.NONE`,
`sink: KNOWLEDGE` — that runs the ordinary metrics-digest pipeline (see
[`docs/knowledge.md`](knowledge.md#metrics-digests)) over the trailing week's published destinations:
a daily trend, a by-platform and by-format breakdown, and the week's top posts by engagement rate. When
something material happened it narrates a weekly "what's working" page at `marketing/what-works.md` —
same inbox, same librarian, same silence-is-fine-if-nothing-changed behavior as any other digest feed.

## Getting told about it

Publishing rides the same notification system everything else does, with its own channel so a marketing
Discord channel is not the engineering one.

Configure it at **Settings → Notifications → Publishing**: a webhook URL and which events it carries.
Three kinds of thing arrive there:

- **A Post's status changing** — the same Workflow-agnostic `WORK_ITEM_STATUS_CHANGED` an Issue fires,
  including the Published/Failed roll-up once every destination has landed.
- **An approval request and its verdict** — `REVIEWER_ASSIGNED` when a Post is handed to a reviewer, and
  `REVIEW_SUBMITTED` when they answer. These are the same events an Issue fires; on a Post they carry the
  publishing marker, so the marketing channel sees who has to approve what, not the engineering one.
- **A destination coming due that publishes by hand** (`POST_AWAITING_MANUAL`) — the one publishing event
  that is not a status change, because the Post itself stays Scheduled while a destination waits on a
  person. Without it the manual lane would depend on someone happening to open the Post.

Routing is decided from the event, not from a channel name: an item on a Workflow that declares
publishable `asset_types` prefers the Publishing channel and **falls back to the Issues channel when a
project has not configured one**, so adding this took nothing away from a project that already had
notifications. A manual-publish alert has no fallback — there is nothing sensible to say about it in an
Issues channel — so it is simply silent until a Publishing channel exists.

### One rolling message, not one per event

Creations, status changes, the two review events and comments (`WORK_ITEM_CREATED`,
`WORK_ITEM_STATUS_CHANGED`, `REVIEWER_ASSIGNED`, `REVIEW_SUBMITTED`, `COMMENT_ADDED`, `COMMENT_REPLY`,
`DOC_COMMENT_ADDED`, `DOC_COMMENT_REPLY`) do not each post their own Discord message. A channel keeps **one** message and edits it
in place, with **one line per Post** showing its latest state:
`[RE-80](link) Title · Scheduled · approved by Bryan`. An approval that used to produce three messages
(review approved, moved to Approved, moved to Scheduled) is now one line; a review verdict sets the
"approved by" / "changes requested by" suffix and the next status change keeps it.

- **One item** in the message renders as the single message always did (assignee in the description, a
  Pull Request field), except once it has both moved and been reviewed: then it reads from the item's whole
  line ("Post moved to Scheduled · approved by Bryan"), so an approval followed by an auto-move to Scheduled
  does not make the approval disappear. **Two or more** render as "N Posts updated" (or "N Work Items
  updated" when the nouns are mixed), lines grouped under a heading per status — ordered open, in progress,
  terminal, then first seen. A line also carries `· assigned to Bryan` (plain text, never a mention) and
  `· [PR](url)` when the latest status change had them.
- **Comments add to the line.** A comment or reply puts the latest one on a quoted line of its own under the
  item, with the author's first name and the text cut at about 70 characters; the count shows from the second
  comment on:
  ```
  [MAIN-12](link) Paid-launch scope
  > 💬 3 comments · Bryan: Type: missing case…
  ```
  The title says so too: "12 comments on 12 Issues" when every line is only comments, "12 Issues updated ·
  14 comments" when some lines also moved or were reviewed. Comments on a project doc get a line of their own under a **Docs** heading. An item whose only
  news is one comment still renders as the usual "Comment Added" card; a second comment, or a comment plus a
  status change or review, renders the whole line. `COMMENT_MENTIONED` is never grouped: it asks a particular
  person to act.
- **The note is news for one batch.** A verdict sets "approved by …" / "changes requested by …" and a
  reviewer assignment sets "reviewer: Bob"; a status change in the **same transaction** keeps it (an approval
  and its auto-chain stay one line), a status change in a later one clears it.
- **A per-channel setting.** In Settings → Notifications, each Issues or Publishing channel chooses
  **Every event** (`EACH`: one message per event, as before) or **Grouped** (`GROUPED`, the default) with a
  window of 5 minutes, 15 minutes, 30 minutes, 1 hour or 4 hours (`deliveryMode` / `groupWindowMinutes` on the
  notification group API; any 1–1440 minutes is accepted). A change to the mode, the window or the webhook
  applies to the next event, and the channel's current rolling message is forgotten so the next grouped event
  starts a fresh one. Existing channels moved to Grouped (15 min) when this shipped; **Every event** restores
  one message per event. Other channel groups always
  send each event.
- **The window** is the channel's `groupWindowMinutes` (default 15). If the channel's message was last updated
  less than that ago, the event edits it; otherwise it posts a new one. A message is also never edited for
  longer than four windows (at most four hours) after it was started, so steady activity cannot keep one
  message going all day. At 25 lines (or about 3,500 characters) the next new item starts a fresh
  message. Discord pings once, when a message is posted — edits do not notify.
- **Purely event-driven.** There is no timer, flush or sweep (production scales to zero): the window is just
  `updated_at` compared with the clock when an event arrives, so a quiet channel simply stops being edited.
  State lives in `notification_rollup` (one row per channel config), locked per event so two arriving together
  cannot fork the message.
- **After commit, in order, in its own transaction.** *Every* notification of a change — rolled up or not,
  and in both delivery modes — waits for the change to commit: a rolled-back change sends nothing at all.
  They then go out in the order they were emitted; one channel's rolled-up events are folded into a single
  roll-up at the position of its first. With no transaction in play a notification is sent immediately. The
  roll-up runs in a short transaction of its own with a 3 s lock timeout and re-reads the channel's settings
  after taking the lock. Its Discord calls use a 3 s connect / 5 s read timeout
  (`conductor.notifications.discord.connect-timeout-ms` / `read-timeout-ms`). A failure in it can only cost
  the notification, never the status change or review.
- **At most once, never silently lost.** A batch that outgrows a message is split into as many messages as
  needed, each under the line and character caps: one edit finishes the current one, then one post per new
  one. What happens when a call goes wrong:
  - **Edit rate-limited (429):** the message still exists, so its id and the new lines are kept and the next
    edit carries everything. If it was the edit that *finishes* a full message, the batch stops there and the
    rest is dropped with a warning.
  - **Post rate-limited (429):** nothing is written, nothing more is sent to that webhook, the events are
    dropped with a warning that includes `retry_after`. The stored message is never given lines it was not
    posted with.
  - **404 or another failed edit:** that message is abandoned and a fresh one is posted with every current
    line. If that post definitely fails, the affected events are sent as plain messages.
  - **Post failed for certain** (connection refused or timed out while connecting, any 4xx other than 429):
    the events whose lines were in the unsent messages are sent as plain messages.
  - **Post outcome unknown** (read timeout, 5xx, a reply with no message id): the message may exist, so it is
    dropped with a warning and **not** re-sent — a missing line is repaired by the next event, a duplicate
    message is not.
  Nothing sleeps or retries. Every post and edit carries `allowed_mentions: {parse: []}`.
- **Never rolled up:** mentions (`COMMENT_MENTIONED`), `AUTO_TRANSITION_BLOCKED` and
  `POST_AWAITING_MANUAL` (they ask someone to act), and workflow failures. The "send a test notification"
  button is also unchanged.

## Testing against the real platforms

Nothing above has been run against a live Page, Instagram account or TikTok creator yet. The checklist
for doing that — app setup, scopes, the redirect URI, a test matrix per platform and format, and what
each step looks like in the logs — is [`publishing-live-test.md`](publishing-live-test.md).

## Known gaps

- **Facebook's first comment** isn't set by the pipeline — a Post's caption goes on the post itself,
  and there is no way to attach a separate first comment (the way some tools stash a link or a
  hashtag block) yet.
- **YouTube visibility** is only ever "private until `publish_at`, public after" for a scheduled
  upload — that is the only shape YouTube's own scheduler offers, so there is no way to land a
  scheduled video as unlisted, or to keep it private past its publish time.
- **Instagram stickers and links on stories** (polls, countdowns, the swipe-up/link sticker) aren't
  reachable at all — the Graph API's story-publishing endpoint doesn't expose them, not a gap in
  Conductor's own coverage.
- **Pinterest video Pins** are not built yet (images and carousels only), so Pinterest has no watch-time metrics.
- **New platforms** — Threads, Bluesky, LinkedIn and X — are still deferred. Adding one is
  the same shape of work as any other entry in `PublishPlatformRegistry` (see below); none is
  currently scheduled.

## Adding a platform

Every platform the pipeline can target is one `PublishPlatform` value in
`service/publish/PublishPlatformRegistry`: its id (the `post_publish_target.platform` vocabulary), label,
connector, asset type, manual label, lane, publish/revoke/confirm action ids, the `publishOptions` keys it
accepts, its minimum and maximum lead times, and which extra approval rules it trips. The validators, both
dispatch pollers, the confirmation poller, the outcome service and the target picker all read from it, and
`GET /publish-targets` reports each option's `optionKeys` from it so a client never guesses.

To add one: append a `PublishPlatform` to the registry, add its action ids to the connector's tool spec,
add its asset type to `marketing.workflow.json` and its id to the OpenAPI `platform` enums, then give
`MediaTargetValidator` its media rules. `PublishPlatformRegistryContractTest` fails until the spec, the
example Workflow and the enums agree with the registry.

## Where things live

- `service/publish/PublishPlatformRegistry` — the one table of platforms; everything below reads it
- `service/publish/tasks/` — `PublishTaskArmer` (one timed Cloud Task per target on schedule entry and retry), `PublishTaskHandler` (the request-time entry point behind `/internal/v1/publish-targets/*`), `CloudTasksPublishTaskScheduler` / `LocalPublishTaskScheduler`
- `workflow/PostPublishScheduler` — the APP_MANAGED dispatch poller and the MANUAL flagging pass (now the sweep behind the Cloud Tasks path)
- `service/NativeHandoffService` — hand-off, confirmation and revocation for the NATIVE lane
- `service/PublishOutcomeService` — outcome recording, the Post-level roll-up, retry, manual completion
- `service/PostScheduleValidator`, `MediaTargetValidator`, `PublishOptionsValidator` — the approval gate
- `service/PublishBundleHasher`, `PublishBundleGuard` — binding an approval to what was approved
- `service/PublishTargetMediaResolver` — the one answer to "what does this target actually publish?"
- `service/PublishInputBuilder` — the payload both dispatchers hand a platform action

See [`workflows.md`](workflows.md) for the Workflow YAML and statechart format, and
[`integrations-adding-a-connector.md`](integrations-adding-a-connector.md) for connecting an account.

## Deleting a live Post

`DELETE /work-items/{id}` is refused with 409 when any destination is `PUBLISHED` (live on a platform): the
delete would only remove the Post from Conductor and leave the live post behind. `?confirmLive=true` deletes
it anyway; the Post detail page sends it after its own confirmation, and bulk delete never does. In the Posts
list, bulk Delete also leaves out any Post it cannot confirm is not live (the list response carries
`enrichmentFailed`, or no `publishTargets` at all), so a lookup failure fails closed.
