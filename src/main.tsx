import React from 'react';
import ReactDOM from 'react-dom/client';
const App = React.lazy(() => import('./App'));
import { isSupabaseConfigured } from './lib/supabase';
import { ErrorBoundary } from './components/ErrorBoundary';
import { NRNMusicLauncher } from './components/NRNMusicLauncher';
import { SpeakeasyGate } from './components/SpeakeasyGate';
import { registerSistrumPWA } from './pwa';
import { initPosthog } from './lib/posthog';
import { captureAmazonCallback, isAmazonCallback } from './services/amazon';
import './index.css';

captureAmazonCallback();
const AmazonCallback = React.lazy(() => import('./components/AmazonCallback').then(m => ({ default: m.AmazonCallback })));

registerSistrumPWA();
initPosthog();

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ErrorBoundary>
      {isAmazonCallback() ? (
        <React.Suspense fallback={<p role="status">Completing your Amazon sign-in…</p>}>
          <AmazonCallback />
        </React.Suspense>
      ) : (
      <SpeakeasyGate>
        {!isSupabaseConfigured && (
          <p role="status" className="bg-amber-950 text-amber-100 px-4 py-2 text-sm">
            Catalog and accounts are offline until VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY are set on Vercel. Spotify and NRN tools still load.
          </p>
        )}
        <React.Suspense fallback={<p role="status">Connecting to Sistrum…</p>}>
          <App />
        </React.Suspense>
        <NRNMusicLauncher />
      </SpeakeasyGate>
      )}
    </ErrorBoundary>
  </React.StrictMode>
);
