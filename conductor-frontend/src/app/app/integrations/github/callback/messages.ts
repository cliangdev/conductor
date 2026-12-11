// What the GitHub connect page says for each refusal code the backend returns (problem+json `code`).
// The backend's own `detail` is deliberately not shown: these are the product's words.

export const GITHUB_CALLBACK_MESSAGES: Record<string, string> = {
  github_installation_in_use:
    'That GitHub installation is already connected to another workspace. Disconnect it there first, or install the app on a different account.',
  github_installation_not_yours:
    'Your GitHub account does not have access to that installation, so Conductor cannot connect it. Sign in to GitHub with the account that installed the app and try again.',
  github_authorization_required:
    'GitHub App user authorization is not enabled, so GitHub did not tell Conductor who you are. An admin needs to turn on "Request user authorization (OAuth) during installation" in the GitHub App settings.',
  github_authorization_failed:
    'GitHub did not accept the sign-in for this connection. Start the connection again from the GitHub integration page.',
  github_app_not_configured:
    'GitHub connections are switched off on this server until its GitHub App is fully set up. Ask the person who runs this Conductor server.',
  github_state_other_user:
    'This GitHub connection was started by someone else. Start it again from the GitHub integration page while signed in as yourself.',
  github_state_expired:
    'This GitHub connection attempt has expired. Start it again from the GitHub integration page.',
  github_not_editor:
    'You need the Editor or Admin role in this workspace to connect GitHub.',
  github_unavailable: 'GitHub could not be reached. Try again in a moment.',
}

export const GITHUB_CALLBACK_FALLBACK = 'Something went wrong connecting GitHub. Please try again.'
export const GITHUB_CALLBACK_MISSING =
  'GitHub did not send the details Conductor needs. Start the connection again from the GitHub integration page.'
export const GITHUB_CALLBACK_REQUESTED =
  'Your request to install the app was sent to the GitHub organization owner. Once they approve it, connect GitHub again from the integration page.'

export function githubCallbackMessage(code: string | undefined): string {
  return (code && GITHUB_CALLBACK_MESSAGES[code]) || GITHUB_CALLBACK_FALLBACK
}
