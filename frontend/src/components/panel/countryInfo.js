// One source for country flags and names (in the panel language) across the table, map and last visitors.
export const flagOf = (cc) => (/^[A-Z]{2}$/.test(cc || '') && !['XX', 'T1'].includes(cc) ? String.fromCodePoint(...[...cc].map(ch => 127397 + ch.charCodeAt(0))) : '🌐');
export const countryName = (cc, lang, t) => {
  if (cc === 'T1') return t ? t('an.torNetwork', 'Tor network') : 'Tor network';
  if (!cc || cc === 'XX') return t ? t('an.unknownCountry', 'Unknown') : 'Unknown';
  try { return new Intl.DisplayNames([lang || 'en', 'en'], { type: 'region' }).of(cc) || cc; } catch (_) { return cc; }
};
