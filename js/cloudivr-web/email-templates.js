'use strict'
// Builds each CloudIVR email (subject + HTML) from its data, in the account's language. See email-copy.js for the words.
const COPY = require('./email-copy')
const L = require('./email-layout')

const PLAN_NAMES = { starter: 'Basic', standard: 'Plus', pro: 'Pro', business: 'Business' }
const NEXT = { starter: 'standard', standard: 'pro', pro: 'business' }
const LOCALE = { en: 'en-US', fr: 'fr-FR', es: 'es-ES' }
const RATE = { us: 0.15, intl: 0.5 }
const enc = encodeURIComponent
const planName = (k) => PLAN_NAMES[k] || String(k || '')
const P = (text) => L.p(L.esc(text))

function fmt(lang) {
  const loc = LOCALE[lang] || LOCALE.en
  return {
    lang,
    usd: (n) => new Intl.NumberFormat(loc, { style: 'currency', currency: 'USD', currencyDisplay: 'narrowSymbol' }).format(Math.round(Number(n || 0) * 100) / 100),
    date: (x) => new Date(x).toLocaleDateString(loc, { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }),
    short: (x) => new Date(x).toLocaleDateString(loc, { day: 'numeric', month: 'short', timeZone: 'UTC' }),
    dt: (x) => `${new Date(x).toLocaleString(loc, { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' })} UTC`,
    dur: (s) => {
      const n = Math.max(0, Math.round(Number(s) || 0)), m = Math.floor(n / 60), r = n % 60
      return lang === 'en' ? (m ? `${m}m ${r}s` : `${r}s`) : (m ? `${m} min ${r} s` : `${r} s`)
    },
  }
}

const call = (v, ...a) => (typeof v === 'function' ? v(...a) : v)
const head = (k, d, f) => ({ subject: call(k.subject, d, f), preheader: call(k.preheader, d, f), eyebrow: call(k.eyebrow, d, f), title: call(k.title, d, f) })

function upsell(c, plan, x) {
  const next = NEXT[plan]
  if (!next) return ''
  return L.h2(c.upsell.title(planName(next))) + L.bullets(c.adds[next]) + L.p(L.link(c.upsell.cta(planName(next)), x.app(`/app/buy?plan=${next}`)), 'margin-top:8px')
}

const B = {
  welcome: (d, c, f, x) => ({ ...head(c.welcome, d, f), t: 'brand',
    body: P(c.welcome.intro(d, f)) + L.steps(c.welcome.steps) + L.button(c.welcome.cta(d), x.app('/app/buy')) + L.small(c.welcome.ps) }),

  welcomeBack: (d, c, f, x) => ({ ...head(c.welcomeBack, d, f), t: 'brand',
    body: P(c.welcomeBack.intro(d, f)) + L.button(c.welcomeBack.cta(d), x.app(d.tried ? '/app/buy' : '/app/quick-call')) + L.small(c.welcomeBack.ps) }),
  tryNudge: (d, c, f, x) => ({ ...head(c.tryNudge, d, f), t: 'brand',
    body: P(c.tryNudge.intro(d, f)) + L.steps(c.tryNudge.steps) + L.button(c.tryNudge.cta(d), x.app('/app/quick-call')) + L.small(c.tryNudge.ps) }),
  depositNudge: (d, c, f, x) => ({ ...head(c.depositNudge, d, f), t: 'brand',
    body: P(c.depositNudge.intro(d, f)) + L.button(c.depositNudge.cta(d), x.app(d.link)) + L.small(c.depositNudge.ps) }),

  tryFollowup: (d, c, f, x) => ({ ...head(c.tryFollowup, d, f), t: 'brand',
    body: P(d.noAnswer ? c.tryFollowup.missed : c.tryFollowup.intro(d, f)) + L.h2(c.tryFollowup.nextTitle) + L.bullets(c.tryFollowup.next, 'ok')
      + L.button(c.tryFollowup.cta(d), x.app('/app/buy')) + L.small(c.tryFollowup.ps) }),

  numberLive: (d, c, f, x) => ({ ...head(c.numberLive, d, f), t: 'ok',
    body: P(c.numberLive.intro(d, f))
      + L.rows([{ k: c.labels.number, v: L.mono(d.phone), html: true }, { k: c.labels.plan, v: d.planName }, d.country && { k: c.labels.country, v: d.country }, d.expiresAt && { k: c.labels.renews, v: f.date(d.expiresAt) }, d.price != null && { k: c.labels.monthly, v: f.usd(d.price) }])
      + L.h2(c.numberLive.nextTitle) + L.bullets(c.numberLive.next[d.plan] || c.numberLive.next.starter, 'ok')
      + L.button(c.numberLive.cta(d), x.app(`/app/numbers/${enc(d.phone)}`)) + upsell(c, d.plan, x) }),

  renewed: (d, c, f, x) => ({ ...head(c.renewed, d, f), t: 'ok',
    body: P(c.renewed.intro(d, f))
      + L.rows([{ k: c.labels.number, v: L.mono(d.phone), html: true }, { k: c.labels.plan, v: d.planName }, { k: c.labels.paid, v: f.usd(d.amount) }, d.expiresAt && { k: c.labels.next, v: f.date(d.expiresAt) }, { k: c.labels.balance, v: f.usd(d.balance) }])
      + L.button(c.renewed.cta(d), x.app(`/app/numbers/${enc(d.phone)}?tab=billing`)) + upsell(c, d.plan, x) }),

  upgraded: (d, c, f, x) => ({ ...head(c.upgraded, d, f), t: 'brand',
    body: P(c.upgraded.intro(d, f))
      + L.bullets([...(d.from === 'starter' ? c.adds.standard : []), ...(['starter', 'standard'].includes(d.from) && d.to !== 'standard' ? c.adds.pro : []), ...(d.to === 'business' ? c.adds.business : [])], 'ok')
      + L.rows([{ k: c.labels.number, v: L.mono(d.phone), html: true }, { k: c.labels.plan, v: d.toName }, d.amount != null && { k: c.labels.paid, v: f.usd(d.amount) }])
      + L.button(c.upgraded.cta(d), x.app(`/app/numbers/${enc(d.phone)}`)) + upsell(c, d.to, x) }),

  renewSoon: (d, c, f, x) => {
    const v = !d.autoRenew ? 'manual' : d.shortfall > 0 ? 'short' : 'ok', k = c.renewSoon[v]
    const href = v === 'short' ? x.app(`/app/wallet?need=${Math.ceil(d.shortfall)}`) : x.app(`/app/numbers/${enc(d.phone)}?tab=billing`)
    return { subject: k.subject(d, f), preheader: c.renewSoon.preheader(d, f), eyebrow: c.renewSoon.eyebrow, title: k.title, t: v === 'ok' ? 'ok' : 'warn',
      body: P(k.intro(d, f))
        + L.rows([{ k: c.labels.number, v: L.mono(d.phone), html: true }, { k: c.labels.plan, v: d.planName }, { k: c.labels.renews, v: f.date(d.expiresAt) }, { k: c.labels.monthly, v: f.usd(d.price) }, { k: c.labels.balance, v: f.usd(d.balance) }])
        + L.button(k.cta, href, v === 'ok' ? 'brand' : 'warn') }
  },

  sipOldLogin: (d, c, f, x) => {
    const k = c.sipOldLogin
    return { ...head(k, d, f), t: 'warn',
      body: P(k.intro(d, f)) + L.rows([{ k: c.labels.number, v: L.mono(d.phone), html: true }, { k: k.oldLabel, v: L.mono(d.old), html: true }, { k: k.newLabel, v: L.mono(d.current), html: true }])
        + L.steps(k.steps.map(x => { const [title, ...rest] = x.split(' — '); return { title, text: rest.join(' — ') } })) + L.button(k.cta, x.app(`/app/numbers/${enc(d.phone)}?tab=sip&reset=1`), 'warn') + L.small(L.esc(k.ps)) }
  },

  renewFailed: (d, c, f, x) => ({ ...head(c.renewFailed, d, f), t: 'bad',
    body: P(c.renewFailed.intro(d, f)) + L.callout(L.esc(c.renewFailed.after), 'bad') + L.button(c.renewFailed.cta(d), x.app(`/app/wallet?need=${Math.ceil(d.shortfall)}`), 'bad') }),

  suspended: (d, c, f, x) => ({ ...head(c.suspended, d, f), t: 'bad',
    body: P(c.suspended.intro(d, f)) + L.button(c.suspended.cta(d), x.app(`/app/numbers/${enc(d.phone)}?tab=billing`), 'bad') }),

  topup: (d, c, f, x) => ({ ...head(c.topup, d, f), t: 'ok',
    body: P(c.topup.intro(d, f))
      + L.stats([{ label: c.labels.added, value: f.usd(d.amount) }, { label: c.labels.newBalance, value: f.usd(d.balance), t: 'ok' }], 2)
      + L.h2(c.topup.getsTitle(d, f)) + L.bullets(c.topup.gets(Math.floor(d.balance / RATE.us), Math.floor(d.balance / RATE.intl)), 'ok')
      + L.button(c.topup.cta(d), x.app('/app/campaigns')) + L.p(L.link(c.topup.wallet, x.app('/app/wallet'))) }),

  lowBalance: (d, c, f, x) => ({ ...head(c.lowBalance, d, f), t: 'warn',
    body: P(c.lowBalance.intro(d, f)) + L.stats([{ label: c.labels.balance, value: f.usd(d.balance), t: 'warn' }], 1)
      + (d.next ? L.callout(L.esc(c.lowBalance.next(d, f)), 'warn') : '')
      + L.button(c.lowBalance.cta(d), x.app('/app/wallet')) + L.small(L.esc(c.lowBalance.change)) }),

  walletEmpty: (d, c, f, x) => ({ ...head(c.walletEmpty, d, f), t: 'bad',
    body: P(c.walletEmpty.intro(d, f)) + L.bullets(c.walletEmpty.points) + L.button(c.walletEmpty.cta(d), x.app('/app/wallet'), 'bad') }),

  campaignDone: (d, c, f, x) => {
    const k = c.campaignDone, s = d.stats, low = d.rate < 30
    return { ...head(k, d, f), eyebrow: d.cancelled ? k.eyebrowCancelled : k.eyebrow, t: d.cancelled ? 'warn' : 'ok',
      body: P(k.intro(d, f))
        + L.stats([
          { label: c.labels.calls, value: s.total },
          { label: c.labels.answered, value: s.answered, sub: `${d.rate}%`, t: 'ok' },
          s.keyPressed ? { label: c.labels.pressed, value: s.keyPressed, t: 'brand' } : null,
          d.mode === 'transfer' && { label: c.labels.transferred, value: s.transferred || 0 },
          s.voicemail ? { label: c.labels.voicemail, value: s.voicemail } : null,
          s.voicemailLeft ? { label: c.labels.messagesLeft, value: s.voicemailLeft, t: 'ok' } : null,
          { label: c.labels.noAnswer, value: (s.noAnswer || 0) + (s.hungUp || 0) },
          { label: c.labels.failed, value: (s.failed || 0) + (s.busy || 0) },
        ], 3)
        + (d.notDialed ? L.p(L.esc(k.notDialed(d.notDialed))) : '')
        + reachRows(d.engagement, f)
        + L.callout(L.esc(low ? k.tipLow : k.tipHigh), low ? 'warn' : 'ok')
        + L.button(k.cta(d), x.app(`/app/campaigns/${enc(d.id)}`))
        + (d.engagement?.unanswered ? L.p(L.esc(REACH[f.lang || 'en']?.follow?.(d.engagement.unanswered) || REACH.en.follow(d.engagement.unanswered)), 'color:#64748b') : '') }
  },

  voicemail: (d, c, f, x) => ({ ...head(c.voicemail, d, f), t: 'brand',
    body: P(c.voicemail.intro(d, f)) + (d.transcript ? L.quote(d.transcript) : L.p(L.esc(c.voicemail.noText), 'color:#64748b'))
      + L.rows([{ k: c.labels.from, v: L.mono(d.from), html: true }, { k: c.labels.to, v: L.mono(d.to), html: true }, { k: c.labels.length, v: f.dur(d.duration) }])
      + L.button(c.voicemail.cta(d), x.app(`/app/numbers/${enc(d.to)}?tab=logs`)) }),

  aiMessage: (d, c, f, x) => ({ ...head(c.aiMessage, d, f), t: d.booking ? 'ok' : 'brand',
    body: P(c.aiMessage.intro(d, f)) + (d.message?.text ? L.quote(d.message.text) : d.summary ? L.p(L.esc(d.summary), 'color:#64748b') : '')
      + L.rows([d.message?.name && { k: c.aiMessage.name, v: d.message.name }, { k: c.aiMessage.callback, v: L.mono(d.message?.callback || d.from), html: true }, d.booking && { k: c.aiMessage.booked, v: `${d.booking.day} · ${d.booking.time}` }, { k: c.labels.to, v: L.mono(d.to), html: true }].filter(Boolean))
      + L.button(c.aiMessage.cta(d), x.app('/app/receptionist?tab=messages')) }),

  missed: (d, c, f, x) => ({ ...head(c.missed, d, f), t: 'warn',
    body: P(c.missed.intro(d, f)) + L.rows(d.calls.slice(0, 10).map(m => ({ k: f.dt(m.at), v: L.mono(m.from), html: true })))
      + L.callout(L.esc(c.missed.tip), 'brand') + L.button(c.missed.cta(d), x.app(`/app/numbers/${enc(d.to)}?tab=logs`)) }),

  weekly: (d0, c, f, x) => digest(c.weekly, d0, c, f, x),
  daily: (d0, c, f, x) => digest(c.daily || COPY.en.daily, d0, c, f, x),
  // Landline to Texting setup: one email per step forward (d.step = verify | loa | documents | admin_docs | review | active | failed).
  textingStep: (d, c, f, x) => {
    const k = c.textingStep, st = k.steps[d.step] || k.steps.review, t = d.step === 'active' ? 'ok' : d.step === 'failed' ? 'bad' : ['review', 'admin_docs'].includes(d.step) ? 'brand' : 'warn'
    return { subject: st.subject(d, f), preheader: st.title(d, f), eyebrow: st.eyebrow, title: st.title(d, f), t,
      body: P(st.intro(d, f)) + (d.note ? L.callout(L.esc(k.note(d.note)), 'warn') : '')
        + L.rows([{ k: c.labels.number, v: L.mono(d.phone), html: true }, { k: k.labels.status, v: st.status }, d.step === 'review' && d.expectedBy && { k: k.labels.expected, v: f.date(d.expectedBy) }, d.step === 'active' && d.nextBillAt && { k: k.labels.bill, v: `${f.usd(d.monthly)} · ${f.date(d.nextBillAt)}` }, d.step === 'failed' && d.refund && { k: k.labels.refund, v: f.usd(d.refund) }])
        + L.button(k.cta, x.app(`/app/texting?id=${enc(d.id)}`), t === 'bad' ? 'bad' : 'brand') }
  },
}

// Weekly and daily activity summaries share one layout; `k` is the copy for the period.
function digest(k, d0, c, f, x) {
  {
    const d = { ...d0, range: `${f.short(d0.start)} – ${f.short(d0.end)}` }
    return { ...head(k, d, f), t: 'brand',
      body: P(k.intro(d, f))
        + L.stats([
          { label: c.labels.callsIn, value: d.callsIn }, { label: c.labels.missed, value: d.missed, t: d.missed ? 'warn' : null }, { label: c.labels.voicemails, value: d.voicemails },
          { label: c.labels.texts, value: d.smsIn + d.smsOut }, { label: c.labels.outgoing, value: d.outgoing }, { label: c.labels.minutes, value: d.minutes },
        ], 3)
        + (d.campaigns ? L.callout(L.esc(k.campaigns(d, f)), 'brand') : '')
        + (d.busiest ? L.p(L.esc(k.busiest(d, f))) : '')
        + (d.renewals.length ? L.h2(k.renewalsTitle) + L.rows(d.renewals.map(r => ({ k: r.phone, v: `${f.short(r.expiresAt)} · ${f.usd(r.price)}` })))
          + L.callout(L.esc(d.shortfall > 0 ? k.short(d, f) : k.covered(d, f)), d.shortfall > 0 ? 'warn' : 'ok') : '')
        + L.button(k.cta(d), x.app(d.quiet ? '/app/quick-call' : '/app'))
        + (NEXT[d.plan] ? upsell(c, d.plan, x) : L.callout(`${L.esc(c.refer.text)}<br>${L.link(c.refer.cta, x.app('/app/settings'))}`, 'brand')) }
  }
}

const TYPES = Object.keys(B)

// ctx = { lang, name, email, base, app(path) → url, group, offUrl, supportUrl }
function render(type, d, ctx) {
  const lang = COPY[ctx.lang] ? ctx.lang : 'en'
  const c = COPY[lang], f = fmt(lang)
  const m = B[type](d, c, f, ctx)
  const body = L.p(L.esc(c.hi(ctx.name)), 'font-weight:600;color:#0f172a') + m.body
  const html = L.layout({
    lang, preheader: m.preheader, eyebrow: m.eyebrow, title: m.title, t: m.t, body, base: ctx.base,
    foot: { why: c.foot.why(ctx.email), settings: [c.foot.settings, ctx.app('/app/settings#emails')], off: ctx.group && ctx.offUrl ? [c.foot.off[ctx.group] || COPY.en.foot.off[ctx.group], ctx.offUrl] : null, support: ctx.supportUrl ? [c.foot.support, ctx.supportUrl] : null },
  })
  return { subject: m.subject, html }
}

// Page behind the "stop these emails" link: 'ask' (confirm button), 'done' or 'bad' (wrong / old link).
function offPage(lang, group, state, ctx) {
  const c = (COPY[lang] || COPY.en).off, what = c.what[group] || COPY.en.off.what[group]
  const form = `<form method="post" action="${L.esc(ctx.action)}" style="margin:28px 0 8px"><button type="submit" style="border:0;cursor:pointer;border-radius:999px;background:#4f46e5;padding:15px 30px;font:700 16px/1 'Helvetica Neue',Helvetica,Arial,sans-serif;color:#ffffff">${L.esc(c.ask.button)}</button></form>`
  const body = state === 'ask' ? P(c.ask.body(what)) + form + L.p(L.link(c.back, ctx.app('/app/settings#emails')))
    : (state === 'done' ? P(c.body(what)) : '') + L.button(c.back, ctx.app('/app/settings#emails'))
  return L.layout({ lang, title: state === 'ask' ? c.ask.title : state === 'done' ? c.title : c.bad, t: state === 'bad' ? 'bad' : 'brand', base: ctx.base, body, foot: { why: '' } })
}

// Who the message reached, what each result cost, best hour / area (campaign summary email).
const REACH = {
  en: { people: 'People reached', peopleV: (e) => `${e.people} (${e.reached} live · ${e.voicemails} voicemails left)`, listened: 'Listened 30s or more', hot: 'Hot leads', cost: 'Cost', costV: (e) => `$${e.spent.toFixed(2)} · $${e.perPerson.toFixed(2)} per person reached${e.perHot != null ? ` · $${e.perHot.toFixed(2)} per hot lead` : ''}`, hour: 'Best hour', area: 'Best area', follow: (n) => `Next step: ${n} numbers didn’t answer — re-call them in one tap from the campaign page.` },
  fr: { people: 'Personnes touchées', peopleV: (e) => `${e.people} (${e.reached} en direct · ${e.voicemails} messages laissés)`, listened: 'Écouté 30 s ou plus', hot: 'Prospects chauds', cost: 'Coût', costV: (e) => `$${e.spent.toFixed(2)} · $${e.perPerson.toFixed(2)} par personne touchée${e.perHot != null ? ` · $${e.perHot.toFixed(2)} par prospect chaud` : ''}`, hour: 'Meilleure heure', area: 'Meilleure zone', follow: (n) => `Étape suivante : ${n} numéros n’ont pas répondu — rappelez-les en un clic depuis la page de la campagne.` },
  es: { people: 'Personas alcanzadas', peopleV: (e) => `${e.people} (${e.reached} en vivo · ${e.voicemails} mensajes dejados)`, listened: 'Escucharon 30 s o más', hot: 'Clientes interesados', cost: 'Costo', costV: (e) => `$${e.spent.toFixed(2)} · $${e.perPerson.toFixed(2)} por persona alcanzada${e.perHot != null ? ` · $${e.perHot.toFixed(2)} por cliente interesado` : ''}`, hour: 'Mejor hora', area: 'Mejor zona', follow: (n) => `Siguiente paso: ${n} números no contestaron — vuelve a llamarlos con un toque desde la página de la campaña.` },
}
function reachRows(e, f) {
  if (!e || !e.called) return ''
  const R = REACH[f.lang] || REACH.en, h = (n) => new Date(2000, 0, 1, n).toLocaleTimeString('en-US', { hour: 'numeric' })
  return L.rows([
    { k: R.people, v: R.peopleV(e) },
    { k: R.listened, v: `${e.listened}${e.reached ? ` (${e.listenPct}%)` : ''}` },
    e.hot ? { k: R.hot, v: String(e.hot) } : null,
    e.perPerson != null ? { k: R.cost, v: R.costV(e) } : null,
    e.bestHour ? { k: R.hour, v: `${h(e.bestHour.hour)} (${e.bestHour.reached})` } : null,
    e.bestArea ? { k: R.area, v: `${e.bestArea.area} (${e.bestArea.pct}%)` } : null,
  ].filter(Boolean))
}

module.exports = { render, offPage, TYPES, planName, fmt }
