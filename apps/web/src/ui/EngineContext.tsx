import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useMemo,
  useSyncExternalStore,
} from 'react';
import type { Engine, EngineState } from '../client/types';
import type { Message } from '../i18n/message';

/*
 * Hands the engine, and what the page shows around it, to every component.
 * The page reads the engine's state only through `useEngineState`, so it
 * renders again whenever the engine's state changes what it shows.
 */

/** What the page shows around the engine: set once, at start. */
export interface AppInfo {
  /**
   * A label the header shows, from the mock backend (the demo). Never set
   * in a real build, so no demo text ships with it.
   */
  demoLabel?: Message;
  /** The source code link (`VITE_GITHUB_URL`). Undefined hides it. */
  githubUrl?: string;
  /**
   * The Contact page's address (`VITE_CONTACT_EMAIL`). Undefined: no Contact
   * page, and no link to one.
   */
  contactEmail?: string;
}

export interface EngineProviderProps extends AppInfo {
  engine: Engine;
  children?: ReactNode;
}

interface EngineContextValue {
  engine: Engine;
  info: AppInfo;
}

const EngineContext = createContext<EngineContextValue | null>(null);

export function EngineProvider({
  engine,
  demoLabel,
  githubUrl,
  contactEmail,
  children,
}: EngineProviderProps) {
  const value = useMemo(
    () => ({ engine, info: { demoLabel, githubUrl, contactEmail } }),
    [engine, demoLabel, githubUrl, contactEmail],
  );
  return <EngineContext value={value}>{children}</EngineContext>;
}

function useEngineContext(): EngineContextValue {
  const value = useContext(EngineContext);
  if (value === null) {
    throw new Error('No EngineProvider above this component');
  }
  return value;
}

export function useEngine(): Engine {
  return useEngineContext().engine;
}

export function useAppInfo(): AppInfo {
  return useEngineContext().info;
}

/**
 * The part of the engine's state that `select` picks. The component renders
 * again only when that part changes (by `Object.is`), so `select` should
 * return a part of the state, or a primitive, rather than a new object.
 */
export function useEngineState<T>(select: (s: EngineState) => T): T {
  const engine = useEngine();
  const subscribe = useCallback(
    (onChange: () => void) => engine.subscribe(onChange),
    [engine],
  );
  // The engine's state is immutable: a new object on each change. So the
  // pick is worked out again only for a new state or a new `select`, and
  // React gets the same value back until one of them changes.
  const getSnapshot = useMemo(() => {
    let last: { state: EngineState; value: T } | undefined;
    return () => {
      const state = engine.getState();
      if (last?.state !== state) {
        last = { state, value: select(state) };
      }
      return last.value;
    };
  }, [engine, select]);
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
