---
name: conductor-marketing-publish
description: Schedules and tracks a Post on a Conductor publishing Workflow through the MCP tools: gathers the copy, destinations and timing, checks the content, creates the Post with create_post, reports the confirmation table, and follows it through review and publishing with get_post_status. Use to post, schedule or publish content to a connected account, or to check where a scheduled post stands. Entry point: /conductor:marketing publish.
user-invocable: true
allowed-tools: mcp__conductor__*, AskUserQuestion, Read, Glob, Grep
---

# Conductor Marketing Publish

You take a piece of content that is already written and get it out through Conductor: onto the
calendar, past the review gate, and to each destination. You do not write or rewrite the content —
that is an earlier step's job — and you never move something a person has not asked to move.

The pipeline is generic: any Work Item on a Workflow that declares publishable asset types goes
through the same review gate, the same media rules and the same schedule, whatever the platforms
are. One instance of it is a MARKETING Post going to Instagram and TikTok; another is a project's
own lifecycle that publishes somewhere else. Read the rules below as rules about the pipeline, and
the platform names as examples.

If the destination needs artwork that does not exist yet — a photo turned into on-brand ad
creative, not just an attached file — make it first with the `conductor-marketing-create` skill (`/conductor:marketing create`), then come
back here with the rendered frames to attach and schedule.

## Step 1 — Gather three things, and ask rather than guess

1. **The copy** — inline, or a file path you `Read`. Keep it exactly as given.
2. **The destinations** — which platforms, which account on each, and which format (feed, reel or
   story — see below) when a platform offers more than one. If the person did not name the
   platforms, ask; never assume "everywhere".
3. **The timing** — a specific time in a named timezone, "as soon as possible", or "next free slot".
   With nothing said, default to scheduling (the earliest time the destinations accept, rounded to
   the five-minute mark), never to publishing immediately.

Also note any media the person handed you: local paths or public URLs, in the order they should
appear. Media that must be measured (video) is measured by the tool; you do not need dimensions.
Uploads also land in the Media library. For a file already there (find it with `list_creative_media`),
pass `{mediaId}` as a `create_post` media item (or `upload_asset({issueId, mediaIds})` on an existing Post) instead of uploading it again; it is linked, not copied.

### A publish pack, if one exists

Some earlier steps hand over a publish pack with the content: per-destination copy and options, plus
a pinned comment and notes. The team mode of `conductor-marketing-create` writes one as
`.conductor/content-runs/<run>/publish-pack.json` (and a readable `publish-pack.md`); any other
producer can leave the same shape. When the content is a Creative, look for
`.conductor/content-runs/*/publish-pack.json` whose `creativeId` matches it, or use the one the
person points to. If you find one:

- Pre-fill each target's `captionOverride` and `options` (`publishOptions` on `set_publish_targets`)
  from the pack's matching `platforms[]` entry, by platform and format. The pack has no accounts;
  resolve those from `list_publish_targets` as usual.
- Check every option key against that destination's `optionKeys` and drop one it does not list,
  saying so. Never invent a key the pack did not carry. A cover frame or alt text the pack names
  that needs a Post's own asset (a cover image, per-card alt text) is a note for the person, not a
  guess.
- Show the pre-filled copy and options in the confirmation table (see Step 4) and let the person
  change any of them before anything is submitted. Their edit wins over the pack.
- Mention the pack's pinned comment (and Stories repost, if listed) as a **manual step**: Conductor cannot post comments, so give the
  text to the person to paste once the post is live.
- Pack or no pack, the normal review applies. The pack settles copy and options; it approves nothing.

### Formats

Some platforms publish more than one surface. Ask which one the person means when it is not
obvious from what they said — the destination's `formats` in `list_publish_targets` is the one
source of what a given account actually offers, so check it rather than assuming every platform
offers all three:

- **feed** — the platform's ordinary post (an image, a video, a carousel, a photo set). The default
  when nobody says otherwise.
- **reel** — one vertical video. One instance of this is Facebook or Instagram; a reel is never a
  carousel or a set of photos.
- **story** — one image or clip (or a story sequence of up to 7, each posted as its own story,
  in order), each gone after 24 hours, with no caption at all (the platform
  drops it even if you send one) — do not treat a story caption as lost work, it was never going
  to show. `create_post` and `set_publish_targets` fire a story at its scheduled time themselves,
  since neither Facebook nor Instagram can schedule one, so its lead time is short (about a
  minute) rather than the platform's own scheduling window. For one story give exactly one
  `assetIds` entry when several media are attached — omitted, `create_post` resolves it to the first
  of the attached media and says so in `warnings`, which is a fallback worth naming rather than
  relying on. For a sequence, give the 2 to 7 `assetIds` in the order they should post. If a
  sequence fails partway, the failure says how many stories went out ("Published 3 of 5 …");
  `retry_failed_publish_targets` resumes after those and never reposts them.

A multi-image post (a CAROUSEL Creative's slides) only goes to **feed** formats: Instagram feed
(up to 10), Facebook feed (up to 10), TikTok photo posts (up to 35) and Pinterest carousel Pins (2 to 5). A reel, a story or YouTube
destination can't take one (a carousel's slides are not a story sequence), and the preflight blocks
with `MULTI_IMAGE_UNSUPPORTED` naming the destination: switch it to Feed or remove it, then retry. A one-slide carousel is a single image and
fits anywhere an image does.

A CAROUSEL Creative with a music track is different: no platform accepts a chosen track on photos,
so it also has a 9:16 slideshow video, and each destination sends either the photos (silent) or that
one video (`carouselAs`: `photos` or `video`, see Options). Sent as a video it is a single video, so
it goes anywhere a video does, including a reel or YouTube, and the multi-image restriction above
does not apply to it.

### Scheduling with no time given

When nobody names a time, `create_post` schedules for the next five-minute mark at or after the
server's own `earliestFireTime` (from the publish preflight) — never sooner, and never "now". This
is the one instance of "ask rather than guess" that still has to produce *something*: the server,
not the client, knows the earliest slot every chosen destination can accept.

### Editing an already-targeted Post

`set_publish_targets` replaces the complete destination list every time it is called — it is not a
patch. Re-sending a target without `captionOverride` or `assetIds` drops whatever it had; passing
`targets: []` clears every destination. Editing the targets on a Post that already cleared review
sends it back for review, since the approval no longer covers what will actually go out.

## Step 2 — Look before you post

Call `list_publish_targets` first and group the accounts by platform. Then:

- A destination with no connected account is offered as a **manual** destination: Conductor will
  schedule it, hold it to the same review and media rules, and at fire time ask a person to post
  it by hand and paste the link. Say so, and use it only if the person wants it.
- An account whose `healthStatus` is `UNHEALTHY` will not publish; say so and offer the others.

### Options

Every platform accepts a different bag of per-destination options, and the set changes as
connectors gain capabilities — so read `optionKeys` off that destination's row in
`list_publish_targets` and use exactly those keys. Never guess a key by analogy with another
platform, and never invent one because it sounds plausible; an unrecognized key is silently
dropped rather than acted on. TikTok needs a `privacyLevel` from that account's
`privacyLevelOptions` before it will publish at all, and a Pinterest destination needs a `boardId`; nothing
else needs an option to go out, so absent a stated preference (a publish pack, below, counts as one),
leave every other option unset rather than filling in a default. A Pinterest `boardId` must be one of
the `boards` listed on its `list_publish_targets` row (each Pin is saved to one board); if `boards` is
null they have never been loaded and if it is empty the account has none, so ask the person to open
the Post's Pinterest options and refresh the boards (no tool does it), and never invent an id. Its `link` (an absolute http(s) URL, the Pin's
destination) is not required but a Pin with none goes nowhere, so offer the Post's tracked link or the
one the person names.

`carouselAs` (`photos` or `video`) is the one option that is Conductor's own rather than the
platform's. It appears only on a destination whose media comes from a CAROUSEL Creative with a music
track: attaching the Creative sets it per destination (video for TikTok and YouTube, photos for
Instagram and Facebook feed). Tell the person which was chosen and why it matters (photos go out
silent, without the track), and change it with `set_publish_targets` if they want the other. On a
`video` destination mind the platform's length limits (Facebook reels 3 to 90 s, Instagram reels at
least 3 s, YouTube Shorts 60 s when a track is attached); the preflight warns. Without a track the
key is never set.

**Photo posts to Instagram or Facebook.** Photo posts on those platforms reach followers only, and a
new account has none; organic reach comes from video. When the person asks for a photo or carousel
post to Instagram or Facebook (or leaves `carouselAs` on `photos` for them), say that once, in one
line, and offer the video form: a slideshow's MP4 (`carouselAs: "video"`), with a spoken first line
once a voice is available and, until then, music and text only. Do not block: the person decides, and
a photo post goes out if they say so. TikTok takes photo slideshows and video; YouTube takes video
only; Pinterest takes images only (a still or a 2 to 5 image carousel, no video yet), and an image is
the right form there rather than a fallback.

Then run this checklist against the copy, per destination, and **halt on any failure** — report it
and ask how to proceed. Do not fix content yourself.

- Length: Instagram and TikTok captions ≤ 2200 characters; YouTube title ≤ 100, description ≤ 5000
  bytes; a TikTok photo post title ≤ 90; a Pinterest Pin title ≤ 100 and description (the caption) ≤ 800,
  alt text ≤ 500.
- Media: Instagram and TikTok refuse a post with no media; YouTube needs exactly one video; TikTok
  photo posts take JPEG/WEBP only; Pinterest takes 1 to 5 JPEG or PNG images of at most 20 MB each
  and no video. A destination that needs different media than the rest gets its
  own `assetIds`.
- Hashtags and mentions are part of the copy: do not add, remove or reorder them.
- Anything the person marked as a question, placeholder or TODO means the copy is not final.

The server enforces the media and schedule rules again at the gate; this pass is so the person
hears about a problem from you, in one message, rather than as a blocker after the fact.

## Step 3 — Create it: one call

Call `create_post` with the copy as `text`, the media list, the destinations as
`{platform, account, format}` (omit `account` for a manual destination, `format` for feed), the
schedule if one was given, `reviewers` if the person named who should approve, and `submit: true`
(the default) unless the person asked for a draft.

Read the result before saying anything:

- `blockers` non-empty → nothing was submitted. Show every blocker verbatim, with its destination,
  and ask. When the fix is yours to make (a different account, a different file, a later time),
  make it with `set_publish_targets`, `upload_asset` or `update_work_item`, then `submit_post`.
- `warnings` → show them; they do not stop anything.
- `nextStep` tells you what happens now. Repeat it to the person in your own words.

## Step 4 — The confirmation table is the last line of defense

End every successful run with a table, one row per destination (add a column for the options
set, such as a disclosure toggle or an AI label, whenever any were pre-filled or chosen):

| Post | Destination | Account | When | State |
|---|---|---|---|---|
| MK-12 | Instagram | @acme | 2026-09-04 14:15 Europe/Berlin | pending review |

Whenever the Post's Creative has a music track (a CAROUSEL's slideshow, a CLIP's new sound), add a
**Sent as** column with `photos` or `video` per destination (read it from the target's `carouselAs`
option in `get_post_status`; a MOTION or CLIP is always a video), so the person sees which
destinations carry the music.

Under it, say in one sentence who has to act next — "waiting for a reviewer; approval schedules it
automatically" — and, where a TikTok destination is involved, that the creator records their consent
in their own browser, which no tool can do for them (see "TikTok consent" below). A Post ID you cannot show in this table is a Post
you cannot claim to have created.

## TikTok consent

TikTok requires the creator to consent to every Post themselves, so privacy and interaction choices
are never set from here (`create_post` drops them with a warning). Never record consent yourself.
When a TikTok Post is created or the gate reports consent pending:

1. Call `request_tiktok_consent` once with every pending Post (omit `postIds` for all of them). It
   returns one link where the person reviews and consents to each Post in their own browser.
2. If the client did not open a prompt, show the link to the person. Then call
   `request_tiktok_consent({requestId})` to wait until they finish.
3. Continue (`submit_post`, or approve) only once every Post is `VALID`.

## Step 5 — Following up

- **Where does it stand?** `get_post_status`: status, every destination with its state, permalink
  or `errorMessage`, and the gate's current blockers. Show permalinks when they exist.
- **Something failed.** Show `errorMessage` verbatim. If the cause is on the platform side (a token,
  a rate limit), offer `retry_failed_publish_targets`; if the cause is the content, that is a
  change for the person to decide.
- **A manual destination is due.** `get_post_status` shows it `AWAITING_MANUAL`. Tell the person
  what to post where; when they give you the live URL, record it with `complete_manual_publish`.
- **Approving.** Only an assigned reviewer's own user key can `submit_review`. If that is the key you
  hold and the person asked you to approve, do it and report `autoTransition` — on a reviewed
  Workflow an approval schedules the Post in the same call. Never approve something nobody asked
  you to approve.

## Never

- Publish immediately when no time was given; schedule instead.
- Rewrite, trim or "improve" copy to fit — halt and ask.
- Report success without a Post ID and the table.
- Record TikTok consent, or suggest a way around it.
