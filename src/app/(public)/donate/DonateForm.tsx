'use client';

import { useEffect, useState } from 'react';
import { ShieldCheck, CreditCard, Smartphone, QrCode } from 'lucide-react';

declare global {
  interface Window {
    Razorpay: new (options: Record<string, unknown>) => { open: () => void };
  }
}

const PRESETS = [500, 1000, 2500, 5000, 10000, 25000];

export type DonateCampaign = { slug: string; title: string };

export type DonateMethod = 'razorpay' | 'phonepe' | 'upi';

const METHOD_LABELS = {
  razorpay: { label: 'Card / Netbanking', Icon: CreditCard },
  phonepe: { label: 'PhonePe', Icon: Smartphone },
  upi: { label: 'UPI QR / any UPI app', Icon: QrCode },
} as const;

type UpiPayment = { qr: string; upi_url: string; upi_id: string; receipt_no: string; recorded: boolean };

export function DonateForm({
  campaign = null,
  methods,
}: {
  campaign?: DonateCampaign | null;
  methods: DonateMethod[];
}) {
  const [method, setMethod] = useState<DonateMethod>(methods[0] ?? 'upi');
  const [upi, setUpi] = useState<UpiPayment | null>(null);
  const hasRazorpay = methods.includes('razorpay');
  const [amount, setAmount] = useState(2500);
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [email, setEmail] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [success, setSuccess] = useState<{ receiptNo: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!hasRazorpay || document.querySelector('#rzp-script')) return;
    const s = document.createElement('script');
    s.src = 'https://checkout.razorpay.com/v1/checkout.js';
    s.id = 'rzp-script';
    s.async = true;
    document.body.appendChild(s);
  }, [hasRazorpay]);

  // Returning from a PhonePe redirect — show an optimistic thank-you
  // while the webhook confirms the payment in the background.
  useEffect(() => {
    if (new URLSearchParams(window.location.search).get('phonepe') === 'done') {
      // Reading the redirect param is only possible on the client, so the
      // optimistic state has to be set from an effect, not during render.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setSuccess({ receiptNo: 'is being confirmed' });
    }
  }, []);

  async function handleDonate(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    const name = `${firstName} ${lastName}`.trim();

    try {
      const orderRes = await fetch('/api/donations/intent', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          donor_name: name,
          donor_email: email || null,
          amount,
          campaign: campaign?.slug ?? 'general',
          method,
        }),
      });
      if (!orderRes.ok)
        throw new Error((await orderRes.json()).error ?? 'Failed to start payment');
      const result = await orderRes.json();

      // PhonePe — hand off to the hosted payment page.
      if (result.method === 'phonepe') {
        window.location.href = result.redirect_url;
        return;
      }

      if (result.method === 'upi') {
        setUpi(result);
        return;
      }

      const { order, payment_record_id, key_id } = result;

      const rzp = new window.Razorpay({
        key: key_id,
        amount: order.amount,
        currency: order.currency,
        order_id: order.id,
        name: 'Lions Club Baroda Rising Star',
        description: 'Donation',
        prefill: { name, email },
        theme: { color: '#1e3a8a' },
        handler: async (resp: Record<string, string>) => {
          const verify = await fetch('/api/donations/verify', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              razorpay_order_id: resp.razorpay_order_id,
              razorpay_payment_id: resp.razorpay_payment_id,
              razorpay_signature: resp.razorpay_signature,
              payment_record_id,
            }),
          });
          if (!verify.ok) {
            setError(
              'Payment verification failed. Please contact us if you were charged.',
            );
            return;
          }
          const { receipt_no, pending } = await verify.json();
          setSuccess({ receiptNo: pending ? 'is being confirmed' : receipt_no });
        },
      });
      rzp.open();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong');
    } finally {
      setSubmitting(false);
    }
  }

  if (upi) {
    return (
      <div className="bg-gray-50 border border-gray-100 rounded-2xl p-8 text-center">
        <h2 className="text-2xl font-bold text-navy-800">
          Pay ₹{amount.toLocaleString('en-IN')} by UPI
        </h2>
        <p className="text-gray-600 mt-2">Scan with any UPI app, or open one on this phone.</p>
        {/* Data-URL QR: nothing for next/image to optimise. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={upi.qr} alt={`UPI QR code to pay ${upi.upi_id}`} width={240} height={240} className="mx-auto my-6 rounded-lg" />
        <a href={upi.upi_url} className="btn-gold inline-flex h-12 items-center justify-center gap-2 rounded-lg px-6 sm:hidden">
          <Smartphone size={16} aria-hidden /> Open UPI app
        </a>
        <p className="mt-4 text-sm text-gray-600">
          UPI ID: <strong className="break-all">{upi.upi_id}</strong>
          <br />
          Reference: <strong>{upi.receipt_no}</strong>
        </p>
        <p className="mt-4 text-sm text-gray-600">
          {upi.recorded
            ? 'We match UPI payments by hand. Your receipt follows once we have confirmed yours.'
            : 'We could not save your details just now. After paying, please email '}
          {!upi.recorded && (
            <>
              <a className="underline" href={`mailto:barodarisingstar@gmail.com?subject=${encodeURIComponent(`Donation ${upi.receipt_no}`)}`}>
                barodarisingstar@gmail.com
              </a>{' '}
              with this reference and your UTR number so we can issue a receipt.
            </>
          )}
        </p>
        <button type="button" onClick={() => setUpi(null)} className="mt-6 text-sm font-semibold text-navy-800 underline">
          Back
        </button>
      </div>
    );
  }

  if (success) {
    const pending = success.receiptNo === 'is being confirmed';
    return (
      <div className="bg-gray-50 border border-gray-100 rounded-2xl p-10 text-center">
        <div className="text-5xl mb-4">🙏</div>
        <h2 className="text-2xl font-bold text-navy-800">Thank you!</h2>
        <p className="text-gray-600 mt-2">
          {pending ? (
            <>
              Your donation {success.receiptNo}. Once the payment clears, a
              receipt will be sent to the email address you gave.
            </>
          ) : (
            <>
              Your donation has been received. Receipt #
              <strong>{success.receiptNo}</strong>. If you gave an
              email address, your receipt will be sent there.
            </>
          )}
        </p>
      </div>
    );
  }

  return (
    <form
      onSubmit={handleDonate}
      className="bg-gray-50 border border-gray-100 rounded-2xl p-8"
    >
      {campaign && (
        <p className="mb-6 rounded-lg border border-brand-200 bg-brand-50 px-4 py-3 text-sm text-navy-800">
          Donating to <strong>{campaign.title}</strong>
        </p>
      )}

      {/* Amount */}
      <h3 className="font-bold text-navy-800 mb-3">Select Amount</h3>
      <div className="grid grid-cols-3 gap-3 mb-5">
        {PRESETS.map((p) => (
          <button
            key={p}
            type="button"
            onClick={() => setAmount(p)}
            className={`h-14 rounded-lg border text-base font-bold transition-colors ${
              amount === p
                ? 'btn-navy border-navy-800'
                : 'bg-white border-gray-300 text-navy-800 hover:border-navy-400'
            }`}
          >
            ₹{p.toLocaleString('en-IN')}
          </button>
        ))}
      </div>

      <h3 className="font-bold text-navy-800 mb-3">Or Enter Custom Amount</h3>
      <div className="relative mb-8">
        <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-500">
          ₹
        </span>
        <input
          type="number"
          min={100}
          value={amount}
          onChange={(e) => setAmount(Number(e.target.value))}
          placeholder="Enter amount"
          className="w-full h-12 pl-8 pr-3 rounded-lg border border-gray-300 bg-white text-sm focus:outline-none focus:ring-2 focus:ring-brand-400"
        />
      </div>

      {/* Donor info */}
      <h3 className="font-bold text-navy-800 mb-3">Your Information</h3>
      <div className="grid sm:grid-cols-2 gap-3 mb-3">
        <input
          required
          value={firstName}
          onChange={(e) => setFirstName(e.target.value)}
          placeholder="First Name"
          className="h-12 px-3 rounded-lg border border-gray-300 bg-white text-sm focus:outline-none focus:ring-2 focus:ring-brand-400"
        />
        <input
          required
          value={lastName}
          onChange={(e) => setLastName(e.target.value)}
          placeholder="Last Name"
          className="h-12 px-3 rounded-lg border border-gray-300 bg-white text-sm focus:outline-none focus:ring-2 focus:ring-brand-400"
        />
      </div>
      <input
        type="email"
        value={email}
        onChange={(e) => setEmail(e.target.value)}
        placeholder="Email Address"
        className="w-full h-12 px-3 rounded-lg border border-gray-300 bg-white text-sm focus:outline-none focus:ring-2 focus:ring-brand-400 mb-6"
      />

      {/* Payment method */}
      {methods.length === 0 ? (
        <p className="mb-6 rounded-lg border border-gray-200 bg-white px-4 py-3 text-sm text-gray-600">
          Online donations are paused. Please{' '}
          <a href="/contact" className="font-semibold text-navy-800 underline">contact us</a> to give.
        </p>
      ) : (
        <>
          <h3 className="font-bold text-navy-800 mb-3">Payment Method</h3>
          <div className="grid sm:grid-cols-2 gap-3 mb-6">
            {methods.map((m) => {
              const { label, Icon } = METHOD_LABELS[m];
              return (
                <button
                  key={m}
                  type="button"
                  aria-pressed={method === m}
                  onClick={() => setMethod(m)}
                  className={`inline-flex items-center justify-center gap-2 h-12 rounded-lg border text-sm font-semibold transition-colors ${
                    method === m
                      ? 'btn-navy border-navy-800'
                      : 'bg-white border-gray-300 text-navy-800 hover:border-navy-400'
                  }`}
                >
                  <Icon size={16} aria-hidden />
                  {label}
                </button>
              );
            })}
          </div>
        </>
      )}

      {error && <p className="text-sm text-red-600 mb-3">{error}</p>}

      <button
        type="submit"
        disabled={submitting || methods.length === 0 || !firstName || amount < 100}
        className="btn-gold w-full h-14 inline-flex items-center justify-center gap-2 rounded-lg text-base disabled:opacity-60"
      >
        {submitting
          ? 'Processing…'
          : `Donate ₹${amount.toLocaleString('en-IN')}`}
      </button>

      <p className="flex items-center justify-center gap-2 text-sm text-gray-500 mt-4">
        <ShieldCheck size={15} aria-hidden />
        Secure, encrypted payment processing
      </p>
    </form>
  );
}
