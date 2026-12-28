import ClickAwayListener from '@mui/material/ClickAwayListener';
import Popper from '@mui/material/Popper';
import { create as createQr } from 'qrcode';
import {
  type PointerEvent,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import { t } from '../../../i18n';
import { Icon } from '../../icons';

/*
 * The clipboard link as a QR code, small on the card. A mouse over it, a
 * click, a tap or Enter shows it 3× as big in a pop-up, to scan from further
 * away. The pop-up opens over the small code, so the mouse is on it from the
 * start; it goes when the mouse leaves, and with its Close, Escape or a click
 * anywhere else. It's drawn outside the card, which would cut it off
 * (`.clips` clips what's above and below it). The QR is drawn on this
 * device, from the link alone.
 */

/** The QR code's dark modules as one SVG path, a rectangle per run in a row. */
function qrPath(text: string): { size: number; d: string } {
  const { modules } = createQr(text, { errorCorrectionLevel: 'M' });
  const { size } = modules;
  let d = '';
  for (let y = 0; y < size; y++) {
    let x = 0;
    while (x < size) {
      if (!modules.get(y, x)) {
        x++;
        continue;
      }
      const start = x;
      while (x < size && modules.get(y, x)) {
        x++;
      }
      const run = x - start;
      d += `M${start} ${y}h${run}v1h-${run}z`;
    }
  }
  return { size, d };
}

/**
 * Over the small code: the big one's corner on the small one's, past the
 * pop-up's padding and heading (home.css, `.qr-pop`), and always whole on
 * the screen.
 */
const OVER_THE_CODE = [
  { name: 'flip', enabled: false },
  {
    name: 'offset',
    options: {
      offset: ({ reference }: { reference: { height: number } }) => [
        -15,
        -reference.height - 55,
      ],
    },
  },
  { name: 'preventOverflow', options: { altAxis: true, padding: 8 } },
];

export function QrCode({ text }: { text: string }) {
  const { size, d } = useMemo(() => qrPath(text), [text]);
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const popupId = useId();

  useEffect(() => {
    if (!open) {
      return undefined;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [open]);

  /** A finger only taps: it "leaves" as soon as it lifts. */
  const onHover = (e: PointerEvent, over: boolean) => {
    if (e.pointerType !== 'touch') {
      setOpen(over);
    }
  };

  const code = (className: string) => (
    <svg
      className={className}
      viewBox={`0 0 ${size} ${size}`}
      shapeRendering="crispEdges"
      role="img"
      aria-label={t('owner.qrCode')}
    >
      <path style={{ fill: 'var(--ink)' }} d={d} />
    </svg>
  );

  return (
    <ClickAwayListener onClickAway={() => setOpen(false)}>
      {/* The pop-up is inside it for React, so a mouse on it hasn't left. */}
      <div
        className="qr-zone"
        onPointerEnter={(e) => onHover(e, true)}
        onPointerLeave={(e) => onHover(e, false)}
      >
        <button
          ref={button}
          type="button"
          className="qr-open"
          aria-label={t('owner.biggerQrCode')}
          aria-expanded={open}
          aria-controls={open ? popupId : undefined}
          onClick={() => setOpen(true)}
        >
          {code('qr')}
        </button>
        <Popper
          id={popupId}
          className="qr-pop"
          role="dialog"
          aria-label={t('owner.qrCode')}
          open={open}
          anchorEl={() => button.current!}
          placement="bottom-start"
          modifiers={OVER_THE_CODE}
        >
          <div className="qr-head">
            {t('owner.scanToJoin')}
            <button
              type="button"
              className="qr-close"
              aria-label={t('action.close')}
              onClick={() => {
                setOpen(false);
                button.current?.focus({ preventScroll: true });
              }}
            >
              <Icon name="close" size={16} strokeWidth={2.2} />
            </button>
          </div>
          {code('qr big')}
        </Popper>
      </div>
    </ClickAwayListener>
  );
}
