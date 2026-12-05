import React from 'react';
import { CreditCard, CheckCircle2, Clock, XCircle, MessageSquare, Wallet } from 'lucide-react';
import { useApi, money } from '../../api';
import { PageHeader, SkeletonRows, ErrorNote, Empty } from '../../ui';
import { Cashout } from './Cashout';

const when = (d) => d ? new Date(d).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '—';
const STATUS = { paid: ['Paid', CheckCircle2, 'text-emerald-600'], open: ['Waiting', Clock, 'text-amber-600'], expired: ['Expired', XCircle, 'text-[var(--c-muted)]'], canceled: ['Cancelled', XCircle, 'text-[var(--c-muted)]'], failed: ['Failed', XCircle, 'text-red-600'] };
const RECEIPT = { sent: ['Receipt texted', 'text-emerald-600'], failed: ['Receipt not delivered', 'text-red-600'], sending: ['Sending receipt…', 'text-amber-600'], none: ['No texting number', 'text-[var(--c-muted)]'] };

function Total({ icon: Icon, label, value, testid }) {
  return (
    <div className="civr-card p-4 flex items-center gap-3" data-testid={testid}>
      <Icon className="w-5 h-5 text-[var(--c-accent)]" />
      <div><div className="text-xs text-[var(--c-muted)]">{label}</div><div className="text-lg font-semibold">{value}</div></div>
    </div>
  );
}

function Row({ p }) {
  const [label, Icon, tone] = STATUS[p.status] || STATUS.open;
  const rc = p.receipt && RECEIPT[p.receipt];
  return (
    <tr className="border-t border-[var(--c-border)]" data-testid={`keypad-payment-${p.ref}`}>
      <td className="py-2.5 pr-3 whitespace-nowrap text-sm">{when(p.paidAt || p.createdAt)}</td>
      <td className="py-2.5 pr-3 text-sm"><div className="font-medium">{p.payer || p.phone || 'Caller'}</div>{(p.campaignName || p.inboundNumber) && <div className="text-xs text-[var(--c-muted)]" data-testid={`keypad-payment-source-${p.ref}`}>{p.campaignName || `Incoming call to ${p.inboundNumber}`}</div>}</td>
      <td className="py-2.5 pr-3 text-sm">{p.description || '—'}</td>
      <td className="py-2.5 pr-3 text-sm font-mono whitespace-nowrap">{p.amount} {p.currency}</td>
      <td className="py-2.5 pr-3 text-sm"><span className={`inline-flex items-center gap-1 ${tone}`} data-testid={`keypad-payment-status-${p.ref}`}><Icon className="w-4 h-4" />{label}</span>{p.method && <div className="text-xs text-[var(--c-muted)]">{p.method}</div>}</td>
      <td className="py-2.5 pr-3 text-sm" data-testid={`keypad-payment-receipt-${p.ref}`}>{rc ? <span className={rc[1]}>{rc[0]}</span> : '—'}</td>
      <td className="py-2.5 text-sm font-mono text-right" data-testid={`keypad-payment-credit-${p.ref}`}>{p.creditUsd ? `+${money(p.creditUsd)}` : '—'}</td>
    </tr>
  );
}

// Phones: one compact card per payment instead of a wide table.
function Card({ p }) {
  const [label, Icon, tone] = STATUS[p.status] || STATUS.open;
  const rc = p.receipt && RECEIPT[p.receipt];
  return (
    <li className="civr-card p-3.5 space-y-1.5" data-testid={`keypad-payment-card-${p.ref}`}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0"><div className="font-medium truncate">{p.payer || p.phone || 'Caller'}</div><div className="text-xs text-[var(--c-muted)] truncate">{p.description || 'Payment'}{p.campaignName ? ` · ${p.campaignName}` : p.inboundNumber ? ` · Incoming call to ${p.inboundNumber}` : ''}</div></div>
        <div className="text-right shrink-0"><div className="font-mono text-sm">{p.amount} {p.currency}</div>{p.creditUsd ? <div className="font-mono text-xs text-emerald-600">+{money(p.creditUsd)} wallet</div> : null}</div>
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
        <span className={`inline-flex items-center gap-1 ${tone}`}><Icon className="w-3.5 h-3.5" />{label}{p.method ? ` · ${p.method}` : ''}</span>
        {rc && <span className={rc[1]}>{rc[0]}</span>}
        <span className="text-[var(--c-muted)] ml-auto">{when(p.paidAt || p.createdAt)}</span>
      </div>
    </li>
  );
}

export default function KeypadPayments() {
  const { data, error, loading, reload } = useApi('/keypad-payments');
  const t = data?.totals || {};
  return (
    <div data-testid="keypad-payments-page">
      <PageHeader title="Keypad payments" sub="Payments made from the payment links your calls text to people. Paid amounts are added to your wallet." testid="keypad-payments-header" />
      {error && <ErrorNote error={error} onRetry={reload} />}
      <Cashout />
      {loading && !data ? <SkeletonRows /> : data && (
        !data.items.length ? (
          <Empty icon={CreditCard} title="No keypad payments yet" sub="Add a 'Text them a payment link' key to a Quick call or campaign. Every payment shows up here." testid="keypad-payments-empty" />
        ) : (
          <>
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-5">
              <Total icon={CreditCard} label="Links sent" value={t.links} testid="keypad-payments-total-links" />
              <Total icon={CheckCircle2} label="Paid" value={t.paid} testid="keypad-payments-total-paid" />
              <Total icon={Wallet} label="Added to wallet" value={money(t.creditUsd)} testid="keypad-payments-total-credit" />
              <Total icon={MessageSquare} label="Receipts texted" value={t.receiptsSent} testid="keypad-payments-total-receipts" />
            </div>
            <ul className="md:hidden space-y-2.5" data-testid="keypad-payments-cards">{data.items.map(p => <Card key={p.ref} p={p} />)}</ul>
            <div className="hidden md:block civr-card p-4 overflow-x-auto">
              <table className="w-full text-left" data-testid="keypad-payments-table">
                <thead><tr className="text-xs uppercase tracking-wider text-[var(--c-muted)]"><th className="pb-2 pr-3">When</th><th className="pb-2 pr-3">Who</th><th className="pb-2 pr-3">For</th><th className="pb-2 pr-3">Amount</th><th className="pb-2 pr-3">Status</th><th className="pb-2 pr-3">Receipt</th><th className="pb-2 text-right">Wallet</th></tr></thead>
                <tbody>{data.items.map(p => <Row key={p.ref} p={p} />)}</tbody>
              </table>
            </div>
          </>
        )
      )}
    </div>
  );
}
