'use client';

import { useState } from 'react';
import { apiPost, apiErrorMessage } from '@/lib/api';
import { Button } from '@/components/ui/button';

type Environment = 'production' | 'sandbox';

/** Whether the Production/Sandbox choice applies: only to admins, and only where the deployment has a sandbox app. */
export function offersSandboxChoice(sandboxAvailable: boolean | undefined, isAdmin: boolean): boolean {
  return sandboxAvailable === true && isAdmin;
}

/**
 * Authorize control for TikTok. Admins on a deployment with a sandbox app pick Production (default)
 * or Sandbox; everyone else gets the plain flow, and the request body stays `{}` exactly as before.
 */
export function TikTokConnectChoice({
  projectId,
  connectorId = 'tiktok',
  accessToken,
  sandboxAvailable,
  isAdmin,
  disabled,
  onError,
}: {
  projectId: string;
  connectorId?: string;
  accessToken: string | null | undefined;
  sandboxAvailable?: boolean;
  isAdmin: boolean;
  disabled?: boolean;
  onError: (message: string) => void;
}) {
  const [environment, setEnvironment] = useState<Environment>('production');
  const showChoice = offersSandboxChoice(sandboxAvailable, isAdmin);
  const sandboxChosen = showChoice && environment === 'sandbox';
  // `disabled` means the Production platform app is missing; a Sandbox authorization runs on its own app,
  // which is present whenever the choice is offered.
  const blocked = disabled && !sandboxChosen;

  const authorize = async () => {
    if (!accessToken) return;
    const body = sandboxChosen ? { environment } : {};
    try {
      const result = await apiPost<{ authorizationUrl: string }>(
        `/api/v1/projects/${projectId}/integrations/${connectorId}/oauth/authorize`,
        body,
        accessToken
      );
      window.location.href = result.authorizationUrl;
    } catch (e) {
      onError(apiErrorMessage(e, 'Could not start authorization. Please try again.'));
    }
  };

  return (
    <div className="space-y-3">
      {/* shortcut: components/ui has no RadioGroup primitive, so native radios; swap in one when it lands. */}
      {showChoice && (
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium text-foreground mb-1">Environment</legend>
          <label className="flex items-center gap-2 text-sm text-foreground">
            <input
              type="radio"
              name={`tiktok-environment-${projectId}`}
              checked={environment === 'production'}
              onChange={() => setEnvironment('production')}
            />
            Production
          </label>
          <label className="flex items-center gap-2 text-sm text-foreground">
            <input
              type="radio"
              name={`tiktok-environment-${projectId}`}
              checked={environment === 'sandbox'}
              onChange={() => setEnvironment('sandbox')}
            />
            Sandbox
          </label>
          <p className="text-xs text-muted-foreground">
            For TikTok app review, with sandbox target users.
          </p>
        </fieldset>
      )}
      <Button type="button" onClick={authorize} disabled={blocked}>
        Authorize
      </Button>
    </div>
  );
}
