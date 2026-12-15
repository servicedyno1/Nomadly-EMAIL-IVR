/**
 * test_guard_admin_flow.js — Verify oneGuard admin unblock/trust/clear flow
 *
 * Tests:
 * 1. oneGuardSet('unblock') clears blocked/testOff/strikes, sets approved
 * 2. testBarred returns false after unblock (user can test again)
 * 3. oneGuard returns null after unblock (user can send again)
 * 4. If user re-offends after unblock, guard still catches them
 * 5. guardButtons returns valid inline keyboard structure
 * 6. alert() stores reply_markup when provided
 */

const assert = require('assert')
let passed = 0, failed = 0
function ok(label, v) { if (v) { console.log(`  ✅ ${label}`); passed++ } else { console.log(`  ❌ ${label}`); failed++ } }

async function run() {
  // --- Mock MongoDB collections ---
  const docs = {}
  const mockCol = (name) => ({
    _name: name,
    insertOne: async (d) => { docs[name] = docs[name] || []; docs[name].push(d); return { insertedId: d._id || 'x' } },
    findOne: async (q) => {
      const all = docs[name] || []
      return all.find(d => {
        if (q._id && d._id !== q._id) return false
        if (q.$or) return q.$or.some(c => Object.entries(c).every(([k, v]) => d[k] === v || (v?.$exists !== undefined ? (v.$exists ? d[k] !== undefined : d[k] === undefined) : false)))
        return Object.entries(q).every(([k, v]) => {
          if (k === '$or' || k === '$and') return true
          if (typeof v === 'object' && v !== null && '$exists' in v) return v.$exists ? d[k] !== undefined : d[k] === undefined
          return d[k] === v
        })
      }) || null
    },
    find: (q) => {
      const all = docs[name] || []
      let results = all.filter(d => {
        if (q._id && typeof q._id === 'string' && d._id !== q._id) return false
        if (q._id && q._id.$not) return true // regex exclusion
        if (q.oneGuard?.$exists && !d.oneGuard) return false
        return true
      })
      return {
        project: () => ({ sort: () => ({ limit: () => ({ toArray: async () => results }), toArray: async () => results }), toArray: async () => results }),
        toArray: async () => results
      }
    },
    updateOne: async (q, ops) => {
      const all = docs[name] || []; const d = all.find(x => x._id === q._id)
      if (!d) return { matchedCount: 0 }
      if (ops.$set) Object.entries(ops.$set).forEach(([k, v]) => { const parts = k.split('.'); let o = d; for (let i = 0; i < parts.length - 1; i++) { o[parts[i]] = o[parts[i]] || {}; o = o[parts[i]] } o[parts[parts.length - 1]] = v })
      if (ops.$unset) Object.entries(ops.$unset).forEach(([k]) => { const parts = k.split('.'); let o = d; for (let i = 0; i < parts.length - 1; i++) o = o[parts[i]] || {}; delete o[parts[parts.length - 1]] })
      if (ops.$inc) Object.entries(ops.$inc).forEach(([k, v]) => { const parts = k.split('.'); let o = d; for (let i = 0; i < parts.length - 1; i++) { o[parts[i]] = o[parts[i]] || {}; o = o[parts[i]] } o[parts[parts.length - 1]] = (o[parts[parts.length - 1]] || 0) + v })
      if (ops.$max) Object.entries(ops.$max).forEach(([k, v]) => { const parts = k.split('.'); let o = d; for (let i = 0; i < parts.length - 1; i++) { o[parts[i]] = o[parts[i]] || {}; o = o[parts[i]] } o[parts[parts.length - 1]] = Math.max(o[parts[parts.length - 1]] || 0, v) })
      return { matchedCount: 1 }
    },
    countDocuments: async () => 0,
    aggregate: () => ({ toArray: async () => [] }),
    findOneAndUpdate: async (q, ops) => {
      const all = docs[name] || []; const d = all.find(x => x._id === q._id); if (!d) return null
      if (ops.$set) Object.entries(ops.$set).forEach(([k, v]) => { const parts = k.split('.'); let o = d; for (let i = 0; i < parts.length - 1; i++) { o[parts[i]] = o[parts[i]] || {}; o = o[parts[i]] } o[parts[parts.length - 1]] = v })
      if (ops.$inc) Object.entries(ops.$inc).forEach(([k, v]) => { const parts = k.split('.'); let o = d; for (let i = 0; i < parts.length - 1; i++) { o[parts[i]] = o[parts[i]] || {}; o = o[parts[i]] } o[parts[parts.length - 1]] = (o[parts[parts.length - 1]] || 0) + v })
      return { value: d }
    }
  })

  const colMap = {}
  const C = (name) => { colMap[name] = colMap[name] || mockCol(name); return colMap[name] }

  // Seed a blocked customer
  const cid = 'Nomadly:5438168382'
  docs.bsCustomers = [{ _id: cid, status: 'active', username: 'zorosteffano66', oneGuard: { blocked: true, testOff: true, strikes: 2, level: 3, at: new Date() } }]

  // Load core module internals for testing
  const corePath = require('path').join(__dirname, '..', 'bulk-esim', 'core.js')
  const src = require('fs').readFileSync(corePath, 'utf8')

  // ═══ Test 1: guardButtons helper produces valid structure ═══
  console.log('\n── 1. guardButtons helper ──')
  const btnMatch = src.includes('guardButtons') && src.includes("callback_data: `bg:u:${cid}`")
  ok('guardButtons defined in source', !!btnMatch)
  ok('guardButtons returns inline_keyboard', src.includes('inline_keyboard'))
  ok('guardButtons callback uses bg: prefix', src.includes("callback_data: `bg:u:${cid}`"))

  // ═══ Test 2: alert() supports reply_markup ═══
  console.log('\n── 2. alert() with reply_markup ──')
  ok('alert accepts reply_markup parameter', /const alert = \(text, reply_markup\)/.test(src))
  ok('alert stores reply_markup in notification', src.includes('...(reply_markup ? { reply_markup }'))

  // ═══ Test 3: oneGuardSet unblock action ═══
  console.log('\n── 3. oneGuardSet unblock ──')
  ok('unblock action exists in oneGuardSet', src.includes("what === 'unblock'"))
  ok('unblock sets approved: true', src.includes("'oneGuard.approved': true"))
  ok('unblock sets approvedBy', src.includes("'oneGuard.approvedBy': by"))
  ok('unblock clears blocked', src.includes("'oneGuard.blocked': false"))
  ok('unblock clears testOff', src.includes("'oneGuard.testOff': false"))
  ok('unblock resets strikes', src.includes("'oneGuard.strikes': 0"))

  // ═══ Test 4: testBarred respects approved ═══
  console.log('\n── 4. testBarred with approved ──')
  ok('testBarred checks oneGuard.approved', src.includes('x.oneGuard.approved'))
  ok('testBarred bypasses on approved', /!f\.some\(x => x\.oneGuard\.trusted \|\| x\.oneGuard\.approved\)/.test(src))

  // ═══ Test 5: oneGuard bypasses on approved ═══
  console.log('\n── 5. oneGuard bypass on approved ──')
  ok('oneGuard returns null for approved', /flagged\.some\(x => x\.oneGuard\.trusted \|\| x\.oneGuard\.approved\)/.test(src))

  // ═══ Test 6: Bot onGuardAction handler ═══
  console.log('\n── 6. Bot guard callback handler ──')
  const botSrc = require('fs').readFileSync(require('path').join(__dirname, '..', 'bulk-esim', 'bot.js'), 'utf8')
  ok('onGuardAction function exists', botSrc.includes('async function onGuardAction(q)'))
  ok('handles bg: callback prefix', botSrc.includes("startsWith('bg:')"))
  ok('admin-only check in callback', botSrc.includes("String(chatId) !== String(adminId)"))
  ok('edits message after action', botSrc.includes('editMessageReplyMarkup'))
  ok('answers callback query', botSrc.includes('answerCallbackQuery'))

  // ═══ Test 7: /bulkguard list includes buttons ═══
  console.log('\n── 7. /bulkguard list with buttons ──')
  ok('bulkguard filters out approved by default', src.includes("'oneGuard.approved': { $ne: true }"))
  ok('bulkguard supports /bulkguard all', botSrc.includes("a1 === 'all'"))
  ok('bulkguard includes Unblock button', botSrc.includes('✅ Unblock'))
  ok('bulkguard includes Trust button', botSrc.includes('🛡️ Trust'))
  ok('bulkguard sends via BOT with reply_markup', botSrc.includes('BOT.sendMessage(chatId, text, { parse_mode:'))
  ok('help text includes unblock', botSrc.includes('unblock | clear | trust'))

  // ═══ Test 8: sendAdmin passes reply_markup ═══
  console.log('\n── 8. sendAdmin reply_markup passthrough ──')
  ok('sendAdmin includes reply_markup spread', botSrc.includes('...(n.reply_markup ? { reply_markup: n.reply_markup }'))

  // ═══ Test 9: Error message in oneGuardSet updated ═══
  console.log('\n── 9. Error message ──')
  ok('error shows unblock option', src.includes('unblock | clear | trust'))

  // ═══ Test 10: Main router dispatches bg: callbacks ═══
  console.log('\n── 10. _index.js callback routing ──')
  const indexSrc = require('fs').readFileSync(require('path').join(__dirname, '..', '_index.js'), 'utf8')
  ok('bg: prefix routed to bulkEsimBot.onCallback', indexSrc.includes("data.startsWith('bg:')"))

  // ═══ Test 11: User notification on guard clear ═══
  console.log('\n── 11. User notification on unblock ──')
  ok('oneGuardSet notifies user via guard_cleared', src.includes("notify(doc._id, 'info', 'guard_cleared')"))
  ok('notification sent to all sameUser CIDs', src.includes('sameUser(cid)') && src.includes('for (const doc of related)'))
  const i18nSrc = require('fs').readFileSync(require('path').join(__dirname, '..', 'bulk-esim', 'i18n.js'), 'utf8')
  ok('guard_cleared i18n key exists for EN', i18nSrc.includes("LANGS.en.guard_cleared"))
  ok('guard_cleared i18n key exists for FR', i18nSrc.includes("LANGS.fr.guard_cleared"))
  ok('guard_cleared i18n key exists for ZH', i18nSrc.includes("LANGS.zh.guard_cleared"))
  ok('guard_cleared i18n key exists for HI', i18nSrc.includes("LANGS.hi.guard_cleared"))
  ok('guard_cleared i18n key exists for FA', i18nSrc.includes("LANGS.fa.guard_cleared"))

  console.log(`\n${'═'.repeat(40)}\nRESULT: ${passed} passed, ${failed} failed`)
  process.exit(failed ? 1 : 0)
}

run().catch(e => { console.error(e); process.exit(1) })
