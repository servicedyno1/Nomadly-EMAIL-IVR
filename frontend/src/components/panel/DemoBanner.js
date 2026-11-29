import React from 'react';
import { useTranslation } from 'react-i18next';
import { useBrand } from '../../hooks/useBrand';

// Shown across the demo dashboard: sample data only, with the way to get the real thing.
export default function DemoBanner({ onExit }) {
  const { t } = useTranslation();
  const bot = (useBrand().botUsername || '').replace(/^@/, '');
  return (
    <div role="status" data-testid="panel-demo-banner" style={{ display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'center', justifyContent: 'space-between', padding: '12px 16px', marginBottom: 16, borderRadius: 12, background: 'rgba(167,139,250,.12)', border: '1px solid rgba(167,139,250,.35)' }}>
      <span style={{ fontSize: 14 }}><b>{t('demo.bannerTitle', 'Demo dashboard')}</b> — {t('demo.bannerText', 'sample site and numbers. Look around every tab; nothing can be changed here.')}</span>
      <span style={{ display: 'flex', gap: 8 }}>
        {bot && <a className="panel-btn panel-btn-primary" href={`https://t.me/${bot}?start=hosting`} target="_blank" rel="noopener noreferrer" data-testid="panel-demo-get-hosting">{t('demo.getHosting', 'Get your own hosting')}</a>}
        <button type="button" className="panel-btn panel-btn-secondary" onClick={() => { window.history.replaceState(null, '', window.location.pathname); onExit(); }} data-testid="panel-demo-exit">{t('demo.exit', 'Exit demo')}</button>
      </span>
    </div>
  );
}
