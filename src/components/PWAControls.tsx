/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState } from 'react';
import { CheckCircle2, Download, Share, Smartphone, WifiOff, X } from 'lucide-react';
import { useOnlineStatus, usePWAInstall } from '../hooks/usePWAInstall';

interface PWAInstallButtonProps {
  variant?: 'sidebar' | 'settings';
}

export const PWAInstallButton: React.FC<PWAInstallButtonProps> = ({
  variant = 'sidebar',
}) => {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  const iosModal = showIOSGuide ? (
    <div
      role="dialog"
      aria-modal="true"
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/45 backdrop-blur-[1px] p-4"
    >
      <div className="w-full max-w-sm rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-default)] p-5 shadow-xl space-y-4">
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-[var(--accent-soft)] text-[var(--accent)] flex items-center justify-center shrink-0">
              <Smartphone className="w-4 h-4" />
            </div>
            <div>
              <h3 className="text-[15px] font-bold text-[var(--text-primary)]">
                Install Fieldbase on iOS
              </h3>
              <p className="text-[12px] text-[var(--text-muted)]">Add to your Home Screen</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setShowIOSGuide(false)}
            className="p-1 rounded-lg hover:bg-[var(--bg-hover)] text-[var(--text-muted)] cursor-pointer"
            aria-label="Close install instructions"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <ol className="text-[13px] text-[var(--text-secondary)] space-y-2 leading-relaxed">
          <li className="flex items-start gap-2">
            <span className="font-mono text-[12px] font-semibold text-[var(--accent)] mt-0.5">1.</span>
            <span>
              Tap the <strong className="inline-flex items-center gap-1"><Share className="w-3.5 h-3.5 inline" /> Share</strong> button in Safari&apos;s toolbar.
            </span>
          </li>
          <li className="flex items-start gap-2">
            <span className="font-mono text-[12px] font-semibold text-[var(--accent)] mt-0.5">2.</span>
            <span>
              Scroll down and tap <strong>Add to Home Screen</strong>.
            </span>
          </li>
          <li className="flex items-start gap-2">
            <span className="font-mono text-[12px] font-semibold text-[var(--accent)] mt-0.5">3.</span>
            <span>
              Tap <strong>Add</strong> to launch Fieldbase full-screen and offline-ready.
            </span>
          </li>
        </ol>

        <button
          type="button"
          onClick={() => setShowIOSGuide(false)}
          className="w-full h-9 rounded-lg bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-[13px] font-semibold cursor-pointer"
        >
          Got it
        </button>
      </div>
    </div>
  ) : null;

  if (variant === 'settings') {
    return (
      <>
        <div className="rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-default)] p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-0.5">
            <h3 className="text-[14.5px] font-semibold text-[var(--text-primary)] flex items-center gap-2">
              <Smartphone className="w-4 h-4 text-[var(--accent)] shrink-0" />
              Install as app (PWA)
            </h3>
            <p className="text-[12.5px] text-[var(--text-muted)]">
              {isInstalled
                ? 'Fieldbase is running as an installed app with offline support.'
                : isInstallable
                ? 'Install Fieldbase on your device for full-screen launch and offline access.'
                : isIOS
                ? 'Add Fieldbase to your iPhone or iPad Home Screen from Safari.'
                : 'Works offline automatically. Use your browser menu → Install app / Add to Home Screen if prompted.'}
            </p>
          </div>
          {isInstalled ? (
            <span className="inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-[var(--success)] whitespace-nowrap shrink-0">
              <CheckCircle2 className="w-4 h-4" />
              Installed
            </span>
          ) : isInstallable ? (
            <button
              type="button"
              onClick={() => void install()}
              className="h-9 px-4 rounded-lg bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-[13px] font-semibold inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              Install App
            </button>
          ) : isIOS ? (
            <button
              type="button"
              onClick={() => setShowIOSGuide(true)}
              className="h-9 px-4 rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] hover:bg-[var(--bg-hover)] text-[var(--text-primary)] text-[13px] font-medium inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Share className="w-3.5 h-3.5" />
              Install on iOS
            </button>
          ) : (
            <span className="text-[12px] font-medium text-[var(--text-faint)] whitespace-nowrap shrink-0">
              Offline ready
            </span>
          )}
        </div>
        {iosModal}
      </>
    );
  }

  // Sidebar variant: suppress cleanly when already running in standalone mode
  if (isInstalled) return null;

  if (isInstallable) {
    return (
      <button
        type="button"
        onClick={() => void install()}
        className="w-full flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg border border-[#1d5ce0]/35 bg-[#eef4ff] hover:bg-[#e0ecff] text-[#1d5ce0] dark:border-[#4f8bff]/40 dark:bg-[#172642] dark:text-[#699cff] dark:hover:bg-[#1d3154] text-[12.5px] font-semibold transition-colors cursor-pointer"
      >
        <Download className="w-3.5 h-3.5" />
        <span>Install App</span>
      </button>
    );
  }

  if (isIOS) {
    return (
      <>
        <button
          type="button"
          onClick={() => setShowIOSGuide(true)}
          className="w-full flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg border border-[#e4e7ec] dark:border-[#232c3f] hover:bg-[#f1f3f6] dark:hover:bg-[#1b2333] text-[#344054] dark:text-[#cbd5e1] text-[12.5px] font-medium transition-colors cursor-pointer"
        >
          <Share className="w-3.5 h-3.5" />
          <span>Install on iOS</span>
        </button>
        {iosModal}
      </>
    );
  }

  return null;
};

export const OfflineIndicator: React.FC = () => {
  const isOnline = useOnlineStatus();
  if (isOnline) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed bottom-4 left-4 lg:left-auto lg:right-5 z-[65] flex items-center gap-2 rounded-lg border border-[var(--warning)]/40 bg-[var(--bg-elevated)] px-3 py-2 text-[12.5px] font-medium text-[var(--text-primary)] shadow-lg"
    >
      <WifiOff className="w-3.5 h-3.5 text-[var(--warning)] shrink-0" />
      <span>Offline mode — changes are saved locally.</span>
    </div>
  );
};
