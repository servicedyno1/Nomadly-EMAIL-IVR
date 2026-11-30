import React from 'react';
import { useTranslation } from 'react-i18next';
import { flagOf, countryName } from './countryInfo';
import LastVisitors from './LastVisitors';

const fmt = (n) => Number(n || 0).toLocaleString();

// The simple view hosting customers asked for: real visitors only, top countries with share bars, last visitors.
export default function SimpleVisitors({ totals, byCountry, domain, days }) {
  const { t, i18n } = useTranslation();
  const rows = byCountry.filter(c => (c.visitors ?? 0) > 0);
  const sum = rows.reduce((s, c) => s + c.visitors, 0) || 1;
  const top = rows.slice(0, 6);
  const other = rows.slice(6).reduce((s, c) => s + c.visitors, 0);
  const list = other > 0 ? [...top, { country: 'OTHER', visitors: other }] : top;
  return (
    <div className="sv" data-testid="an-simple">
      <div className="sv-card sv-hero" data-testid="an-simple-visitors">
        <span className="sv-label">{t('an.uniqueVisitors')}</span>
        <div className="sv-hero-row">
          <span className="sv-hero-icon" aria-hidden="true"><svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M17 21v-2a4 4 0 00-4-4H5a4 4 0 00-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 00-3-3.87"/><path d="M16 3.13a4 4 0 010 7.75"/></svg></span>
          <span className="sv-hero-value" data-testid="an-simple-visitors-value">{fmt(totals?.realVisitors ?? totals?.uniqueVisitors)}</span>
        </div>
        <span className="sv-sub">{t('an.simplePeriod', { count: days, defaultValue: 'Real people only · last {{count}} days' })}</span>
      </div>
      {list.length > 0 && (
        <div className="sv-card" data-testid="an-simple-countries">
          <span className="sv-label">{t('an.topCountries', 'Top countries')}</span>
          {list.map((c, i) => {
            const pct = Math.round((c.visitors / sum) * 1000) / 10;
            return (
              <div key={c.country} className="sv-row" data-testid={`an-simple-country-${i}`}>
                <div className="sv-row-top">
                  <span className="sv-flag" aria-hidden="true">{c.country === 'OTHER' ? '🌐' : flagOf(c.country)}</span>
                  <span className="sv-name">{c.country === 'OTHER' ? t('an.otherCountries', 'Other countries') : countryName(c.country, i18n.language, t)}</span>
                  <span className="sv-pct">{pct}%</span>
                </div>
                <div className="sv-bar"><div className="sv-bar-fill" style={{ width: `${Math.max(pct, 1.5)}%` }} /></div>
              </div>
            );
          })}
        </div>
      )}
      <LastVisitors domain={domain} />
    </div>
  );
}
