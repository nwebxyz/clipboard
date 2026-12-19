import Dialog from '@mui/material/Dialog';
import { useId } from 'react';
import type { MemberView } from '../../client/types';
import { approveFailure, useAction } from '../cards/useAction';
import { deviceLabel } from '../deviceInfo';

/*
 * Trust & accept on a new device of the account (docs/transfer-protocol.md,
 * "Trusted devices"): the device, the confirmation code to compare, then
 * Trust (trusts it and lets it in) or Cancel (nothing changes).
 */

export interface TrustDialogProps {
  open: boolean;
  clipboardId: string;
  view: MemberView;
  onClose(): void;
}

export function TrustDialog({
  open,
  clipboardId,
  view,
  onClose,
}: TrustDialogProps) {
  const titleId = useId();
  const textId = useId();
  const trust = useAction();
  const memberId = view.member.id;

  return (
    <Dialog
      open={open}
      onClose={() => {
        if (!trust.busy) {
          onClose();
        }
      }}
      aria-labelledby={titleId}
      aria-describedby={textId}
    >
      <h2 className="sec" id={titleId}>
        Trust this device?
      </h2>
      <p className="sub" id={textId} style={{ marginTop: 8 }}>
        <b>{deviceLabel(view.member.info)}</b> is signed in to your account.
        Check that it shows the code{' '}
        <span className="sid">{view.checkCode}</span>. Once trusted, it joins
        your clipboards on its own.
      </p>
      {trust.error !== null && (
        <p
          className="sub"
          role="alert"
          style={{ marginTop: 8, color: 'var(--warn)' }}
        >
          {trust.error}
        </p>
      )}
      <div className="overlay-actions">
        <button
          type="button"
          className="btn btn-primary"
          disabled={trust.busy || view.checkCode === undefined}
          onClick={() =>
            trust.run(async (engine) => {
              await engine.trustAndAccept(clipboardId, memberId);
              onClose();
            }, approveFailure("Couldn't trust this device. Try again."))
          }
        >
          Trust
        </button>
        <button
          type="button"
          className="btn btn-text"
          disabled={trust.busy}
          onClick={onClose}
        >
          Cancel
        </button>
      </div>
    </Dialog>
  );
}
