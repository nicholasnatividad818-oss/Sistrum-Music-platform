import { useEffect, useState } from 'react';
import { finishAmazonLogin } from '../services/amazon';

export function AmazonCallback() {
  const [error, setError] = useState('');
  const [linked, setLinked] = useState(false);

  useEffect(() => {
    let active = true;
    finishAmazonLogin().then(result => {
      if (!active) return;
      if (result.linked) setLinked(true);
      else window.location.replace('/');
    }).catch(caught => {
      if (active) setError(caught instanceof Error ? caught.message : 'Login with Amazon failed. Please try again.');
    });
    return () => { active = false; };
  }, []);

  return (
    <main className="flex min-h-screen items-center justify-center bg-neutral-950 p-4 text-white">
      <div className="w-full max-w-md rounded-3xl border border-neutral-800 bg-neutral-900 p-6">
        <h1 className="mb-4 text-2xl font-black">Login with Amazon</h1>
        {error ? (
          <>
            <p role="alert" className="mb-5 rounded-xl border border-rose-900/60 bg-rose-950/40 p-3 text-sm text-rose-200">{error}</p>
            <a href="/" className="font-bold text-[#ff5500] underline">Return to Sistrum</a>
          </>
        ) : linked ? (
          <>
            <p role="status" className="mb-5 text-sm">Amazon is now connected to your Sistrum account.</p>
            <a href="/" className="font-bold text-[#ff5500] underline">Return to Sistrum</a>
          </>
        ) : (
          <p role="status" className="text-sm text-neutral-300">Completing your Amazon sign-in…</p>
        )}
      </div>
    </main>
  );
}
