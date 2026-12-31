import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { Loader2, Monitor, Smartphone, X } from 'lucide-react';
import { networkCall, useNetworkStatus } from '../hooks/useNetwork';
import { qrCode } from '../utils/qr';
import { ConfirmDialog } from './ConfirmDialog';
import { BTN, BTN_GHOST, BTN_PRIMARY, Group, Row, Toggle } from './settingsParts';

const messageOf = (err: unknown) => (err instanceof Error ? err.message : String(err));

function ago(ms: number): string {
  const minutes = Math.round((Date.now() - ms) / 60000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  return hours < 24 ? `${hours} h ago` : new Date(ms).toLocaleDateString();
}

function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation(); // Settings stays open
      onClose();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);
  return createPortal(
    <div
      className="fixed inset-0 z-[600] bg-black/80 flex items-center justify-center p-4"
      style={{ zoom: 'var(--ui-zoom)', WebkitAppRegion: 'no-drag' } as React.CSSProperties}
      onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div role="dialog" aria-modal="true" aria-label={title} className="w-full max-w-md rounded-lg bg-[#181818] border border-white/10 shadow-2xl p-6">
        <div className="flex items-start justify-between gap-4 mb-4">
          <h3 className="text-lg font-bold text-white">{title}</h3>
          <button type="button" onClick={onClose} aria-label="Close" className="p-1 -m-1 text-gray-400 hover:text-white transition">
            <X className="w-5 h-5" />
          </button>
        </div>
        {children}
      </div>
    </div>,
    document.body,
  );
}

function QrCode({ text }: { text: string }) {
  const path = useMemo(
    () => qrCode(text).flatMap((row, y) => row.flatMap((dark, x) => (dark ? `M${x + 4} ${y + 4}h1v1h-1z` : []))).join(''),
    [text],
  );
  return (
    <svg viewBox="0 0 41 41" shapeRendering="crispEdges" className="w-56 h-56 rounded-md bg-white mx-auto" role="img" aria-label="QR code for your phone's camera">
      <path d={path} fill="#000" />
    </svg>
  );
}

function PhoneDialog({ phoneCount, onClose }: { phoneCount: number; onClose: () => void }) {
  const [code, setCode] = useState<{ url: string; address: string; expires: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [startCount] = useState(phoneCount);
  const connected = phoneCount > startCount;

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const renew = () =>
      networkCall<NonNullable<typeof code>>('newPhoneCode').then(
        (c) => {
          setCode(c);
          timer = setTimeout(renew, c.expires - Date.now());
        },
        (err) => setError(messageOf(err)),
      );
    void renew();
    return () => {
      clearTimeout(timer);
      void networkCall('cancelPhoneCode').catch(() => {});
    };
  }, []);

  return (
    <Dialog title={connected ? 'Phone connected' : 'Connect a phone'} onClose={onClose}>
      {connected ? (
        <>
          <p className="text-sm text-gray-300 mb-5">Add the page to your phone's home screen to open it like an app.</p>
          <div className="flex justify-end">
            <button type="button" className={BTN_PRIMARY} onClick={onClose}>Done</button>
          </div>
        </>
      ) : error ? (
        <p className="text-sm text-red-400" role="alert">{error}</p>
      ) : code ? (
        <>
          <QrCode text={code.url} />
          <ol className="mt-5 space-y-2.5 text-sm text-gray-300 list-decimal pl-5">
            <li>On the same Wi-Fi, scan this with your phone's camera.</li>
            <li>
              Your browser will say the connection isn't private. That's expected: this PC makes its own certificate. Check that the address is{' '}
              <span className="text-white font-semibold">{code.address}</span>, then choose Advanced or Show Details and continue.
            </li>
          </ol>
          <p className="mt-4 text-xs text-gray-500">Works for one phone. Don't share it: it lets a phone control Kudflix.</p>
        </>
      ) : (
        <Loader2 className="w-6 h-6 animate-spin text-gray-400 mx-auto my-20" />
      )}
    </Dialog>
  );
}

type FoundPc = { id: string; name: string; host: string; port: number };

function PairDialog({ status, onClose }: { status: NetworkStatus; onClose: () => void }) {
  const [found, setFound] = useState<FoundPc[]>([]);
  const [connecting, setConnecting] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const pairing = status.pairing;

  useEffect(() => {
    let stopped = false;
    void (async () => {
      await networkCall('openPairing').catch((err) => setError(messageOf(err)));
      while (!stopped) {
        const list = await networkCall<FoundPc[]>('findPcs').catch(() => []);
        if (!stopped) setFound(list);
        await new Promise((r) => setTimeout(r, 2000));
      }
    })();
    return () => {
      stopped = true;
      void networkCall('closePairing').catch(() => {});
    };
  }, []);

  const connect = async (pc: FoundPc) => {
    setConnecting(pc.id);
    setError(null);
    await networkCall('pairWith', { host: pc.host, port: pc.port }).catch((err) => setError(messageOf(err)));
    setConnecting(null);
  };

  if (pairing && 'done' in pairing && pairing.done.ok) {
    return (
      <Dialog title={`Paired with ${pairing.done.name}`} onClose={onClose}>
        <p className="text-sm text-gray-300 mb-5">Profiles are syncing, and each PC's titles show up on the other. You can turn either off under Devices.</p>
        <div className="flex justify-end">
          <button type="button" className={BTN_PRIMARY} onClick={onClose}>Done</button>
        </div>
      </Dialog>
    );
  }
  if (pairing && 'code' in pairing) {
    return (
      <Dialog title={`Pair with ${pairing.name}?`} onClose={onClose}>
        <p className="text-sm text-gray-300">Check that {pairing.name} shows this same code.</p>
        <p className="my-6 text-center text-4xl font-bold tracking-[0.2em] text-white tabular-nums">{pairing.code.slice(0, 3)} {pairing.code.slice(3)}</p>
        {pairing.confirmed ? (
          <p className="flex items-center justify-center gap-2 text-sm text-gray-300">
            <Loader2 className="w-4 h-4 animate-spin" /> Now confirm on {pairing.name}
          </p>
        ) : (
          <div className="flex justify-end gap-2">
            <button type="button" className={BTN_GHOST} onClick={() => void networkCall('confirmPairing', false)}>They're different</button>
            <button type="button" className={BTN_PRIMARY} onClick={() => void networkCall('confirmPairing', true)}>The codes match</button>
          </div>
        )}
      </Dialog>
    );
  }
  const problem = error ?? (pairing && 'done' in pairing ? pairing.done.error : null);
  return (
    <Dialog title="Pair another PC" onClose={onClose}>
      <p className="text-sm text-gray-300 mb-4">On the other PC, open Settings, then Devices, and choose Pair a PC there too.</p>
      <div className="space-y-2">
        {found.map((pc) => (
          <button
            key={pc.id}
            type="button"
            disabled={connecting !== null}
            onClick={() => void connect(pc)}
            className="w-full flex items-center gap-3 rounded-md border border-white/10 hover:border-white/40 px-4 py-3 text-left transition disabled:opacity-60"
          >
            <Monitor className="w-5 h-5 text-gray-400" />
            <span className="flex-1 min-w-0 truncate text-sm text-white">{pc.name}</span>
            {connecting === pc.id && <Loader2 className="w-4 h-4 animate-spin text-gray-400" />}
          </button>
        ))}
      </div>
      <p className="mt-3 flex items-center gap-2 text-xs text-gray-500">
        <Loader2 className="w-3.5 h-3.5 animate-spin" /> Looking for PCs on your network
      </p>
      {problem && <p className="mt-3 text-sm text-red-400" role="alert">{problem}</p>}
    </Dialog>
  );
}

/** Settings > Devices. Changes here apply straight away. */
export function DevicesSettings({ onSyncNow }: { onSyncNow?: (peerId: string) => Promise<void> }) {
  const status = useNetworkStatus();
  const [error, setError] = useState<string | null>(null);
  const [dialog, setDialog] = useState<'phone' | 'pc' | null>(null);
  const [removing, setRemoving] = useState<{ kind: 'phone' | 'pc'; id: string; name: string } | null>(null);
  const [syncing, setSyncing] = useState<string | null>(null);
  const [name, setName] = useState<string | null>(null);
  if (!status) return null;

  const run = (method: string, ...args: unknown[]) => {
    setError(null);
    networkCall(method, ...args).catch((err) => setError(messageOf(err)));
  };
  const peerState = (p: NetworkPeer) => {
    if (p.unpaired) return 'This PC was removed there. Remove it here and pair again.';
    if (p.syncError && p.sync) return `Last sync failed: ${p.syncError}`;
    if (!p.sync) return p.online ? 'Sync is off' : 'Open Kudflix there, on the same network.';
    return p.synced ? `Synced ${ago(p.synced)}` : 'Not synced yet';
  };

  return (
    <>
      <Group title="Local network">
        <Row title="Connect to devices on your network" description="For phones and PCs you pair, on your own network only. Windows may ask to allow Kudflix through the firewall.">
          <Toggle checked={status.enabled} onChange={(v) => run('setEnabled', v)} />
        </Row>
        <Row title="This PC's name" description="What your other devices see." disabled={!status.enabled}>
          <input
            type="text"
            value={name ?? status.name}
            maxLength={40}
            aria-label="This PC's name"
            onChange={(e) => setName(e.target.value)}
            onBlur={() => { if (name?.trim()) run('setName', name); setName(null); }}
            className="w-48 bg-white/[0.06] border border-white/10 rounded px-3 py-1.5 text-sm text-white outline-none focus:border-white/50 transition"
          />
        </Row>
      </Group>
      {(error || status.error) && <p className="text-sm text-red-400" role="alert">{error ?? status.error}</p>}

      <Group title="Phone remote">
        <Row title="Connect a phone" description="Control playback and browse your library from your phone's browser." disabled={!status.running}>
          <button type="button" className={BTN} onClick={() => setDialog('phone')}><Smartphone className="w-4 h-4" /> Connect</button>
        </Row>
        {status.phones.map((p) => (
          <Row key={p.id} title={p.name} description={p.connected ? 'Connected' : `Last used ${ago(p.seen)}`}>
            <button type="button" className={BTN_GHOST} onClick={() => setRemoving({ kind: 'phone', id: p.id, name: p.name })}>Remove</button>
          </Row>
        ))}
      </Group>

      <Group title="Other PCs">
        <Row title="Pair a PC" description="Sync profiles between PCs, and watch what's on one from the other." disabled={!status.running}>
          <button type="button" className={BTN} onClick={() => setDialog('pc')}><Monitor className="w-4 h-4" /> Pair</button>
        </Row>
      </Group>
      {status.peers.map((p) => (
        <Group key={p.id} title={p.name}>
          <Row title={p.online ? 'Connected' : 'Not connected'} description={peerState(p)}>
            <div className="flex gap-1">
              {p.sync && onSyncNow && (
                <button
                  type="button"
                  className={BTN}
                  disabled={!p.online || syncing !== null}
                  onClick={() => { setSyncing(p.id); void onSyncNow(p.id).finally(() => setSyncing(null)); }}
                >
                  {syncing === p.id && <Loader2 className="w-4 h-4 animate-spin" />} Sync now
                </button>
              )}
              <button type="button" className={BTN_GHOST} onClick={() => setRemoving({ kind: 'pc', id: p.id, name: p.name })}>Remove</button>
            </div>
          </Row>
          <Row title="Sync profiles" description="Profile pictures, resume points, watched marks, history, lists and Letterboxd data. Never settings or passwords.">
            <Toggle checked={p.sync} onChange={(v) => run('setPeer', p.id, { sync: v })} />
          </Row>
          <Row title="Show its titles here" description="Titles you already have on this PC aren't repeated.">
            <Toggle checked={p.show} onChange={(v) => run('setPeer', p.id, { show: v })} />
          </Row>
          <Row title="Let it play titles from this PC" description="Kudflix has to be open here.">
            <Toggle checked={p.share} onChange={(v) => run('setPeer', p.id, { share: v })} />
          </Row>
        </Group>
      ))}

      {dialog === 'phone' && <PhoneDialog phoneCount={status.phones.length} onClose={() => setDialog(null)} />}
      {dialog === 'pc' && <PairDialog status={status} onClose={() => setDialog(null)} />}
      <ConfirmDialog
        open={removing !== null}
        title={`Remove ${removing?.name ?? ''}?`}
        confirmLabel="Remove"
        danger
        onClose={() => setRemoving(null)}
        onConfirm={() => {
          if (removing) run(removing.kind === 'phone' ? 'removePhone' : 'removePeer', removing.id);
          setRemoving(null);
        }}
      >
        {removing?.kind === 'phone'
          ? "It won't be able to control Kudflix until you connect it again."
          : 'The two PCs stop syncing and sharing. What has already synced stays on both.'}
      </ConfirmDialog>
    </>
  );
}
