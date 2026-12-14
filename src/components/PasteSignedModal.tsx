import {useEffect, useState} from 'react';
import {useT} from '../i18n';
import {readClipboardText} from '../utils/clipboard-read';

interface PasteSignedModalProps {
  color: string;
  /** Called with hex text (whitespace removed); the caller checks it against the request. */
  onSubmit: (hex: string) => void;
  onClose: () => void;
}

const clean = (s: string) => s.replace(/\s+/g, '');
const isHex = (s: string) => s.length > 0 && /^[0-9a-fA-F]+$/.test(s);

/**
 * A box for Safe's signed TX as text: filled from the clipboard when it holds hex
 * (Safe for Mac's Copy), editable, and checked only when the user clicks Check.
 */
export function PasteSignedModal({color, onSubmit, onClose}: PasteSignedModalProps) {
  const t = useT();
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);

  const fromClipboard = async (explicit: boolean) => {
    const clip = await readClipboardText();
    if (isHex(clean(clip))) {
      setText(clip.trim());
      setError(null);
    } else if (explicit) {
      setError(clip.trim() ? t('send.safeClipboardNotTx') : t('send.safeClipboardEmpty'));
    }
  };

  useEffect(() => {
    fromClipboard(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const submit = () => {
    const hex = clean(text);
    if (!isHex(hex)) {
      setError(hex ? t('send.safeNotHex') : t('send.safePasteEmpty'));
      return;
    }
    onSubmit(hex);
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-panel" onClick={e => e.stopPropagation()}>
        <h2>{t('send.safePasteSigned')}</h2>
        <div className="desc">{t('send.safePasteHint')}</div>
        <textarea
          className="mono"
          autoFocus
          rows={6}
          value={text}
          onChange={e => {
            setText(e.target.value);
            setError(null);
          }}
          placeholder="0200000001…"
          spellCheck={false}
          style={{width: '100%', margin: 'var(--space-sm) 0', wordBreak: 'break-all'}}
        />
        {error && <div style={{color: 'var(--color-error)', marginBottom: 'var(--space-sm)'}}>{error}</div>}
        <button
          className="btn-secondary"
          style={{width: '100%', color, borderColor: color, marginBottom: 'var(--space-sm)'}}
          onClick={() => fromClipboard(true)}>
          {t('send.safeFromClipboard')}
        </button>
        <button className="btn" style={{background: color, width: '100%', marginBottom: 'var(--space-sm)'}} onClick={submit}>
          {t('send.safeCheckSigned')}
        </button>
        <button className="btn-ghost" style={{width: '100%'}} onClick={onClose}>
          {t('common.cancel')}
        </button>
      </div>
    </div>
  );
}
