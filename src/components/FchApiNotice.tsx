import {useAccountStore} from '../store/account-store';
import {useT} from '../i18n';

const shortId = (id: string) => (id.length > 14 ? `${id.slice(0, 6)}…${id.slice(-6)}` : id);

/**
 * For a watch-only key: the FCH API needs a private key to sign requests and decrypt
 * replies, so says whose key it borrows, or that there is none and why FCH data is missing.
 */
export function FchApiNotice() {
  const t = useT();
  const keys = useAccountStore(s => s.keys);
  const activeKeyId = useAccountStore(s => s.activeKeyId);
  const fchApiKeyId = useAccountStore(s => s.fchApiKeyId);
  const active = keys.find(k => k.id === activeKeyId);
  if (!active || active.privateKey) return null;
  const borrowed = fchApiKeyId ? keys.find(k => k.id === fchApiKeyId && k.privateKey) : undefined;
  return (
    <div
      style={{
        borderRadius: 10,
        padding: 'var(--space-md)',
        marginBottom: 'var(--space-md)',
        border: `1px solid ${borrowed ? '#b9d4fb' : '#f5c27a'}`,
        background: borrowed ? '#eef5ff' : '#fff4e5',
        fontSize: 'var(--font-sm)',
        lineHeight: 1.6,
      }}>
      {borrowed ? t('components.fchApiBorrowed', {fid: shortId(borrowed.id)}) : t('components.fchApiNone')}
    </div>
  );
}
