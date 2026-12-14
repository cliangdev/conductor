# What Conductor can render

Read this before tagging an idea `RENDER` or `FILM`, and before writing a spec. An idea is `RENDER`
only if every card or frame it needs fits what is listed here, using media that is in
`context/media.json` or that the person has offered as a local file. Anything else is `FILM`, or it
needs changing until it fits.

## Kinds

- **STILL**: one photo with the brand layout over it: headline, optional body, logo lockup and CTA.
  It renders once per placement.
  - **Carousel**: 2–10 cards, rendered at one ratio (default 4:5).
  - **Story**: 2–7 beats, rendered at the `story` placement.
  - Each card or beat can take its own photo; a beat without one inherits the main photo. Every beat
    after the first needs a headline.
- **MOTION**: a short video Conductor animates itself, 3–60 s (default 8 s).
  - Text animation presets: `fade-up`, `word-by-word`, `accent-pop` or `none`.
  - Background: a photo with a slow zoom or pan, or a clip from the library.
  - An end card holds the finished frame for the last 2 s.
  - Audio: the clip's own sound, a library music track, or none (`audio.source` `clip`, `track`, `none`).
  - This is the right tool for a motion-text post: **it does not need filming.**
- **CLIP**: a finished video posted as-is. There is no brand layout and nothing to draft. It only
  applies when the person already has the video. Its sound can be kept, replaced with a library
  track, mixed under, or muted (`audio.source` `clip`, `track`, `mix`, `none`); `mix` needs a clip
  that has sound.
- **CAROUSEL**: finished images posted as-is (1 to 10 slides for 4:5 and 1:1, up to 35 for 9:16
  TikTok photo posts; one slide is a finished still). No brand layout is applied, so it only applies
  when the slides already exist as image files or library media. Slides are ordered per placement
  (`slides`, with `default` as the fallback) and each must match its placement's aspect. Reels,
  Stories and YouTube cannot take its photos; Pinterest takes a carousel's `2x3` slides (2 to 5) as a
  carousel Pin, so a carousel meant for Pinterest needs a `2x3` placement. With a library music track (`audio.source` `track`)
  it also gets a 9:16 slideshow video (`slideshow.slideDurations`, 1 to 10 s per slide; `zoom` default on), because no platform accepts a chosen track on photos. Each
  destination then sends the photos (silent) or that video (`carouselAs`: `photos` or `video`).
  Pacing: always pass `slideshow.slideDurations` explicitly, per slide `clamp(2.4 + 0.14 x words, 3.0,
  4.8)` s from the words on that slide, plus 0.5 s for slide 1 and 0.5 s for an app-screen or chart
  slide. The 0.5 s cross-fade comes out of each slide's time. Write each `slideAltText` entry as a
  description ending in `Text: "first line" / "second line"` (the words on the slide, exactly, lines
  separated by " / "; `Text: none` when there are none): the tool times each slide from these words
  (and screen readers get the on-slide text), and when `slideDurations` is omitted it computes the
  same formula itself (from the `Text:` part, or OCR). With no text at all the default is 3.5 s for
  slide 1 and 3.0 s for the rest. Say the total length when showing the draft.

- **Slideshow** (organic posts): native-looking slides made locally by `compose_slideshow` (photo with
  text, app screenshot with callouts, Notes page, chat, photo grid, stacked before/after, tier list,
  week planner, receipt, placard), then posted as a CAROUSEL (see `references/slideshow-formats.md`).
  This is the default for an organic `RENDER` post. It needs real photos and, for the payoff slide,
  a real app screenshot; it takes no Brand Kit layout. Ads keep using STILL.

- **Composed video** (`compose_video`): one 9:16 MP4 of 3 to 90 s built locally from a timeline: clips
  trimmed to a beat and still images joined by hard cuts (or a 0.5 s fade), with timed text on screen
  from 0 s in the native slideshow look (no Brand Kit), over clip sound, a music file and a voice file
  you already have. It is posted as a CLIP. This is how a 2 to 4 s moving hook opens a body of more
  clips or slides. It needs the footage or generated clips and stills as local files; it cannot make
  footage or long narration; a short voice line comes from `generate_voice_line`. See `references/video-timeline.md`.

## Hard requirements (a draft is refused without them)

- **A photo.** Every STILL needs one, and so does a carousel or story, whose beats inherit the main
  photo. A MOTION needs a photo or a clip as its background. There are no type-only stills. If
  `media.json` has no usable (unblocked) image, a `RENDER` idea needs the person to supply a photo,
  or `media.json` must have `generate: true` so the photo is made with `generate_creative_image`.
- **A headline.** If the Brand Kit requires an accent phrase, the headline needs exactly one
  `*accent phrase*`.
- **Copy rules and approved lines.** Every Brand Kit copy rule applies to the headline, body,
  caption and every beat. Approved lines must run word for word.
- **Real values.** Layouts, themes and placements must exist. The validator names the valid ones
  if not.

## Layouts and controls

- **Layouts:** `stacked`, `bleed` and `split` are dark only; `card` is dark or light. The photo and
  text arrangement is fixed per layout.
  - Pick the layout with `references/layout-guide.md`: `bleed` by default when 9:16 is enabled, `card`
    when the photo must stay readable. `stacked` and `split` are for 4:5 only.
  - **`stacked` drops the body at 4:5.** That includes every card of a 4:5 carousel, and it happens
    silently. If a body line carries meaning (a claim, the product name, the accent phrase), use
    `card`, `split` or `bleed`, or move the line into the headline.
- **Placements:** the kit's enabled placements (usually 9x16, 4x5, 1x1). You can also opt in to
  `story`, `1.91x1`, `2x3` (Pinterest, images only) and `16x9`.
- **`typeOverrides`:** headline size per placement. Use this when text reads too small or too large;
  don't switch layouts to fix it.
- **`layoutOverrides`:** photo height or focal point, for example to make the photo fill more of a
  9:16 frame.
- **Safe zones:** checked automatically at preview, on every placement. A blocking failure, such as
  text or a badge under the platform's buttons, is fixed before anyone is asked to approve.
- **The caption is never drawn on the artwork.** It goes with the post.

## Generated photos

When `media.json` has `generate: true`, one generated photo per card or beat (or as a MOTION
background) is renderable. It comes from `generate_creative_image` (Codex by default, the OpenAI Images API as the fallback):
photographic, no text, logos or screens in the picture, and no depiction of the product unless a real
reference image is supplied. It is `aiGenerated: true`. Run `references/realism-check.md` on every one. Collages, charts and text-in-image stay out.
Ask for a mid-tone scene: under `bleed`, a dark or night scene can render almost black. For a dark scene, use `card`.

## Generated video

When a video route is configured (`conductor doctor` reports it) and the person asked for animation,
motion or a video hook, a clip made by `generate_creative_video` from a still is renderable: as a MOTION
background (`clipPath`) or the opening of a CLIP, 4 to 8 s (Omni 3 to 10), 9:16 or 16:9. It can carry
its own sound, including a short spoken line (about 8 words per 4 s). It is `aiGenerated: true`, costs
money and is never chosen unprompted. Flow and checks: `references/direct.md`, "Video from a still".

## What it cannot do (so the idea needs filming or a rethink)

- Real footage of people, places, cooking or the product in use. A generated clip (below) can stand in
  only when a video route is configured and the person asked for motion.
- Real product screens: they come from screen recordings, never from generation.
- Long voiceover narration (over about 60 words). A short spoken line or short narration is supported:
  `generate_voice_line` makes it (Google Cloud Text-to-Speech, a synthetic voice that needs the AI
  label) and `compose_video` mixes it with word-timed captions; see `references/video-timeline.md`,
  "Voice". A generated clip's own short spoken line is also supported (below).
- Cutting or trimming a clip any other way: the trim and join live in `compose_video`, and it has no
  speed changes, effects, transitions beyond cut and fade, or captions that follow speech.
- Charts, illustrations, or text inside a generated image. In a STILL each card is one photo plus
  text; grids, stacks and collages exist only as slideshow slides (above).
- Anything that relies on a product claim the brief can't confirm. That's a copy problem, not a
  rendering one: soften the claim or drop the idea.
