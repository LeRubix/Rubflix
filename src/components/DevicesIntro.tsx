import { Monitor, RefreshCw, Smartphone } from 'lucide-react';
import { ConfirmDialog } from './ConfirmDialog';

const FEATURES = [
  { icon: Smartphone, title: 'Phone remote', text: 'Control playback and pick what to watch from your phone.' },
  { icon: RefreshCw, title: 'Sync PCs', text: 'Pick up where you left off on another PC.' },
  { icon: Monitor, title: 'Watch from another PC', text: 'Play its titles here.' },
];

/** Shown once, to introduce the device features added in 1.6.0. */
export function DevicesIntro({ open, appName, onClose, onSetUp }: { open: boolean; appName: string; onClose: () => void; onSetUp: () => void }) {
  return (
    <ConfirmDialog
      open={open}
      title={`${appName} now works with your other devices`}
      confirmLabel="Set up devices"
      cancelLabel="Not now"
      onClose={onClose}
      onConfirm={onSetUp}
    >
      <ul className="mt-5 space-y-4">
        {FEATURES.map(({ icon: Icon, title, text }) => (
          <li key={title} className="flex gap-4">
            <Icon className="w-5 h-5 mt-0.5 shrink-0 text-white" />
            <div>
              <p className="font-semibold text-white">{title}</p>
              <p>{text}</p>
            </div>
          </li>
        ))}
      </ul>
      <p className="mt-5 text-xs text-gray-500">You can set this up any time in Settings, under Devices.</p>
    </ConfirmDialog>
  );
}
