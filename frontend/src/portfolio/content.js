import { createContext, useContext } from 'react';

export const ContentContext = createContext(null);
export const useContent = () => useContext(ContentContext);

export const SERVICES = [
  { id: 'payments', title: 'Payments and checkout', text: 'Card and local payment methods, crypto payments, wallets and balances, invoices, refunds, and the webhooks that keep an order in step with its payment.', seen: 'Jujucloud, Noteller' },
  { id: 'telephony', title: 'Telephony and SMS', text: 'Phone numbers, call menus, forwarding, voicemail, recordings, browser calling, AI voice agents and text messaging, wired to the carriers behind them.', seen: 'CloudIVR' },
  { id: 'bots', title: 'Telegram bots', text: 'Bots that sell, take payment and deliver a service inside a chat, with the admin tools to run them.', seen: 'the Telegram bots behind CloudIVR' },
  { id: 'dashboards', title: 'Customer dashboards', text: 'The signed-in side of a product: accounts, orders, usage, billing, settings, and live status for anything that takes time to set up.', seen: 'CloudIVR, Jujucloud, Noteller' },
  { id: 'escrow', title: 'Marketplaces and escrow', text: 'Two-sided deals where money is held until both sides are satisfied, with invitations, inspection periods, releases and a dispute process.', seen: 'Dealdeo' },
];

export const STEPS = [
  { title: 'First call', text: 'You tell me what you want built and who it is for. I ask the awkward questions early.' },
  { title: 'Scope and quote', text: 'You get a written outline of what will be built, in plain language, with a quote and a timeline.' },
  { title: 'Build in the open', text: 'You get a working link early and see it change as I go, so there are no surprises at the end.' },
  { title: 'Launch', text: 'I put it live on your domain, connect payments and other outside services, and check it end to end.' },
  { title: 'After launch', text: 'I hand over everything you need to run it, and stay available for fixes and the next round of work.' },
];
