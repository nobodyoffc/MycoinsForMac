import {useEffect} from 'react';
import {create} from 'zustand';
import {useT} from '../i18n';

/**
 * The app's alert and confirm. The Tauri webview has no `window.alert` or
 * `window.confirm`: they return at once and show nothing (confirm answers
 * false), so a message vanished and a confirmed action never ran. A message
 * written "Title\n\nBody" shows the first part as the title.
 */
interface Pending {
  message: string;
  confirm: boolean;
  resolve: (ok: boolean) => void;
}

const useDialogStore = create<{queue: Pending[]}>(() => ({queue: []}));

function show(message: string, confirm: boolean): Promise<boolean> {
  return new Promise(resolve => {
    useDialogStore.setState(s => ({queue: [...s.queue, {message, confirm, resolve}]}));
  });
}

/** Shows a message with OK; resolves when it is closed. */
export function appAlert(message: string): Promise<void> {
  return show(message, false).then(() => undefined);
}

/** Asks with Cancel and Confirm; resolves true for Confirm. */
export function appConfirm(message: string): Promise<boolean> {
  return show(message, true);
}

/** Renders the dialogs, one at a time; mount once at the app root. */
export function AppDialogHost() {
  const t = useT();
  const current = useDialogStore(s => s.queue[0]);

  const close = (ok: boolean) => {
    if (!current) return;
    useDialogStore.setState(s => ({queue: s.queue.slice(1)}));
    current.resolve(ok);
  };

  useEffect(() => {
    if (!current) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); close(false); }
      if (e.key === 'Enter') { e.preventDefault(); close(true); }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  });

  if (!current) return null;
  const split = current.message.indexOf('\n\n');
  const title = split > 0 ? current.message.slice(0, split) : null;
  const body = split > 0 ? current.message.slice(split + 2) : current.message;

  return (
    <div className="modal-backdrop" style={{zIndex: 1000}} onClick={() => close(false)}>
      <div className="modal-panel" role="alertdialog" onClick={e => e.stopPropagation()}>
        {title && <h2>{title}</h2>}
        <div style={{whiteSpace: 'pre-wrap', wordBreak: 'break-word', marginBottom: 'var(--space-lg)'}}>
          {body}
        </div>
        <div style={{display: 'flex', gap: 'var(--space-sm)', justifyContent: 'flex-end'}}>
          {current.confirm && (
            <button className="btn-secondary btn" onClick={() => close(false)}>
              {t('common.cancel')}
            </button>
          )}
          <button className="btn" autoFocus onClick={() => close(true)}>
            {current.confirm ? t('common.confirm') : t('common.ok')}
          </button>
        </div>
      </div>
    </div>
  );
}
