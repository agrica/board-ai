'use client';

import { Button } from '@astryxdesign/core/Button';
import { useCallback, useSyncExternalStore } from 'react';
import { useMessages } from '@/lib/i18n/react';

/** Chromium's install prompt event (Edge, Chrome on Windows): not in the TypeScript DOM library. */
export type InstallPromptEvent = Event & { prompt(): Promise<void>; userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }> };

/**
 * The browser fires beforeinstallprompt once, as soon as the page is installable, often before React has mounted
 * this button: so the event is caught at module load and kept here, outside React. Null when the browser has no
 * such prompt (Firefox, Safari), when the app is already installed, or when this window is the installed app.
 */
let deferred: InstallPromptEvent | null = null;
const listeners = new Set<() => void>();
const changed = () => {
  for (const listener of listeners) listener();
};

function onPrompt(event: Event) {
  // Keeps the browser's own mini-infobar away: the offer is this button, shown where the user looks for it.
  event.preventDefault();
  deferred = event as InstallPromptEvent;
  changed();
}

function onInstalled() {
  deferred = null;
  changed();
}

export function captureInstallPrompt(target: Window = window): () => void {
  target.addEventListener('beforeinstallprompt', onPrompt);
  target.addEventListener('appinstalled', onInstalled);
  return () => {
    target.removeEventListener('beforeinstallprompt', onPrompt);
    target.removeEventListener('appinstalled', onInstalled);
  };
}

if (typeof window !== 'undefined') captureInstallPrompt();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Shows the browser's install dialog; the event can only be used once, whatever the answer. */
export async function promptInstall(): Promise<'accepted' | 'dismissed' | 'unavailable'> {
  const event = deferred;
  if (!event) return 'unavailable';
  deferred = null;
  changed();
  await event.prompt();
  return (await event.userChoice).outcome;
}

/** "Installer l'application": present only while the browser offers to install the board as a Windows app. */
export function InstallButton() {
  const t = useMessages().install;
  const available = useSyncExternalStore(
    subscribe,
    () => deferred !== null,
    () => false,
  );
  const install = useCallback(async () => {
    await promptInstall();
  }, []);
  if (!available) return null;
  return <Button label={t.label} tooltip={t.hint} variant="ghost" size="sm" clickAction={install} />;
}
