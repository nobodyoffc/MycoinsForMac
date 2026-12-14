import {useEffect, useState} from 'react';
import {QRCodeSVG} from 'qrcode.react';
import {useT} from '../i18n';

interface SafeSignModalProps {
  /** The unsigned request, as one or more QR texts Safe joins in order. */
  chunks: string[];
  /** The whole unsigned request, for copying as text. */
  text: string;
  /** Signed parts scanned so far. */
  scannedParts: number;
  /** The last problem with what was scanned or pasted, or with the broadcast. */
  error?: string | null;
  color: string;
  onScanSigned: () => void;
  onPasteSigned: () => void;
  onClose: () => void;
}

/**
 * Shows a watch-only send as QR for Safe to sign offline (Safe on a phone scans the
 * screen; Safe on this Mac takes the copied text), then takes Safe's signed TX back.
 */
export function SafeSignModal({chunks, text, scannedParts, error, color, onScanSigned, onPasteSigned, onClose}: SafeSignModalProps) {
  const t = useT();
  const [page, setPage] = useState(0);
  const [copied, setCopied] = useState<'ok' | 'failed' | null>(null);

  useEffect(() => setPage(0), [chunks]);

  const total = chunks.length;
  const current = chunks[Math.min(page, total - 1)] ?? '';

  const copyRequest = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied('ok');
    } catch {
      setCopied('failed');
    }
  };

  const step = {color: 'var(--color-text-secondary)', margin: '0 0 var(--space-md)'};
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-panel"
        style={{textAlign: 'center', maxHeight: '90vh', overflowY: 'auto'}}
        onClick={e => e.stopPropagation()}>
        <h2>{t('send.safeSign')}</h2>
        <p style={step}>{total > 1 ? t('send.safeStep1Many') : t('send.safeStep1')}</p>
        <div style={{background: 'white', padding: 'var(--space-md)', display: 'inline-block', borderRadius: 12}}>
          {current && <QRCodeSVG value={current} size={300} level="L" />}
        </div>
        {total > 1 && (
          <div style={{display: 'flex', justifyContent: 'space-between', alignItems: 'center', margin: 'var(--space-sm) 0'}}>
            <button className="btn-ghost" style={{color}} disabled={page === 0} onClick={() => setPage(p => p - 1)}>
              {t('send.safePrev')}
            </button>
            <span>{t('send.safeCode', {n: page + 1, total})}</span>
            <button className="btn-ghost" style={{color}} disabled={page >= total - 1} onClick={() => setPage(p => p + 1)}>
              {t('send.safeNext')}
            </button>
          </div>
        )}
        <div style={{margin: 'var(--space-sm) 0 var(--space-md)'}}>
          <button className="btn-secondary" style={{color, borderColor: color}} onClick={copyRequest}>
            {t('send.safeCopy')}
          </button>
          {copied && (
            <div style={{fontSize: 'var(--font-sm)', marginTop: 'var(--space-xs)', color: copied === 'ok' ? 'var(--color-success)' : 'var(--color-error)'}}>
              {copied === 'ok' ? t('send.safeCopied') : t('send.safeCopyFailed')}
            </div>
          )}
        </div>
        <p style={step}>{t('send.safeStep2')}</p>
        {error && <div style={{color: 'var(--color-error)', marginBottom: 'var(--space-md)', whiteSpace: 'pre-wrap'}}>{error}</div>}
        {scannedParts > 0 && !error && (
          <div style={{color, fontWeight: 600, marginBottom: 'var(--space-md)'}}>{t('send.safeScannedParts', {n: scannedParts})}</div>
        )}
        <button className="btn" style={{background: color, width: '100%', marginBottom: 'var(--space-sm)'}} onClick={onScanSigned}>
          {t('send.safeScanSigned')}
        </button>
        <button className="btn-secondary" style={{width: '100%', color, borderColor: color, marginBottom: 'var(--space-sm)'}} onClick={onPasteSigned}>
          {t('send.safePasteSigned')}
        </button>
        <button className="btn-ghost" style={{width: '100%'}} onClick={onClose}>
          {t('common.cancel')}
        </button>
      </div>
    </div>
  );
}
