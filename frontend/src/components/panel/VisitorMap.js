import React, { useEffect, useMemo, useState } from 'react';
import { geoNaturalEarth1, geoPath } from 'd3-geo';
import { feature } from 'topojson-client';
import { useTranslation } from 'react-i18next';
import { ISO_NUM } from './isoNumeric';
import { countryName } from './countryInfo';

const NUM_ISO = Object.fromEntries(Object.entries(ISO_NUM).map(([a, n]) => [n, a]));

let world = null;
const W = 960, H = 470;
const SHADES = ['#c7e9d6', '#8fd3ad', '#52b788', '#2d8a5f', '#1b5e40'];

function useWorld() {
  const [w, setW] = useState(world);
  useEffect(() => {
    if (world) return undefined;
    let on = true;
    import('world-atlas/countries-110m.json').then((m) => {
      const t = m.default || m;
      const all = feature(t, t.objects.countries);
      const fc = { ...all, features: all.features.filter(f => f.properties.name !== 'Antarctica') };
      const path = geoPath(geoNaturalEarth1().fitSize([W, H], fc));
      world = fc.features.map(f => ({ id: String(f.id), name: f.properties.name, d: path(f) }));
      if (on) setW(world);
    }).catch(() => {});
    return () => { on = false; };
  }, []);
  return w;
}

// createElement for mapped SVG nodes (the dev visual-edits plugin wraps mapped JSX in <span>s, which break SVG).
const h = React.createElement;

// World map shaded by visitors per country (darker = more visitors), with a hover readout.
export default function VisitorMap({ countries }) {
  const { t, i18n } = useTranslation();
  const shapes = useWorld();
  const [hover, setHover] = useState(null);
  const { by, max } = useMemo(() => {
    const m = {};
    (countries || []).forEach(c => { const id = ISO_NUM[c.country]; if (id) m[id] = { cc: c.country, v: c.visitors ?? c.requests ?? 0 }; });
    return { by: m, max: Math.max(1, ...Object.values(m).map(x => x.v)) };
  }, [countries]);
  if (!shapes) return <div className="an-section" data-testid="an-visitor-map-loading" style={{ gridColumn: '1 / -1', minHeight: 200 }}><h3>{t('an.visitorMap', 'Visitor map')}</h3></div>;
  const shade = v => (v > 0 ? SHADES[Math.min(SHADES.length - 1, Math.floor((Math.log(v + 1) / Math.log(max + 1)) * SHADES.length))] : '#e5e7eb');
  const paths = shapes.map(s => {
    const a = by[s.id];
    return h('path', { key: s.id + s.name, d: s.d, fill: shade(a?.v || 0), stroke: '#ffffff', strokeWidth: 0.5, style: { cursor: a ? 'pointer' : 'default', transition: 'opacity .15s' }, opacity: 1, onMouseEnter: () => setHover({ name: NUM_ISO[s.id] ? countryName(NUM_ISO[s.id], i18n.language, t) : s.name, v: a?.v || 0 }), onMouseLeave: () => setHover(null), 'data-testid': a ? `an-map-country-${a.cc}` : undefined });
  });
  return (
    <div className="an-section" data-testid="an-visitor-map" style={{ gridColumn: '1 / -1' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 12 }}>
        <h3 style={{ margin: 0 }}>{t('an.visitorMap', 'Visitor map')}</h3>
        <span style={{ fontSize: 13, opacity: 0.75 }} data-testid="an-visitor-map-readout">{hover ? `${hover.name}: ${hover.v.toLocaleString(i18n.language)} ${t('an.visitorsShort', 'visitors')}` : t('an.mapHint', 'Hover a country to see its visitors')}</span>
      </div>
      {h('svg', { viewBox: `0 0 ${W} ${H}`, style: { width: '100%', height: 'auto', marginTop: 12 }, role: 'img', 'aria-label': 'World map of visitors by country' }, ...paths)}
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, opacity: 0.7, marginTop: 6 }}>
        <span>{t('an.fewer', 'Fewer')}</span>{SHADES.map(c => <span key={c} style={{ width: 22, height: 8, background: c, borderRadius: 2 }} />)}<span>{t('an.more', 'More')}</span>
      </div>
    </div>
  );
}
