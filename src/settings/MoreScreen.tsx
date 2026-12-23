// More tab — minimal grouped settings (Apple list style). Only controls
// that do something real: appearance, alert preferences, backup export and
// a confirmed data reset. Defaults for removed surfaces (scoring weights,
// universe filters, signal gates) remain in the UI store and keep applying.
import { useState } from 'react';
import type { AppData as AppDataT } from '../data';
import { useUi, type ThemePref } from '../ui';
import { usePaper } from '../paper/store';
import { buildFullBackup, APP_VERSION } from './backup';

type Data = AppDataT;
type Tab = 'market' | 'signals' | 'portfolio' | 'more';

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
        <button type="button" className="setrow setrowbtn" onClick={exportBackup}>
          <span>Export backup</span><span className="sv">JSON ›</span>
        </button>
        <button type="button" className="setrow setrowbtn" onClick={doReset} aria-label="Reset app data">
          <span style={{ color: 'var(--red)' }}>{armReset ? 'Tap again to confirm reset' : 'Reset app data'}</span><span className="sv">›</span>
        </button>
      </div>
      <p className="setfoot">Reset clears everything QuantPro saved in this browser (preferences, paper account, forward records, cached prices) and reloads. Export a backup first if you want to keep it.</p>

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
