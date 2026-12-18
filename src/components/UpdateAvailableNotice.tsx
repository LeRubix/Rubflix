import { useSyncExternalStore } from 'react';
import { motion } from 'framer-motion';
import { X } from 'lucide-react';
import {
  RELEASES_URL,
  canInstallUpdates,
  downloadAppUpdate,
  getUpdateInstallState,
  installAppUpdate,
  subscribeUpdateInstall,
} from '../utils/appUpdate';

export function useUpdateInstallState() {
  return useSyncExternalStore(subscribeUpdateInstall, getUpdateInstallState);
}

const mb = (n: number) => `${Math.round(n / 1e6)} MB`;

/** Download → "Restart to update"; a link to the release where this build can't install. */
export function UpdateActionButton({
  latestVersion,
  releaseUrl,
  className,
}: {
  latestVersion: string;
  releaseUrl: string | null;
  className: string;
}) {
  const state = useUpdateInstallState();
  if (!canInstallUpdates()) {
    return (
      <a href={releaseUrl ?? RELEASES_URL} target="_blank" rel="noreferrer" className={className}>
        Get update
      </a>
    );
  }
  if (state.phase === 'downloading') {
    const pct = state.total > 0 ? Math.min(100, Math.round((state.received / state.total) * 100)) : null;
    return (
      <span className={`${className} relative overflow-hidden cursor-default tabular-nums`} aria-live="polite">
        {pct != null && <span className="absolute inset-y-0 left-0 bg-black/15" style={{ width: `${pct}%` }} />}
        <span className="relative">
          {pct != null ? `Downloading ${pct}%` : `Downloading ${mb(state.received)}`}
        </span>
      </span>
    );
  }
  if (state.phase === 'ready' || state.phase === 'installing') {
    return (
      <button type="button" disabled={state.phase === 'installing'} onClick={() => void installAppUpdate()} className={className}>
        {state.phase === 'installing' ? 'Restarting…' : 'Restart to update'}
      </button>
    );
  }
  return (
    <button
      type="button"
      onClick={() => void downloadAppUpdate(latestVersion)}
      className={className}
      title={state.phase === 'error' ? state.message : undefined}
    >
      {state.phase === 'error' ? 'Retry update' : 'Update now'}
    </button>
  );
}

export function UpdateAvailableNotice({
  latestVersion,
  releaseUrl,
  onDismiss,
}: {
  latestVersion: string;
  releaseUrl: string | null;
  onDismiss: () => void;
}) {
  const state = useUpdateInstallState();

  return (
    <motion.div
      role="status"
      initial={{ opacity: 0, y: 28, scale: 0.98 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, y: 20, scale: 0.98 }}
      transition={{ duration: 0.4, ease: [0.16, 1, 0.3, 1] }}
      className="fixed bottom-8 left-1/2 z-[120] w-[min(100%-2rem,30rem)] -translate-x-1/2 pointer-events-auto"
      style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
    >
      <div className="flex items-center gap-3 rounded-md border border-white/10 bg-[#181818]/95 px-4 py-3 shadow-2xl backdrop-blur-md">
        <div className="flex-1 min-w-0 text-sm leading-snug">
          <p className="text-gray-200">
            <span className="text-white font-semibold">
              {state.phase === 'ready' ? 'Update ready' : 'Update available'}
            </span>
            <span className="text-gray-400"> · v{latestVersion}</span>
          </p>
          {state.phase === 'error' && <p className="text-xs text-red-400 truncate" title={state.message}>{state.message}</p>}
          {state.phase === 'ready' && <p className="text-xs text-gray-400">Kudflix will close, update and reopen.</p>}
        </div>
        <UpdateActionButton
          latestVersion={latestVersion}
          releaseUrl={releaseUrl}
          className="shrink-0 rounded bg-white px-3 py-1.5 text-xs font-bold text-black hover:bg-white/90 transition disabled:opacity-60"
        />
        <button
          type="button"
          onClick={onDismiss}
          className="shrink-0 p-1 rounded text-gray-500 hover:text-white transition"
          aria-label="Dismiss update notice"
        >
          <X className="w-4 h-4" />
        </button>
      </div>
    </motion.div>
  );
}
