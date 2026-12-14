import {useT} from '../i18n';

export type BtcAddressKind = 'segwit' | 'legacy';

/** Chooses between the key's native SegWit (bc1q…) and classic (1…) BTC address. */
export function BtcAddressSwitch({
  value,
  onChange,
}: {
  value: BtcAddressKind;
  onChange: (k: BtcAddressKind) => void;
}) {
  const t = useT();
  const option = (k: BtcAddressKind, label: string) => (
    <button
      key={k}
      type="button"
      className={`pill${value === k ? ' active' : ''}`}
      onClick={() => onChange(k)}>
      {label}
    </button>
  );
  return (
    <div className="pill-row" style={{justifyContent: 'center', marginBottom: 'var(--space-md)'}}>
      {option('segwit', t('components.btcSegwit'))}
      {option('legacy', t('components.btcLegacy'))}
    </div>
  );
}
