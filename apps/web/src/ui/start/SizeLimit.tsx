import { Rich } from '../../i18n/Rich';
import { useLogIn } from '../dialogs/LoginDialog';
import { useEngineState } from '../EngineContext';
import { formatSize } from '../format';
import { sizeLimitsOf } from '../sizeLimits';

/*
 * How large a file may be, in the drop zone, so nobody learns it from a
 * refusal: "Up to 10 MB per file, or 100 MB with a free login". Both numbers
 * are the API's, from the stream's Limits, which come a moment after the page:
 * until then the line keeps its place, empty, so nothing moves when it shows.
 */
export function SizeLimit() {
  const logInAsAsked = useLogIn();
  const known = useEngineState((s) => s.limits !== null);
  const max = useEngineState((s) => sizeLimitsOf(s).max);
  const loginMax = useEngineState((s) => sizeLimitsOf(s).loginMax);
  if (max === undefined) {
    // Known and absent: unlimited.
    return known ? null : <p className="size-limit" />;
  }
  const size = <b>{formatSize(max)}</b>;
  return (
    <p className="size-limit">
      {loginMax === undefined ? (
        <Rich text="start.sizeLimit" names={{ size }} />
      ) : (
        <Rich
          text="start.sizeLimitLogin"
          names={{ size, loginSize: <b>{formatSize(loginMax)}</b> }}
          tags={{
            login: (
              <button
                type="button"
                className="inline-link"
                // One the person gives up on leaves things as they were.
                onClick={() => void logInAsAsked().catch(() => {})}
              />
            ),
          }}
        />
      )}
    </p>
  );
}
