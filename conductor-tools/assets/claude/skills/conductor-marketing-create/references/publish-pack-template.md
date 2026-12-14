# Publish pack

Two files in the run folder, written by the orchestrator in stage S5b from the scriptwriter's
`## Publish copy` section in `script.md`, the art director's `## Publish assets` section in
`direction.md`, and the compliance results (`compliance-checklist.md`). The pack is what the
publisher uses later to pre-fill the Post, so it holds only what the Post needs. A run never
creates a Post.

Short-form craft this encodes: the search keyword sits in the caption's opening words, on-screen
text and speech (TikTok search reads all three); a hook swap is the standard creative iteration;
hook rate is 3-second plays over impressions and hold rate is completions over 3-second plays;
posts work with the sound off.

## Hook types

Tag every hook, in ideas and in the pack, with one of: `question`, `bold-claim`,
`pattern-interrupt`, `relatable-pain`, `how-to`, `number`, `curiosity-gap`, `story`,
`social-proof`. Use another short kebab-case word only when none fits.

## publish-pack.md (for people)

One section per platform the brief asks for. Omit a platform it does not.

```
# Publish pack: <title>

Run: <runId>   Creative: <display id, or "not yet committed">   Tags: hook <type>, angle <angle>, format <format>, archetype <archetype or none>, hypothesis <H<n> or none>

## <Platform> (<feed | reel | story>, as the destination's formats allow)
- **Caption:** <final text; the search keyword is in the first line, within the first ~125
  characters; the call to action names the app so it is searchable ("search <App> in the App
  Store"), because captions hold no clickable link; within the platform's limit>
- **Hashtags:** <3 to 5>
- **Pinned comment (post manually):** <text, such as where to get the app, or "none">. Conductor cannot post comments.
- **Link in bio / Stories:** <"link in bio is set" and, for a post that promotes an app or offer,
  "repost to Instagram Stories with a link sticker">. Manual steps.
- **Branded-content setting:** <the platform's branded-content or "your brand" toggle for a brand's
  own promotional post, and the AI label when a generated photo is used>
- **Cover frame:** <video: timestamp in seconds and what is on it; carousel: card 1; still: n/a>
- **Alt text:** <one line per image or card, in order>
- **On-screen text placement:** <where each line sits, inside the safe zone>
- **Sound:** <source and licence: original audio | Commercial Music Library track "<name>" |
  library track id and its licence | clip's own sound | none>
- **Posting window:** <best hour and weekday from get_marketing_insights byHour/byWeekday for this
  platform, with the window it came from, or "no data yet">
- **Options:** <the option keys and values this platform gets, from publish-pack.json>

## Alternate hooks (spares for later pieces with their own bodies, not a re-post of this one)
1. <hook line> (<hookType>)
2. <hook line> (<hookType>)
3. <optional>

## Compliance
<the table from compliance-checklist.md: check, answer, what was done, option set>

## Numbers and sources
| Number as written | Where it appears | Source record | Value in source |
|---|---|---|---|
| <"10 ingredients", "25 min", "420 kcal"> | <card or caption> | <recipe, page or brief> | <value there> |
(Write "none" if the post has no numbers. Every number must match its source.)

## Banned-copy check
<"clean: no banned line or visual from context/banned.md appears in the specs, script, image
prompts, captions or this pack", or the hit and how it was fixed>

## Third-party assets
| Asset | Whose | Permission or licence |
|---|---|---|
| <music, footage, logo, meme, likeness, trademark, parody> | ... | ... |
(Write "none" if the post uses only the brand's own and generated-by-Conductor material.)
```

## publish-pack.json (for the publisher)

```json
{
  "creativeId": null,
  "creativeState": null,
  "platforms": [
    {
      "platform": "tiktok",
      "format": "feed",
      "captionOverride": "<final caption>",
      "options": { "brandOrganicToggle": true, "isAigc": false, "videoCoverTimestampMs": 1500 }
    },
    {
      "platform": "instagram",
      "format": "feed",
      "captionOverride": "<final caption>",
      "options": { "altText": "<alt text for a single feed image>" }
    }
  ],
  "numbers": [{ "number": "10 ingredients", "appearsIn": "card 2", "source": "<recipe or page>", "sourceValue": "10" }],
  "bannedCopyCheck": "clean",
  "altText": ["<card 1 alt text>", "<card 2 alt text>"],
  "alternateHooks": [{ "hook": "<line>", "hookType": "question" }],
  "tags": { "hookType": "bold-claim", "angle": "utility-education", "format": "carousel", "archetype": "numbered-list", "hypothesis": "H3" }
}
```

Rules:

- `creativeId` is null until the person approves the commit (S6, On Approve), then it is the
  Creative's id. A `FILM` run leaves it null: the publisher is pointed at the pack by the person.
- `creativeState` is the Creative's state after S6 (`READY`, or `DRAFT` if something still blocks it).
- `platforms[]` items are shaped to drop straight into `create_post` targets or
  `set_publish_targets` targets: `platform`, `format` (`feed`, `reel` or `story`, and only one the destination's `formats` offers: at the time
  of writing TikTok, YouTube and Pinterest are feed only, Facebook and Instagram offer all three),
  `captionOverride`, and `options`. Name `options` `publishOptions` for `set_publish_targets`. They
  carry no account: the publisher resolves the account (`account` or `connectionId`) from
  `list_publish_targets`. `captionOverride` is ignored on a story.
- `captionOverride` is the **complete text that gets posted**: the caption, then a blank line, then that
  platform's hashtags. The publisher posts it as-is, so hashtags listed only in `publish-pack.md` never
  reach the platform. The pinned comment is the one thing that stays out: it is posted by hand.
- `options` holds real option keys only, in the camelCase the destination reports under
  `optionKeys`. Never add a key that is not in this table, and never `privacyLevel` (the person
  picks it from the account's allowed levels at publish time):

  | Platform | Keys the pack may set | Applies to |
  |---|---|---|
  | TikTok | `brandContentToggle`, `brandOrganicToggle` | video and photo posts |
  | TikTok | `isAigc` | video posts only |
  | TikTok | `videoCoverTimestampMs` (milliseconds, from the cover frame) | video posts only |
  | TikTok | `disableComment` | video and photo posts |
  | TikTok | `disableDuet`, `disableStitch` | video posts only |
  | Instagram | `altText` (at most 1000 characters) | a single feed image only |
  | Instagram | `audioName`, `shareToFeed`, `collaborators` (at most 3, not on a carousel) | reels only |
  | YouTube | `containsSyntheticMedia` | video |
  | Pinterest | `link` (absolute http(s) URL), `altText` (at most 500 characters, single images only) | images |
  | Pinterest | `aiModified` | images |
  | any of TikTok, Instagram, Facebook, YouTube | `carouselAs` (`photos` or `video`) | a CAROUSEL Creative with a music track only |

  Set only what the compliance check or the plan decided: leave a key out rather than writing a
  default. Keys that need a Post's own asset id (`coverAssetId`, `thumbnailAssetId`,
  `photoCoverIndex`) and Pinterest's `boardId` (one of the account's boards, chosen by the person) are not known until media is attached to a Post, so the pack does not carry
  them; the cover frame is in `publish-pack.md` for the publisher to act on.
- `numbers` has one item per number on a card, slide or caption (empty array if none), each matching
  its source record. `bannedCopyCheck` is `"clean"` or a short note of the hit and its fix.
- `altText` is one string per image or card, in order. It is also the source for the Creative's
  own `altText` field.
- `alternateHooks` and `tags` are for learning and experiments, not for publishing. `tags` is also
  copied into `run.json`.
- `tags.angle` is the ideator's angle: `story-emotion`, `utility-education` or `trend-humor`.
  `tags.format` is the idea's format (`still`, `carousel`, `story`, `motion`, `clip` or `film`; map the idea template's formats: story sequence -> `story`, motion text over photo or clip -> `motion`, talking head, demo, skit or other -> `film`; `clip` is for a finished video posted as-is).
- `tags.archetype` is the slideshow archetype from `references/slideshow-formats.md` in kebab-case
  (omit it for anything else). `tags.hypothesis` is the `H<n>` the run tests, from `context/learning.md`
  (omit it when none). Vocabulary and meaning: `references/learning-loop.md`.
- Valid JSON, no comments.
