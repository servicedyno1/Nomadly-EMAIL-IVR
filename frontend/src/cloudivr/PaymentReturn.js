import React, { useEffect, useRef } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';
import { cp } from './paths';
import { useShell } from './Shell';
import { useMollieStatus, MollieWaiting } from './MolliePay';

// Where the customer lands once a paid order is done: the page that shows what they bought.
export function orderDest(path, data) {
  const p = String(path || ''), d = data || {};
  if (p.startsWith('/travel-esim')) return cp(`/app/travel-esim${d.id ? `?order=${encodeURIComponent(d.id)}` : ''}`);
  if (p === '/esim') return cp(d.item?.id ? `/app/esim/${encodeURIComponent(d.item.id)}` : '/app/esim');
  const e = p.match(/^\/esim\/([^/]+)/);
  if (e) return cp(`/app/esim/${e[1]}`);
  if (p.startsWith('/mobile-numbers')) return cp('/app/esim');
  if (p.startsWith('/fax-numbers')) return cp('/app/fax');
  if (p.startsWith('/bulksms')) return cp('/app/bulk-sms');
  if (p.startsWith('/hosted-sms') || p.startsWith('/texting')) return cp('/app/texting');
  const c = p.match(/^\/campaigns\/([^/]+)/);
  if (c && c[1] !== 'estimate') return cp(`/app/campaigns/${c[1]}`);
  if (p === '/campaigns') return cp(d.campaign?.id ? `/app/campaigns/${encodeURIComponent(d.campaign.id)}` : '/app/campaigns');
  if (p.startsWith('/calls/quick')) return cp('/app/quick-call');
  if (p.startsWith('/relay/calls')) return cp('/app/text-call');
  if (p.startsWith('/messages')) return cp('/app/messages');
  if (p.startsWith('/fax')) return cp('/app/fax');
  if (p.startsWith('/leads') || p.startsWith('/lookup')) return cp('/app/lookup');
  if (p.startsWith('/ai-agents')) return cp('/app/ai-agents');
  const o = p.match(/^\/numbers\/orders\/([^/]+)/);
  if (o) return cp(`/app/orders/${o[1]}`);
  if (p === '/numbers/checkout' || p === '/numbers/buy') {
    if (d.order?.id) return cp(`/app/orders/${encodeURIComponent(d.order.id)}`);
    const phone = d.number?.phoneNumber;
    return cp(phone ? `/app/numbers/${encodeURIComponent(phone)}` : '/app/numbers');
  }
  const m = p.match(/^\/numbers\/([^/]+)\//);
  if (m) return cp(`/app/numbers/${m[1]}`);
  if (p.startsWith('/numbers')) return cp('/app/numbers');
  return null;
}

// Page to come back to after a card payment: where the order's result shows, else the page the customer paid on.
export const returnPage = (order) => `${window.location.origin}${(order && orderDest(order.path)) || `${window.location.pathname}${window.location.search.replace(/([?&])mollie=[^&]*&?/, '$1').replace(/[?&]$/, '')}`}`;

// Back from the card / bank page on any screen: show the payment, then open the order's page once it is done.
export function PaymentReturn() {
  const [params, setParams] = useSearchParams();
  const { pathname } = useLocation();
  const nav = useNavigate();
  const shell = useShell();
  const ref = params.get('mollie');
  const done = useRef(false);
  const { status, held, order } = useMollieStatus(/\/app\/wallet$/.test(pathname) ? null : ref, () => shell?.refreshSummary?.(), true);
  useEffect(() => {
    if (!ref || done.current || order?.state !== 'done') return;
    done.current = true;
    shell?.refreshSummary?.();
    toast.success('Payment received — your order is complete');
    window.dispatchEvent(new CustomEvent('civr:order-done', { detail: order }));
    const to = orderDest(order.path, order.data);
    if (to) nav(to, { replace: true });
    else { params.delete('mollie'); setParams(params, { replace: true }); }
  }, [ref, order, nav, params, setParams, shell]);
  if (!ref || /\/app\/wallet$/.test(pathname)) return null;
  if (order?.state === 'done') return null;
  return <div className="civr-card p-4 mb-4" data-testid="payment-return"><MollieWaiting status={status} held={held} order={order} onRetry={() => { params.delete('mollie'); setParams(params, { replace: true }); }} testid="payment-return" newTab={false} /></div>;
}
