import { useEffect, useState } from 'react';
import { supabase } from '../lib/supabase';
import { startAmazonLogin } from '../services/amazon';

const BASE = 'https://images-na.ssl-images-amazon.com/images/G/01/lwa/';

export function AmazonLoginButton({ disabled = false, termsAccepted, onOpenTerms, onOpenPrivacy }: {
  disabled?: boolean;
  termsAccepted?: boolean;
  onOpenTerms: () => void;
  onOpenPrivacy: () => void;
}) {
  const [accepted, setAccepted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [pressed, setPressed] = useState(false);
  const [error, setError] = useState('');
  const [signedIn, setSignedIn] = useState(false);

  useEffect(() => {
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, session) => {
      setSignedIn(Boolean(session));
    });
    const reset = () => { setBusy(false); setPressed(false); };
    window.addEventListener('pageshow', reset);
    return () => {
      subscription.unsubscribe();
      window.removeEventListener('pageshow', reset);
    };
  }, []);

  if (signedIn) return null;

  async function start() {
    setBusy(true);
    setError('');
    try {
      await startAmazonLogin({ termsAccepted: termsAccepted === true || accepted });
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Login with Amazon failed. Please try again.');
      setBusy(false);
      setPressed(false);
    }
  }

  const suffix = pressed ? '_pressed' : '';
  return (
    <div className="mt-5 border-t border-neutral-800 pt-5">
      <p className="mb-3 text-center text-xs text-neutral-400">Login with your Amazon credentials</p>
      {termsAccepted === undefined && (
        <label className="mb-3 flex items-start gap-3 text-xs text-neutral-300">
          <input
            type="checkbox"
            checked={accepted}
            onChange={event => setAccepted(event.target.checked)}
            className="mt-0.5 accent-[#ff5500]"
          />
          <span>
            New to Sistrum? I own or control the rights to what I upload and agree to the{' '}
            <button type="button" onClick={onOpenTerms} className="text-[#ff5500] underline">Terms</button>
            {' '}and{' '}
            <button type="button" onClick={onOpenPrivacy} className="text-[#ff5500] underline">Privacy Policy</button>.
          </span>
        </label>
      )}
      <div className="flex justify-center">
        <button
          type="button"
          onClick={start}
          disabled={disabled || busy}
          aria-label="Login with Amazon"
          aria-busy={busy}
          onPointerDown={() => setPressed(true)}
          onPointerUp={() => setPressed(false)}
          onPointerLeave={() => setPressed(false)}
          onPointerCancel={() => setPressed(false)}
          className="inline-flex rounded-sm p-0 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-white disabled:cursor-wait disabled:opacity-60"
        >
          <img
            src={BASE + 'btnLWA_gold_195x46' + suffix + '.png'}
            srcSet={BASE + 'btnLWA_gold_195x46' + suffix + '.png 1x, ' + BASE + 'btnLWA_gold_390x92' + suffix + '.png 2x'}
            width={195}
            height={46}
            alt="Login with Amazon"
            referrerPolicy="no-referrer"
          />
        </button>
      </div>
      {busy && <p role="status" className="mt-2 text-center text-xs text-neutral-400">Connecting to Amazon…</p>}
      {error && <p role="alert" className="mt-3 rounded-xl border border-rose-900/60 bg-rose-950/40 p-3 text-xs text-rose-200">{error}</p>}
    </div>
  );
}
