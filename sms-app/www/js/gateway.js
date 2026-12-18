// Phone gateway screen: pair this phone with the Nomadly server, set each SIM's number, switch the native gateway on/off.
const Gateway = {
  from: 'loginScreen',
  timer: null,
  plugin() { return window.Capacitor?.Plugins?.DirectSms },
  open(from) {
    this.from = from
    App.showScreen('gatewayScreen')
    this.refresh()
    clearInterval(this.timer)
    this.timer = setInterval(() => this.refresh(), 5000)
  },
  back() { clearInterval(this.timer); App.showScreen(this.from) },
  async refresh() {
    const P = this.plugin()
    if (!P?.gatewayStatus) { document.getElementById('gwState').textContent = 'Only works in the Android app'; return }
    const s = await P.gatewayStatus()
    const nums = JSON.parse(s.numbers || '{}')
    document.getElementById('gwPairSection').style.opacity = s.paired ? '0.6' : '1'
    if (s.url && !document.getElementById('gwUrl').value) document.getElementById('gwUrl').value = s.url
    document.getElementById('gwOn').checked = !!s.enabled
    const ago = s.lastPollAt ? Math.round((Date.now() - s.lastPollAt) / 1000) : null
    document.getElementById('gwState').textContent = !s.paired ? 'Not paired' : !s.enabled ? `Paired (${s.deviceId}) — off` : s.running ? `On (${s.deviceId}) · server ${ago == null ? 'not reached yet' : ago < 60 ? 'connected' : `last seen ${ago}s ago`}` : 'Starting…'
    document.getElementById('gwCounts').textContent = `${s.sent} / ${s.failed}`
    document.getElementById('gwLimit').textContent = s.smsLimit >= 1000 ? `${s.smsLimit} ✓` : `${s.smsLimit} — raise it over USB`
    document.getElementById('gwBattery').textContent = s.batteryUnrestricted ? 'Unrestricted ✓' : 'Allow unrestricted'
    document.getElementById('gwError').textContent = s.lastError || ''
    const box = document.getElementById('gwSims')
    if (!box.dataset.filled || box.dataset.count !== String((s.lines || []).length)) {
      box.innerHTML = (s.lines || []).map(l => `<div style="display:flex;gap:8px;align-items:center;margin-bottom:6px"><span style="min-width:110px">SIM ${l.slot + 1} · ${l.carrier || '?'}</span><input class="schedule-input gw-num" data-sub="${l.subId}" data-testid="gateway-sim-number-${l.subId}" style="flex:1" placeholder="+1…" value="${nums[l.subId] || l.number || ''}"></div>`).join('') || '<small>No active SIM found (allow phone permission)</small>'
      box.dataset.filled = '1'; box.dataset.count = String((s.lines || []).length)
    }
  },
  async pair() {
    const url = document.getElementById('gwUrl').value.trim(), code = document.getElementById('gwCode').value.trim(), name = document.getElementById('gwName').value.trim()
    if (!/^https?:\/\//.test(url) || !code) return App.toast('Enter the server address and the pairing code', 'error')
    try { const r = await this.plugin().gatewayPair({ url, code, name }); App.toast(`Paired as ${r.deviceId}`, 'success'); this.refresh() } catch (e) { App.toast(e.message || 'Pairing failed', 'error') }
  },
  async saveNumbers() {
    const numbers = {}
    for (const el of document.querySelectorAll('.gw-num')) { const v = el.value.replace(/[^\d+]/g, ''); if (v) numbers[el.dataset.sub] = v.startsWith('+') ? v : v.length === 10 ? '+1' + v : '+' + v }
    await this.plugin().gatewaySetNumbers({ numbers }); App.toast('Numbers saved', 'success')
  },
  async toggle() {
    const on = document.getElementById('gwOn').checked
    try { on ? await this.plugin().gatewayStart() : await this.plugin().gatewayStop() } catch (e) { document.getElementById('gwOn').checked = !on; App.toast(e.message || 'Could not start', 'error') }
    this.refresh()
  },
  battery() { this.plugin().gatewayBatteryPrompt() },
}
window.Gateway = Gateway
