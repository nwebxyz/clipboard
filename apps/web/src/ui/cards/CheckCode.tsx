import { Rich } from '../../i18n/Rich';

/*
 * The confirmation code (docs/transfer-protocol.md, "The confirmation
 * code"), with the mockup's tooltip (`.check[data-tip]`), which screen
 * readers get as the code's description. In normal weight on a row ("check
 * code 9HXW"); `big` is the highlighted one of a waiting card or an invite
 * ("Check code K7Q2" in `.check-big`). Inside a row's summary, a click on
 * the code shows its tooltip without folding the row.
 */

const keepRow = (e: { preventDefault(): void }) => e.preventDefault();

export interface CheckCodeProps {
  code: string;
  /** What the other screen shows, and what to do if it differs. */
  tip: string;
  big?: boolean;
}

export function CheckCode({ code, tip, big = false }: CheckCodeProps) {
  if (big) {
    return (
      <div className="check-big">
        <span
          className="check"
          tabIndex={0}
          data-tip={tip}
          aria-description={tip}
        >
          <Rich
            text="card.checkCodeBig"
            names={{ code: <b className="sid">{code}</b> }}
          />
        </span>
      </div>
    );
  }
  return (
    <span
      className="check"
      tabIndex={0}
      data-tip={tip}
      aria-description={tip}
      onClick={keepRow}
    >
      <Rich
        text="card.checkCode"
        names={{ code: <span className="sid">{code}</span> }}
      />
    </span>
  );
}
