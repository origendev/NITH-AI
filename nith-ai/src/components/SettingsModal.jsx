import { useState } from 'react';
import { ArrowUpRight, Check, Monitor, Moon, Settings2, Sun, Trash2, UserRound, X } from 'lucide-react';
import Modal from './Modal';
import ConfirmDialog from './ConfirmDialog';

export default function SettingsModal({
  theme,
  onTheme,
  conversationCount,
  onClearAll,
  onAboutFounder,
  onClose,
}) {
  const [confirmClear, setConfirmClear] = useState(false);

  return (
    <>
      <Modal onClose={onClose} labelledBy="settings-title" className="sm:max-w-md">
        <div className="p-5 sm:p-6">
          <header className="flex items-start justify-between">
            <div className="flex items-center gap-3">
              <span className="grid h-11 w-11 place-items-center rounded-2xl bg-fg/10">
                <Settings2 size={21} />
              </span>
              <div>
                <h2 id="settings-title" className="text-xl font-semibold tracking-tight">
                  Settings
                </h2>
                <p className="mt-0.5 text-sm text-muted">Make Nith AI feel like yours.</p>
              </div>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close settings"
              className="flex h-10 w-10 items-center justify-center rounded-full text-muted transition hover:bg-fg/10 hover:text-fg"
            >
              <X size={20} />
            </button>
          </header>

          <section className="mt-6">
            <div className="mb-3">
              <h3 className="text-sm font-semibold">Appearance</h3>
              <p className="mt-1 text-xs text-muted">Choose the theme that feels right.</p>
            </div>
            <div className="grid grid-cols-2 gap-3">
              {[
                { id: 'light', label: 'Light', icon: Sun },
                { id: 'dark', label: 'Dark', icon: Moon },
              ].map(({ id, label, icon: Icon }) => (
                <button
                  key={id}
                  type="button"
                  aria-pressed={theme === id}
                  onClick={() => onTheme(id)}
                  className={`relative flex h-16 items-center gap-3 rounded-2xl border px-4 text-sm font-medium transition ${
                    theme === id
                      ? 'border-fg/50 bg-fg/10'
                      : 'border-fg/10 hover:border-fg/25 hover:bg-fg/5'
                  }`}
                >
                  <Icon size={19} />
                  {label}
                  {theme === id && <Check size={16} className="ml-auto" aria-hidden="true" />}
                </button>
              ))}
            </div>
            <p className="mt-3 flex items-center gap-1.5 text-xs text-muted">
              <Monitor size={14} /> Saved on this device
            </p>
          </section>

          <section className="mt-6 border-t border-fg/10 pt-5">
            <h3 className="text-sm font-semibold">About us</h3>
            <p className="mt-1 text-xs text-muted">Learn about the person behind Nith AI.</p>
            <button
              type="button"
              onClick={onAboutFounder}
              className="mt-3 flex min-h-16 w-full items-center gap-3 rounded-2xl border border-fg/10 px-4 text-left transition hover:border-fg/25 hover:bg-fg/5"
            >
              <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-fg/10">
                <UserRound size={19} />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-medium">Meet the founder</span>
                <span className="mt-0.5 block text-xs text-muted">The story behind Nith AI</span>
              </span>
              <ArrowUpRight size={17} className="shrink-0 text-muted" />
            </button>
          </section>

          <section className="mt-6 border-t border-fg/10 pt-5">
            <div className="mb-3">
              <h3 className="text-sm font-semibold">Delete all chats</h3>
              <p className="mt-1 text-xs leading-5 text-muted">
                Permanently remove all {conversationCount} saved conversations from this browser.
              </p>
            </div>
            <button
              type="button"
              disabled={conversationCount === 0}
              onClick={() => setConfirmClear(true)}
              className="flex min-h-11 w-full items-center justify-center gap-2 rounded-xl border border-red-500/30 px-4 text-sm font-medium text-red-500 transition hover:bg-red-500/10 disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent"
            >
              <Trash2 size={16} />
              Delete all chats ({conversationCount})
            </button>
          </section>
        </div>
      </Modal>

      {confirmClear && (
        <ConfirmDialog
          danger
          title="Delete all chats?"
          message="Every conversation saved in this browser will be permanently deleted. This cannot be undone."
          confirmLabel="Delete all"
          onCancel={() => setConfirmClear(false)}
          onConfirm={() => {
            onClearAll();
            setConfirmClear(false);
            onClose();
          }}
        />
      )}
    </>
  );
}
