// SIM-test admin alert names exactly which eSIM/number is down (prod: Pixel-1 +15022489518 failed its round trip while
// +18653965901 passed, but the alert didn't say which). selfTestText now labels each SIM with its eSIM id and a "🔴 Down:" line.
// Run: cd /app/js && node tests/test_bulk_simtest_clarity.js
const GW = require('../bulk-esim/provider-gateway')
let pass = 0, fail = 0
const ok = (c, m, x = '') => { c ? pass++ : fail++; console.log(`${c ? '✅' : '❌'} ${m}${c ? '' : ` — ${x}`}`) }
const dev = { _id: 'GW-PIXEL7-7IMQH4', name: 'Pixel-1', lines: [{ subId: 9, slot: 1, number: '+18653965901' }, { subId: 11, slot: 0, number: '+15022489518' }] }
const ids = { 9: { id: 'ESIM-0985', msisdn: '+18653965901' }, 11: { id: 'ESIM-0988', msisdn: '+15022489518' } }
ids['9'] = ids[9]; ids['11'] = ids[11]
// SIM 9 (+18653965901) works both ways; SIM 11 (+15022489518) sends but its text never arrives at 9 → 11 is down.
const mixed = { at: new Date(), error: null, results: [
  { from: '+18653965901', to: '+15022489518', fromSub: 9, fromSlot: 1, toSub: 11, send: 'ok', received: true, secs: 4, receivedFrom: '+18653965901' },
  { from: '+15022489518', to: '+18653965901', fromSub: 11, fromSlot: 0, toSub: 9, send: 'error 4', received: false, radioError: 4 } ] }
const both = { at: new Date(), error: null, results: [
  { from: '+18653965901', to: '+15022489518', fromSub: 9, fromSlot: 1, toSub: 11, send: 'ok', received: true, secs: 4, receivedFrom: '+18653965901' },
  { from: '+15022489518', to: '+18653965901', fromSub: 11, fromSlot: 0, toSub: 9, send: 'ok', received: true, secs: 5, receivedFrom: '+15022489518' } ] }

const m = GW.selfTestText(dev, mixed, ids)
console.log('---\n' + m + '\n---')
ok(/🔴 .*Down:/.test(m), 'a failing SIM test leads with a clear "Down:" line')
ok(m.includes('ESIM-0988') && m.includes('+15022489518'), 'it names the DOWN eSIM by id and number')
ok(/Working:.*ESIM-0985|Working:.*\+18653965901/.test(m), 'it names the working SIM so the admin knows what still sends')
ok(!/ESIM-0985/.test(m.split('\n')[1].split('Working:')[0]), 'the healthy eSIM is NOT listed in the Down segment')
ok(m.includes('ESIM-0985') && /✅/.test(m), 'both eSIM ids appear in the per-direction detail')

const p = GW.selfTestText(dev, both, ids)
ok(/passed — both SIMs send and receive/.test(p) && !/Down:/.test(p), 'a clean SIM test still reads as passed with no down line')

// No id map (older path): still readable, names numbers.
const nomap = GW.selfTestText(dev, mixed)
ok(/Down:/.test(nomap) && nomap.includes('+15022489518'), 'without an id map it still names the down number', nomap.split('\n')[1])

console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0)
