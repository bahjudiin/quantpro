// More tab — minimal grouped settings (Apple list style). Only controls
// that do something real: appearance, alert preferences, backup export and
// a confirmed data reset. Defaults for removed surfaces (scoring weights,
// universe filters, signal gates) remain in the UI store and keep applying.
import { useEffect, useRef, useState } from 'react';
import type { AppData as AppDataT } from '../data';
import { sanitizeUiState, useUi, type ThemePref } from '../ui';
import { usePaper } from '../paper/store';
import { useLiveTrade } from '../live/store';
import { clearDiagErrors, formatDiagLog, useDiagEntries } from '../diag';
import { buildFullBackup, validateImportFile, APP_VERSION } from './backup';
import type { PaperSettings } from '../paper/types';
import { ensurePersistentStorage, isStoragePersisted, promptInstall, storageUsageText, useInstallState } from '../pwa';

type Data = AppDataT;
type Tab = 'market' | 'signals' | 'portfolio' | 'more';

function relTime(ms: number, now: number): string {
  if (!ms) return 'not recorded yet';
  const s = Math.max(0, Math.floor((now - ms) / 1000));
  if (s < 45) return 'just now';
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
}

function absDate(ms: number): string {
  return ms
    ? new Date(ms).toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })
    : '—';
}

function SwitchRow({ label, hint, checked, onChange }: { label: string; hint?: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <div className="setrow">
      <span>{label}{hint && <span className="muted small" style={{ display: 'block' }}>{hint}</span>}</span>
      <button type="button" role="switch" aria-checked={checked} aria-label={label} className="switch" onClick={() => onChange(!checked)} />
    </div>
  );
}

export function MoreScreen({ goTab: _goTab }: { data: Data; goTab?: (t: Tab) => void }) {
  const { ui, update, setTheme } = useUi();
  const paper = usePaper();
  const [armReset, setArmReset] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const installState = useInstallState();
  const lt = useLiveTrade();
  const diagEntries = useDiagEntries();
  const [nowTick, setNowTick] = useState(() => Date.now());
  useEffect(() => {
    const iv = setInterval(() => setNowTick(Date.now()), 30000);
    return () => clearInterval(iv);
  }, []);
  const [persisted, setPersisted] = useState<boolean | null>(null);
  const [usage, setUsage] = useState('');

  useEffect(() => {
    let live = true;
    void isStoragePersisted().then((v) => { if (live) setPersisted(v); });
    void storageUsageText().then((v) => { if (live) setUsage(v); });
    return () => { live = false; };
  }, []);

  const setNotif = (patch: Partial<typeof ui.notif>) => update({ notif: { ...ui.notif, ...patch } });

  const toggleBrowser = (v: boolean) => {
    setNotif({ browser: v });
    if (v) {
      try {
        if (typeof Notification !== 'undefined' && Notification.permission === 'default') {
          void Notification.requestPermission().catch(() => undefined);
        }
      } catch { /* permission API unavailable — in-app alerts still work */ }
    }
  };

  const doInstall = async () => {
    if (installState === 'installed') {
      setMsg('QuantPro is already installed on this device — open it from your home screen/app drawer.');
      return;
    }
    if (installState === 'promptable') {
      const r = await promptInstall();
      setMsg(r === 'accepted'
        ? 'Installing QuantPro…'
        : r === 'dismissed'
          ? 'Install dismissed — you can install anytime from this row.'
          : 'Install prompt unavailable in this browser — use the manual steps below.');
      return;
    }
    setMsg('Manual install: Android/Chrome — tap the ⋮ menu → "Install app" (or "Add to Home screen"). iPhone/Safari — tap Share ↑ → "Add to Home Screen".');
  };

  const doProtectStorage = async () => {
    const ok = await ensurePersistentStorage();
    setPersisted(ok);
    setUsage(await storageUsageText());
    setMsg(ok
      ? 'Storage protected: your paper account, open positions and settings survive app updates and browser restarts on this device. Always open QuantPro from this same site address.'
      : 'Your browser kept storage as best-effort (data is still saved on this device). Export a backup below before major updates or switching browsers, to be safe.');
  };

  const copyErrors = async () => {
    const text = formatDiagLog();
    try {
      await navigator.clipboard.writeText(text);
      setMsg(`Error log copied (${diagEntries.length} ${diagEntries.length === 1 ? 'entry' : 'entries'}) — paste it into a chat or issue to get help.`);
    } catch {
      try {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        const ok = document.execCommand('copy');
        ta.remove();
        setMsg(ok ? 'Error log copied.' : 'Copy was blocked by the browser — long-press the error list above to copy it manually.');
      } catch {
        setMsg('Copy failed — long-press the error list above to copy it manually.');
      }
    }
  };

  const importFileRef = useRef<HTMLInputElement | null>(null);

  const doImportFile = async (f: File | undefined) => {
    if (!f) return;
    try {
      const parsed = JSON.parse(await f.text()) as unknown;
      const result = validateImportFile(parsed);
      if (!result.ok || !result.uiRaw) {
        setMsg(`Import rejected: ${result.errors[0] ?? 'invalid file.'} Nothing was changed.`);
        return;
      }
      update(sanitizeUiState(result.uiRaw));
      if (result.paperSettingsRaw) paper.updateSettings(result.paperSettingsRaw as Partial<PaperSettings>);
      setMsg(`Import complete. ${result.summary}`);
    } catch {
      setMsg('Import failed: that file is not valid JSON exported by QuantPro. Nothing was changed.');
    }
  };

  const exportBackup = () => {
    const backup = buildFullBackup(ui, paper.state, paper.forward);
    const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'quantpro-backup.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setMsg('Backup downloaded (settings, paper account and forward records).');
  };

  const doReset = () => {
    if (!armReset) {
      setArmReset(true);
      setMsg('Tap "Reset app data" again within 4 seconds to confirm — this clears all QuantPro data saved in this browser.');
      setTimeout(() => setArmReset(false), 4000);
      return;
    }
    try {
      Object.keys(localStorage).filter(k => k.startsWith('quantpro.')).forEach(k => localStorage.removeItem(k));
    } catch { /* storage unavailable */ }
    location.reload();
  };

  const themeOpts: { v: ThemePref; label: string }[] = [
    { v: 'dark', label: 'Dark' },
    { v: 'system', label: 'Auto' },
    { v: 'light', label: 'Light' },
  ];

  return (
    <div>
      <h1 className="largetitle">More</h1>
      {msg && <p className="small" role="status" style={{ marginTop: 0 }}>{msg}</p>}

      <p className="setsect">Account</p>
      <div className="setgroup">
        <div className="setrow" style={{ gap: 12 }}>
          <span className="avatar" aria-hidden="true">{(ui.displayName.trim()[0] || 'Q').toUpperCase()}</span>
          <span className="grow">
            <b>{ui.displayName.trim() || 'QuantPro user'}</b>
            <span className="muted small" style={{ display: 'block' }}>Paper + live trading terminal</span>
          </span>
        </div>
        <div className="setrow">
          <span>Display name</span>
          <input className="search" style={{ margin: 0, width: 180, flex: 'none' }} value={ui.displayName} placeholder="QuantPro user" aria-label="Display name" onChange={e => update({ displayName: e.target.value.slice(0, 24) })} />
        </div>
      </div>

      <p className="setsect">Appearance</p>
      <div className="setgroup">
        <div className="setrow">
          <span>Theme</span>
          <span className="seg" role="tablist" aria-label="Theme" style={{ width: 216, flex: 'none' }}>
            {themeOpts.map(o => (
              <button key={o.v} role="tab" aria-selected={ui.themePref === o.v} className={ui.themePref === o.v ? 'on' : ''} onClick={() => setTheme(o.v)}>{o.label}</button>
            ))}
          </span>
        </div>
      </div>

      <p className="setsect">Alerts</p>
      <div className="setgroup">
        <SwitchRow label="Signal alerts" hint="In-app alert when a signal qualifies or triggers" checked={ui.notif.signals} onChange={v => setNotif({ signals: v })} />
        <SwitchRow label="Sound" checked={ui.notif.sound} onChange={v => setNotif({ sound: v })} />
        <SwitchRow label="Browser notifications" hint="Also post OS notifications (permission asked only when you turn this on)" checked={ui.notif.browser} onChange={toggleBrowser} />
      </div>

      <p className="setsect">Data</p>
      <div className="setgroup">
        <button type="button" className="setrow setrowbtn" onClick={() => window.dispatchEvent(new CustomEvent('qp:backtest'))}>
          <span>Backtesting lab</span><span className="sv">Replay + forward test ›</span>
        </button>
        <button type="button" className="setrow setrowbtn" onClick={doInstall} aria-label="Install app">
          <span>Install app</span><span className="sv">{installState === 'installed' ? 'Installed ✓' : installState === 'promptable' ? 'Tap to install ›' : 'Browser menu ›'}</span>
        </button>
        <button type="button" className="setrow setrowbtn" onClick={doProtectStorage} aria-label="Protect paper data storage">
          <span>Paper data protection</span><span className="sv">{persisted === null ? '…' : persisted ? 'Protected ✓' : 'Best-effort ›'}</span>
        </button>
        <button type="button" className="setrow setrowbtn" onClick={exportBackup}>
          <span>Export backup</span><span className="sv">JSON ›</span>
        </button>
        <button type="button" className="setrow setrowbtn" onClick={() => importFileRef.current?.click()} aria-label="Import backup">
          <span>Import backup</span><span className="sv">JSON ›</span>
        </button>
        <input ref={importFileRef} type="file" accept="application/json,.json" style={{ display: 'none' }} aria-label="Import backup file" onChange={e => { void doImportFile(e.target.files?.[0]); e.target.value = ''; }} />
        <button type="button" className="setrow setrowbtn" onClick={doReset} aria-label="Reset app data">
          <span style={{ color: 'var(--red)' }}>{armReset ? 'Tap again to confirm reset' : 'Reset app data'}</span><span className="sv">›</span>
        </button>
      </div>
      <p className="setfoot">App updates on this site keep your paper account and settings — they're stored in this browser, and "Paper data protection" above stops the browser deleting them. {usage ? usage + '. ' : ''}Reset clears everything (preferences, paper account, forward records, cached prices) and reloads. Export a backup first if you want to keep it.</p>

      <p className="setsect">Diagnostics</p>
      <div className="setgroup">
        <div className="setrow"><span>Exchange</span><span className="sv">{lt.status === 'connected' ? `Connected · ${lt.cfg.testnet ? 'testnet' : 'mainnet'}` : lt.status === 'error' ? 'Error — see Portfolio' : lt.cfg.apiKey ? 'Keys saved · not connected' : 'Not set up'}</span></div>
        <div className="setrow"><span>Wallet (USDT)</span><span className="sv">{lt.account ? `$${lt.account.usdtBalance.toFixed(2)} · avail $${lt.account.usdtAvailable.toFixed(2)}` : '—'}</span></div>
        <div className="setrow"><span>Settings</span><span className="sv">v{ui.meta.rev} · updated {relTime(ui.meta.updatedAtMs, nowTick)}</span></div>
        <div className="setrow"><span>Last changed</span><span className="sv">{absDate(ui.meta.updatedAtMs)}</span></div>
        <div className="setrow"><span>Storage</span><span className="sv">{persisted === null ? '…' : persisted ? 'Protected ✓' : 'Best-effort'}</span></div>
        <div className="setrow"><span>Installed</span><span className="sv">{installState === 'installed' ? 'Yes ✓' : 'No — see Install app'}</span></div>
        <div className="setrow"><span>Errors recorded</span><span className="sv">{diagEntries.length}</span></div>
      </div>
      {diagEntries.length > 0 ? (
        <div className="setgroup" style={{ padding: '10px 14px' }}>
          {diagEntries.slice(-5).map((e, i) => (
            <p key={`${e.atMs}-${i}`} className="small muted" style={{ margin: i === 0 ? 0 : '6px 0 0', wordBreak: 'break-word' }}>
              {new Date(e.atMs).toLocaleTimeString('en-GB')} · {e.source}: {e.message}
            </p>
          ))}
        </div>
      ) : (
        <p className="setfoot" style={{ marginTop: 0 }}>No errors recorded ✓</p>
      )}
      <div className="setgroup">
        <button type="button" className="setrow setrowbtn" onClick={() => { void copyErrors(); }} aria-label="Copy error log">
          <span>Copy error log</span><span className="sv">Send for help ›</span>
        </button>
        <button type="button" className="setrow setrowbtn" onClick={() => { clearDiagErrors(); setMsg('Error log cleared.'); }} aria-label="Clear error log">
          <span>Clear error log</span><span className="sv">›</span>
        </button>
      </div>
      <p className="setfoot">This tracker runs on this device only. Errors stay here until you copy or clear them — nothing is uploaded automatically.</p>

      <p className="setsect">About</p>
      <div className="setgroup">
        <div className="setrow"><span>Version</span><span className="sv">{APP_VERSION}</span></div>
        <div className="setrow"><span>Trading mode</span><span className="sv">Paper + Binance live</span></div>
        <div className="setrow"><span>Live orders</span><span className="sv">Your keys · testnet default</span></div>
      </div>
      <p className="setfoot">QuantPro is a signal terminal with simulated paper trading and optional live trading on Binance through API keys you provide yourself (testnet by default; withdrawals must stay off). Paper orders never reach an exchange. Scores are versioned heuristics, not predictions, and nothing here promises profits.</p>
    </div>
  );
}
