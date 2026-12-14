import {useT} from '../i18n';

/** The payment being confirmed: the amount large and the whole address, never cut short. */
export function PaymentHighlight({amount, to, color}: {amount: string; to: string; color: string}) {
  const t = useT();
  const label = {fontSize: 'var(--font-sm)', color: 'var(--color-text-secondary)'};
  return (
    <div
      style={{
        border: `2px solid ${color}`,
        background: color + '12',
        borderRadius: 10,
        padding: 'var(--space-md)',
        margin: 'var(--space-sm) 0 var(--space-md)',
        textAlign: 'left',
      }}>
      <div style={label}>{t('send.payAmount')}</div>
      <div style={{fontSize: 'var(--font-xxl)', fontWeight: 700, margin: '2px 0 var(--space-sm)'}}>{amount}</div>
      <div style={label}>{t('send.payTo')}</div>
      <div
        className="mono"
        style={{fontSize: 'var(--font-lg)', fontWeight: 600, wordBreak: 'break-all', userSelect: 'text'}}>
        {to}
      </div>
    </div>
  );
}
