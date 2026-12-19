# Testing publishing against live Facebook, Instagram, TikTok, YouTube and Pinterest

Everything in the publishing pipeline has been exercised against stub connectors and a real browser,
but nothing has yet published to a real Facebook Page, Instagram account or TikTok creator. This is
the checklist for doing that once, end to end, and knowing what "working" looks like at each step.
[`publishing.md`](publishing.md) explains the pipeline; this only says how to prove it.

## Where to run it

Run it in **production**, in a workspace created for the purpose (call it *Publishing Lab*) with test
Pages and accounts you control. Two reasons it cannot be a laptop:

- Meta and TikTok fetch media from a URL Conductor hands them (a signed storage URL, valid for
  `GCP_SIGNED_URL_EXPIRY_MINUTES`, 15 by default). A laptop's `LOCAL_STORAGE_PATH` is not reachable.
- OAuth consent redirects to `https://conductor.rexipe.io/api/v1/oauth/callback`
  (`OAUTH_CALLBACK_BASE_URL`), which each platform app must list as an allowed redirect.

Do not use a PR preview deploy for this: its migrations and rows land in the production database.

Browser uploads go straight from the page to the storage bucket over a signed URL, so the bucket needs a
CORS policy that allows `PUT` from the frontend's origin(s). Without one the compose card's upload fails
in under a second with "could not reach storage" and the backend logs nothing at all. Apply
`scripts/gcs-cors.json` (add your frontend hostnames to it) with
`gcloud storage buckets update gs://<bucket> --cors-file=scripts/gcs-cors.json`.

Keep the workspace to the people doing the test. Every automated destination publishes for real.

## Before you start: the platform side

### Meta (Facebook Page + Instagram)

1. A Facebook **Page** you administer, and an Instagram **Business or Creator** account linked to that
   Page (Page settings → Linked accounts). Instagram publishing works only through the linked Page.
2. A **Meta app** (developers.facebook.com, type *Business*) with the *Facebook Login for Business*
   and *Instagram* products added. Under *Facebook Login → Settings*, add the redirect URI above.
3. The app in **Development mode** is enough as long as every account that authorizes holds an app
   role (admin, developer or tester). Posts made by an app in development mode are real; they are
   just limited to those roles. Going live requires App Review (Advanced Access) for every
   permission Conductor requests.
4. Scopes Conductor requests: `pages_show_list`, `pages_manage_posts`, `pages_read_engagement`,
   `pages_read_user_content` (Graph refuses a Page post's comment count without it), `read_insights` (Facebook views and reach), `instagram_basic`, `instagram_content_publish`, `instagram_manage_insights`, `business_management`
   (needed so Pages owned by a business portfolio appear in the picker). Grant all of them
   at consent; the Page picker after consent lists only Pages the token can see.
5. If you leave the Page picker without choosing (an error, a closed tab), the connection is stored
   but cannot publish, and Posts offer only the manual Facebook and Instagram lanes. The connection
   row on the Meta page then shows **Choose account**; that reopens the picker.

### TikTok

1. A TikTok account for the creator, and a **TikTok for Developers** app with *Login Kit* and
   *Content Posting API* (direct post) added, plus the redirect URI above.
2. Scopes Conductor requests: `user.info.basic`, `video.publish`, `video.upload`, `video.list`.
   `video.list` is what the metrics feed reads with; a connection made before it was requested has to
   be reconnected before metrics arrive.
3. **Before the audit, TikTok posts land in the creator's inbox.** An unaudited app may post directly
   only to private accounts, and a Business account can never be private. When TikTok refuses the direct
   post, Conductor uploads the video to the creator's TikTok inbox instead; the destination shows
   **Post it now** with an explanation, the creator opens TikTok, finishes the draft there, and records
   the link on the Post with **Mark published**. Direct publishing starts working once the app passes
   TikTok's audit (or, for a private personal account, immediately).
4. **Photo posts need a public media host.** TikTok fetches images by URL and only from a domain you have
   verified under *URL properties* in the developer portal — Conductor's storage host cannot be. Verify
   your own domain there (one DNS record), put a proxy behind `https://<your domain>/media/` (see
   `docs/publishing.md`), and enter the origin under Settings → General → Publishing. Without it every
   photo post fails with a message naming this; video posts upload their bytes and are unaffected.

#### TikTok Sandbox app

A second TikTok developer app in Sandbox mode lets a workspace try TikTok publishing and account stats
before the production app is approved. Its figures are test data, so they never count in benchmarks.

- **Credentials.** The deployment reads the Sandbox app's pair from `TIKTOK_SANDBOX_CLIENT_KEY` and
  `TIKTOK_SANDBOX_CLIENT_SECRET`. Binding them in `backend-cd.yml` happens later, once the secrets exist.
  The connector catalog reports `sandboxAvailable` as true only when both are set.
- **Connecting.** Only a workspace ADMIN can start a Sandbox authorization; a CREATOR gets 403. The
  environment is recorded by the OAuth callback and cannot be changed through the connection's config.
  A Sandbox connection is badged "Sandbox" everywhere it appears and is refreshed with the Sandbox pair.
- **Scopes.** Scopes TikTok has not yet approved for the production app (for example `user.info.stats`)
  are requested in Sandbox only. Once TikTok approves them, set `TIKTOK_PRODUCTION_APPROVED_SCOPES` to
  the comma-separated list; they are then requested for Production connections too, and a connection made
  before that must be reconnected to grant them.

### YouTube

1. A Google Cloud project dedicated to this app (not the one behind `GOOGLE_OAUTH_*`), with the
   **YouTube Data API v3** and the **YouTube Analytics API** both enabled.
2. The consent screen (*Google Auth Platform*) configured with a homepage and a privacy policy on the
   same domain, naming the scopes Conductor requests: `youtube.upload`, `youtube.readonly`,
   `yt-analytics.readonly` and `youtube.force-ssl` (Unschedule's `videos.update` and the playlist option's
   `playlistItems.insert` accept nothing narrower). The privacy page already carries the YouTube API Services and Limited Use
   clauses the audit checks for.
3. An OAuth client of type **Web application** with `https://conductor.rexipe.io/api/v1/oauth/callback`
   as its authorized redirect URI. Store its id and secret in Secret Manager as
   `YOUTUBE_OAUTH_CLIENT_ID` and `YOUTUBE_OAUTH_CLIENT_SECRET`, bound to the backend service.
4. **While the consent screen is in Testing**, add every account that will connect under *Test users*;
   anyone else is refused at Google's screen. Their authorization expires after 7 days, so a lapsed
   connection means reconnect.
5. The authorizing Google account must own or manage a channel. One connection is one channel: with
   brand accounts, Google's account picker chooses which.
6. **Until the app passes a YouTube API Services audit, every upload lands private**, even scheduled
   public. That is Google's lock on the API project, not a Conductor bug. Upload quota is about 100 a day
   for the whole app; check the live quota page.

### Pinterest

1. The account that will publish must be a Pinterest **business** account (Settings → Account
   management → Account type). Apps registered after Sep 14 2026 get `403 PINNER_DATA_ACCESS_DENIED`
   for personal accounts, and Conductor refuses those at connect with a message saying so.
2. A **Pinterest developer app** (developers.pinterest.com → My apps) with
   `https://conductor.rexipe.io/api/v1/oauth/callback` as a redirect URI. Store its app id and secret in
   Secret Manager as `PINTEREST_APP_ID` and `PINTEREST_APP_SECRET`, bound to the backend service. The
   deploy binds both, so they must exist before the backend deploys.
3. Scopes Conductor requests: `user_accounts:read` (account and analytics), `boards:read`,
   `boards:write`, `pins:read`, `pins:write`. Pinterest's Create Pin endpoint requires all four
   boards/pins scopes even though Conductor never creates boards.
4. **While the app has Trial access, every Pin and board it creates is visible only to the account
   owner.** That is Pinterest's sandboxing, not a Conductor bug, and it makes Trial safe for this
   matrix. Trial also caps writes at 300 and analytics at 1,000 requests a day for the whole app.
   Standard access lifts both; the upgrade needs a screen recording of the OAuth flow and a publish.
5. Access tokens last 30 days and refresh tokens 60 days, and every refresh **replaces** the refresh
   token. Conductor persists the new one and serialises refreshes per connection; the 6-hourly metrics
   feed keeps an idle connection's token alive.

## Connect the accounts in Conductor

Only a workspace **ADMIN** can authorize a connection.

1. Nothing to configure for Meta, TikTok, YouTube or Pinterest. All four publish through Conductor's own app,
   whose credentials come from the deployment environment, so the connector page shows a read-only
   note rather than a credential form. If it instead says the deployment has not configured the
   platform app, the `TIKTOK_CLIENT_KEY`/`TIKTOK_CLIENT_SECRET`, `META_APP_ID`/`META_APP_SECRET` or
   `YOUTUBE_OAUTH_CLIENT_ID`/`YOUTUBE_OAUTH_CLIENT_SECRET` or `PINTEREST_APP_ID`/`PINTEREST_APP_SECRET`
   secrets are missing from the backend service.
2. **Authorize** → consent as the account that holds the app role → pick the Page. The connection
   card should show the Page and, if linked, the Instagram username. For TikTok the card shows the
   creator's nickname and caches the privacy levels the account may use. For Pinterest it shows
   `@username` and caches the account's boards.
3. Open a Post's *Destinations* panel. You should see one row per account: the Page, the linked
   Instagram account, the TikTok creator, and a by-hand destination for any platform with no account.
   Open a row (the chevron) for its format control (Feed / Reel / Story), on the Meta rows only.

## The test matrix

Use the seeded MARKETING workflow (with review) for the first pass so nothing goes out without a human
approval, or import `marketing-autopilot.workflow.json` to go straight from Draft to Scheduled.
Schedule every Post at least **15 minutes** out (Facebook's native floor is 10; the extra is slack).

Watch two places while it runs: the Post's Destinations panel (its header line and each row) in the UI, and the
backend log:

```bash
export CONDUCTOR_GCP_PROJECT=ai-conductor-prod
./scripts/logs.sh --since 30m | grep -E 'Armed|Handing off|Dispatching publish|published on|rolled up|stale|failed'
```

`Armed` means a Cloud Task was created for that step; `Handing off` is the native lane giving the post
to the platform's scheduler; `Dispatching publish` is Conductor firing it at the time; `rolled up` is
the Post reaching Published or Failed.

| # | Post | Destination and format | Expect |
|---|---|---|---|
| 1 | One JPEG, caption | Facebook Page, feed | Handed off at approval (`HANDED_OFF`), appears on the Page as a scheduled post, goes live at the time, row `PUBLISHED` with permalink, Post → Published |
| 2 | Three JPEGs | Facebook Page, feed | Multi-photo post, same lifecycle as 1 |
| 3 | One vertical MP4, 3–90 s | Facebook Page, feed **or** reel | Published as a Reel (Meta only accepts Reels for Page video). Reels schedule at most 29 days out |
| 4 | One 9:16 JPEG or ≤60 s MP4 | Facebook Page, story | Row stays `PENDING` until the time, then Conductor fires it (`Dispatching publish`), story on the Page, 1-minute lead accepted |
| 5 | One JPEG, aspect 4:5–1.91:1 | Instagram, feed | `Dispatching publish` at the time, media appears, permalink on the row |
| 6 | 2–10 mixed JPEG/MP4 | Instagram, feed | Carousel, cropped to the first item's aspect (warning at preflight if they differ) |
| 7 | One vertical MP4 + `coverAssetId`, `shareToFeed`, up to 3 `collaborators`, `audioName` | Instagram, reel | Reel with the chosen cover; collaborators receive invites |
| 8 | One 9:16 JPEG | Instagram, story | Story appears; the caption is dropped (preflight warns) |
| 9 | One MP4 ≤ creator cap, `privacyLevel: SELF_ONLY`, toggles, `isAigc`, `videoCoverTimestampMs` | TikTok | Consent given by the creator in their own browser first (the gate blocks without it); an agent run gets the link from `request_tiktok_consent`, post appears privately with the AI label and chosen cover frame |
| 10 | 2–35 JPEG/WEBP, `photoCoverIndex`, `autoAddMusic` | TikTok photo post | Needs the verified URL prefix; cover from the chosen index |
| 11 | Any of 1–3 | Unschedule from Scheduled | Native post disappears from the Page's scheduled posts (`REVOKED`), Post back to Approved |
| 12 | Any failed row | **Retry** on the Post | Row back to `PENDING` with a fresh idempotency key, fires again |
| 13 | One vertical MP4 under 3 min, title, scheduled | YouTube | Uploaded as private with a publish time; the row hands off and the permalink appears. **Until the audit, it stays private after the time** (expected); after it, YouTube flips it public |
| 14 | One 2:3 JPEG (a `2x3` Creative via **Use in Post**), title, caption, board, **Use tracked link**, alt text | Pinterest | Row stays `PENDING` until the time, `Dispatching publish`, Pin appears on the chosen board with the title, description and link; `pin_id` and permalink on the row. On Trial it is visible only when signed in as the account owner |
| 15 | 2–5 JPEG/PNG, board, link | Pinterest | Carousel Pin, same lifecycle as 14; mixed aspects warn at preflight |
| 16 | Pinterest row with a video, or with no board | Pinterest | Refused at the gate: "Pinterest video Pins aren't supported yet" / "has no board chosen" |

For YouTube, row 13 is preceded by connecting a channel (the card shows its title), and followed by a metrics pull
(views, likes, comments, watch time and average view percentage; the last two need `yt-analytics.readonly`).

For Pinterest, before row 14: create a board on Pinterest after connecting, then **Refresh boards** in the
row; the new board must appear in the picker. Opening an approved Post's Pinterest row must not change its
approval (the tracked link is offered with a button, never filled in on open).

Also worth one deliberate failure: a TikTok Post with `privacyLevel: PUBLIC_TO_EVERYONE` on an
unaudited app must be refused at the gate, naming the allowed levels.

## After publishing: confirmation and metrics

- Native destinations (Facebook feed and reels) are confirmed live at the fire time: a `CONFIRM` task
  asks Facebook whether the post is public, once a minute, up to 20 times. A row that never confirms
  ends `FAILED` with the platform's last answer.
- The `post_metrics` feed appears on each connection once it is active and pulls every 6 hours
  (10 calls per pull, posts up to 90 days old). To pull now:
  `POST /api/v1/projects/{projectId}/integrations/{connectorId}/feeds/{feedId}/runs`, then read
  `GET /api/v2/projects/{projectId}/work-items/{id}/publish-metrics` or the MCP `get_post_analytics`.
  Instagram counts likes and comments; Facebook adds shares (feed posts) and reads views and reach
  (feed posts) or views (Reels) via `read_insights`; TikTok needs the `video.list` scope.
  Pinterest reads each Pin's analytics (impressions as views, saves, reactions, comments, pin and
  outbound clicks); Pinterest reports with a 1–2 day lag, so a Pin published today shows numbers after
  a day or two.
- Pinterest's `channel_metrics` feed stores a day only once Pinterest marks it `READY`, so the latest
  one or two days are always missing from the overview. Followers come from the account read at pull
  time; outbound clicks count as website clicks in the Social row; impressions, saves and Pin clicks
  appear in the Social channel's By-platform breakdown.
- Compare the recorded counts for one Facebook feed post and one Reel against what Facebook shows:
  likes should match the reaction total, and views should be non-null (reach too, for the feed post).
  A connection made before `read_insights` returns a reconnect hint instead of views.

## Things that will look like bugs and are not

- **Instagram allows 100 API-published posts per 24 hours.** Conductor checks the quota before
  creating a container and refuses with a message that says to reschedule.
- **A Facebook story cannot be scheduled on Facebook's side**, so its row does not hand off; it waits
  `PENDING` and fires at the time. That is the app-managed lane, not a stuck row.
- **A vertical video under three minutes on YouTube becomes a Short.** Preflight warns.
- **A Pinterest publish that times out or gets a 5xx is not retried automatically.** Pinterest has no
  idempotency key, so a retry could duplicate the Pin (which its spam rules penalise). The row fails
  with "Check the Pinterest profile before retrying"; check, then Retry or Mark published.
- **Signed URLs expire after 15 minutes.** Media is fetched at hand-off or dispatch, so this only
  bites if a platform is slow to pull a large video; the row fails with the platform's message and
  Retry re-signs.

## Sign-off

The feature is proven when rows 1, 3, 4, 5, 7, 8, 9 and 14 have published, one native post has been
unscheduled cleanly, one failed row has been retried, and a metrics pull has filled at least one
target's counts. Record the platform post ids and permalinks from the destination rows in the test
workspace's Post comments so the run can be audited later.
