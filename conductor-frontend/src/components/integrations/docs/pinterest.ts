const doc = `## What it does

Publishes **image Pins and carousel Pins** to a **Pinterest business account**. Conductor holds the approved Post and creates the Pin at the fire time; Pinterest has no scheduling API for this. A Pin carries the Post's title (up to 100 characters) and caption as its description (up to 800), plus an optional destination link, alt text and an AI-modified label.

## Before you connect

Pinterest publishes through Conductor's own reviewed app, so there is no app to register and no redirect URI to enter. You need a **Pinterest business account**. A personal account is refused when you connect: convert it to a free business account in Pinterest's settings first, then connect again. Click **Connect** and approve the access Pinterest asks for.

> **Until Conductor's app is upgraded from Pinterest's Trial access to Standard access, Pins it creates are visible only to the account owner.** They are real Pins on a real board, but nobody else sees them. Pinterest decides when Standard access is granted and publishes no timeline. Treat Pinterest as a way to stage Pins until then, and check the Pin on the profile before relying on it.

## Scopes requested

- \`user_accounts:read\` reads the account's identity and whether it is a business account.
- \`boards:read\` lists the boards you can choose between.
- \`pins:read\` reads a Pin back after it is created, for its link.
- \`pins:write\` and \`boards:write\` create the Pin. Pinterest requires both of them on its Create Pin call. Conductor never creates or edits boards.

## Choosing a board

Every Pin is saved to **one board, chosen per Post** in its destination options. Conductor reads the account's boards when you connect and keeps that list; use **Refresh boards** in the Post's Pinterest options after you create or rename a board on Pinterest. Secret boards are offered too and are marked as secret. A Post cannot be approved without a board.

## What it publishes

- **One image**, or a **carousel of 2 to 5 images**. JPEG or PNG, up to 20 MB each.
- **2:3** (for example 1000 x 1500) is the ideal shape. Other shapes are accepted, but a single image outside 1:2 to 4:5 gets a warning, and a carousel of mixed shapes is cropped to the first image's.
- **No video yet.** A video on a Pinterest destination blocks approval; a manual Pinterest destination can still carry one.
- **Link** is optional but recommended: without one the Pin goes nowhere when clicked. If the workspace has an App Store tracked link, the Post's own link is offered so installs from the Pin are attributed.
- **Alt text** (up to 500 characters) is applied to single-image Pins.

## Limits and behaviour

- Pinterest has no idempotency key. If a create call's outcome is unknown (a server error or timeout), Conductor does **not** retry, because that could post the Pin twice. The Post is marked failed with a note to check the profile first, then retry by hand if the Pin isn't there.
- Pinterest rotates the refresh token on every refresh; Conductor stores the new one each time, so an account that stops working usually needs only a reconnect.
`

export default doc
