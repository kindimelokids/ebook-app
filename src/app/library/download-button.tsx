'use client';

import { useState } from 'react';
import { Icon } from '../../modules/ui-kit/index.ts';
import { askForLink } from './download.ts';

/**
 * A version's one "Download screen PDF": asks for a 15-minute link and opens it. A session gone sends the user to sign in and back to
 * this page; any other refusal says the file could not be got, and the button asks again. The words come from the page, in its language.
 */
export function DownloadButton({ versionId, label, failedText }: { versionId: string; label: string; failedText: string }) {
  const [state, setState] = useState<'idle' | 'asking' | 'failed'>('idle');
  async function go() {
    setState('asking');
    const answer = await askForLink(versionId);
    if ('link' in answer) {
      setState('idle');
      window.location.assign(answer.link);
    } else if ('signIn' in answer) {
      window.location.assign(`/sign-in?returnTo=${encodeURIComponent(window.location.pathname)}`);
    } else {
      setState('failed');
    }
  }
  return (
    <div className="stack-s">
      <button type="button" className="btn sec sm" data-download={versionId} disabled={state === 'asking'} onClick={go}>
        <Icon name="download" />
        {label}
      </button>
      {state === 'failed' && (
        <p className="small" role="alert" data-download-failed={versionId}>
          {failedText}
        </p>
      )}
    </div>
  );
}
