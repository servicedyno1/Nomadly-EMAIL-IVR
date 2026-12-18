'use strict'
// Provider switch for the BulkSMS engine: Spenza (default) or our own phones (admin: /bulkphones on|off).
// Calls for a line or account go to that account's provider; the route only decides which accounts send.
const SP = require('./provider-spenza')
const GW = require('./provider-gateway')
let route = 'spenza'
const setRoute = (r) => { route = r === 'phones' ? 'phones' : 'spenza' }
const of = (account) => (GW.isGw(account) ? GW : SP)
module.exports = {
  ...SP,
  get name() { return route === 'phones' ? GW.name : SP.name },
  route: () => route, setRoute, isGw: GW.isGw, gateway: GW,
  envAccounts: SP.accounts,
  accounts: () => (route === 'phones' ? GW.accounts() : SP.accounts()),
  configured: () => SP.configured() || route === 'phones',
  smsRate: (a) => of(a).smsRate(a),
  sendSms: (o) => of(o.account).sendSms(o),
  provision: (o) => of(o.account).provision(o),
  listSims: (a) => of(a).listSims(a),
  getSim: (i, a) => of(a).getSim(i, a),
  serviceState: (i, a) => of(a).serviceState(i, a),
  subscription: (i, a) => of(a).subscription(i, a),
  cancelSubscription: (i, a) => of(a).cancelSubscription(i, a),
  replaceNumber: (i, a) => of(a).replaceNumber(i, a),
  setSms: (i, on, a) => of(a).setSms(i, on, a),
  assign: (i, e, n, a) => of(a).assign(i, e, n, a),
  credit: (a) => of(a).credit(a),
  plan: (a) => of(a).plan(a),
  registerWebhook: (u, a) => of(a).registerWebhook(u, a),
}
