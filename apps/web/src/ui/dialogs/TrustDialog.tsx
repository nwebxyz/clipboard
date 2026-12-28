import Dialog from '@mui/material/Dialog';
import { useId } from 'react';
import type { MemberView } from '../../client/types';
import { t } from '../../i18n';
import { Rich } from '../../i18n/Rich';
import { messageOf } from '../../i18n/message';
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
        {t('trust.title')}
      </h2>
      <p className="sub" id={textId} style={{ marginTop: 8 }}>
        <Rich
          text="trust.text"
          names={{
            device: <b>{deviceLabel(view.member.info)}</b>,
            code: <span className="sid">{view.checkCode}</span>,
          }}
        />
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
            trust.run(
              async (engine) => {
                await engine.trustAndAccept(clipboardId, memberId);
                onClose();
              },
              approveFailure(messageOf('failed.trust')),
            )
          }
        >
          {t('action.trust')}
        </button>
        <button
          type="button"
          className="btn btn-text"
          disabled={trust.busy}
          onClick={onClose}
        >
          {t('action.cancel')}
        </button>
      </div>
    </Dialog>
  );
}
