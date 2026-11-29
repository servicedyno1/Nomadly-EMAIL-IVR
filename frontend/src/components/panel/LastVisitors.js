import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuth } from './AuthContext';

const flag = (cc) => (/^[A-Z]{2}$/.test(cc || '') && !['XX', 'T1'].includes(cc) ? String.fromCodePoint(...[...cc].map(ch => 127397 + ch.charCodeAt(0))) : '🌐');
const name = (cc, lang) => { if (!cc || cc === 'XX') return 'Unknown'; if (cc === 'T1') return 'Tor'; try { return new Intl.DisplayNames([lang || 'en', 'en'], { type: 'region' }).of(cc); } catch (_) { return cc; } };

// "View last visitors": the latest human page views (24 h) for the selected domain — flag, country, IP, device, page, time.
export default function LastVisitors({ domain }) {
  const { t, i18n } = useTranslation();
  const { api } = useAuth();
  const [rows, setRows] = useState(null);
  const [src, setSrc] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const load = async () => {
    setBusy(true); setErr('');
    try { const r = await api(`/visitors/recent${domain ? `?domain=${encodeURIComponent(domain)}` : ''}`); if (r.success) { setRows(r.visitors || []); setSrc(r.source || ''); } else setErr(r.error || 'Failed'); } catch (e) { setErr(e.message); } finally { setBusy(false); }
  };
  return (
    <div className="an-section" data-testid="an-last-visitors" style={{ gridColumn: "1 / -1" }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
        <h3 style={{ margin: 0 }}>{t('an.lastVisitors', 'Last visitors')}</h3>
        <button type="button" className="panel-btn panel-btn-secondary" onClick={load} disabled={busy} data-testid="an-last-visitors-button">{busy ? '…' : rows ? t('an.refresh', 'Refresh') : t('an.viewLastVisitors', 'View last visitors')}</button>
      </div>
      {err && <p className="an-error" data-testid="an-last-visitors-error">{err}</p>}
      {rows && !rows.length && <p style={{ opacity: 0.7 }} data-testid="an-last-visitors-empty">{t('an.noRecentVisitors', 'No visitors in the last 24 hours.')}</p>}
      {rows && rows.length > 0 && (
        <div className="an-table" style={{ marginTop: 12 }}>
          {rows.map((v, i) => (
            <div key={i} className="an-table-row" data-testid={`an-last-visitor-${i}`} style={{ gap: 12 }}>
              <span className="an-table-name" style={{ minWidth: 170 }}><span aria-hidden="true" style={{ marginRight: 8 }}>{flag(v.country)}</span>{name(v.country, i18n.language)}</span>
              <code style={{ minWidth: 130 }}>{v.ip}</code>
              <span style={{ flex: 1, opacity: 0.8, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={v.path}>{v.path}</span>
              <span style={{ textTransform: 'capitalize', opacity: 0.7 }}>{v.device}{v.browser ? ` · ${v.browser}` : ''}</span>
              <span className="an-table-val">{new Date(v.at).toLocaleTimeString(i18n.language, { hour: '2-digit', minute: '2-digit' })}</span>
            </div>
          ))}
        </div>
      )}
      <p style={{ fontSize: 12, opacity: 0.6, marginTop: 10 }}>{src === 'server_logs' ? t('an.lastVisitorsLogsNote', 'Real people only (bots filtered out), from the latest 24 hours of server logs. Logs update about once a day.') : t('an.lastVisitorsNote', 'Real people only (bots filtered out), last 24 hours. Visitor totals refresh daily.')}</p>
    </div>
  );
}
