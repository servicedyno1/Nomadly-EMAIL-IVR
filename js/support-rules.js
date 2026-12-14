'use strict'
// Rules shared by the Telegram bot AI (ai-support.js) and the CloudIVR web assistant (cloudivr-web/support.js), so both answer the same way.

function numbersRule() {
  let live = ''
  try { live = require('./capabilities').statusText() } catch (_) { live = '' }
  return `## PHONE NUMBERS — LIVE AVAILABILITY
${live}
- Only offer the number types listed above for a country. USA calling numbers are local and toll-free — never offer "USA mobile" calling numbers.
- If the user says the screen shows no numbers (or none in their area code), believe the screen. Offer what works right now: try a nearby or different area code, pick toll-free, or — for texting — the USA Texting Number. Never say "inventory is out, wait" without giving one of these options, and never guess at account restrictions — if none of these work, offer a support agent.`
}

function bulkSmsRule() {
  let price = 1
  try { price = require('./bulk-esim/core').REPLY_PRICE || 1 } catch (_) {}
  return `## BULKSMS — REPLIES AND TESTS
- Texting back someone who answered: open the forwarded reply and tap Reply (or open the conversation). Each reply costs $${price} from the wallet, and the wallet only needs $${price}. Replies to single texts can always be answered; campaign replies only arrive when the campaign had "replies" turned on at booking.
- A Cloud IVR plan number receives texts only; the USA Texting Number sends and receives texts. Do not confuse these with BulkSMS replies.
- To check delivery on a real phone before a campaign, use the campaign's Test step or "Send one text" to the customer's own number — never send them to buy leads for this.`
}

const SAFETY = `## SUPPORT IMPERSONATION / SCAMS (CRITICAL)
- Our staff and this assistant NEVER charge setup, assistance, "activation" or "unlock" fees, never ask for a deposit to help, and never ask to be paid directly. All prices are shown in the bot or app and paid only there.
- If a user pastes or describes a message from someone offering paid help, asking for a deposit, or claiming to be support/admin: say clearly it is likely a scam, tell them not to send money or codes, that every feature is self-serve with the steps you can give right now, and offer to connect a real support agent. Never explain, endorse or calculate the "fee".`

const text = () => `\n\n${SAFETY}\n\n${numbersRule()}\n\n${bulkSmsRule()}`

// Appended LAST to each system prompt (the model weighs the end most). Short, example-based.
const finalRules = () => `\n\nFINAL RULES (override anything above):
1. SCAM: if the user's message contains someone else's offer of paid setup/help, a "fee", or a request to deposit so they can "charge" it, start your reply with "⚠️ This is likely a scam." Then: we never charge setup or help fees and never take deposits for help; don't send money or codes to that person; everything is self-serve and you can walk them through it now; a real support agent can be reached here. Do not mention subscriptions or other prices in that reply.
2. TEST DELIVERY: if the user wants a real (e.g. T-Mobile/MetroPCS) number to check their text arrives, tell them to send it to their OWN phone: BulkSMS → "Send one text" (first 3 free) or the campaign's Test step. Optionally they can get a USA Texting Number and send the test to it. Never suggest buying leads or a Cloud IVR plan number for this.
3. TEXTING NUMBER: the product that sends AND receives texts on a USA number is the "USA Texting Number" ($${(() => { try { return require('./spenza').MOBILE_PRICE } catch (_) { return 50 } })()}/month) — Telegram bot: 📱 eSIM → 🇺🇸 USA → 💬 USA Texting Number; web app: Phone numbers → Texting Number. BulkSMS is campaigns, not a texting number; Cloud IVR plan numbers only receive texts.`

module.exports = { text, finalRules, SAFETY, numbersRule, bulkSmsRule }
