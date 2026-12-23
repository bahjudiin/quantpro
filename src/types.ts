export interface Metrics { n: number; win: number; pf: number; roi: number; mdd: number; end: number; liq: number; net: number; }
export interface FamilyCfg { W: number; H: number; stop: number; tp: number | null; thr: number; act: number; dist: number; }
export interface MonthlyRow { period: string; n: number; win: number; pf: number; net: number; liq: number; roi: number; eq_end: number; }
export interface Strategy {
  name: string; legs: string; cfg: FamilyCfg;
  train: Metrics; post: Metrics; all: Metrics;
  reasons: Record<string, number>;
  avg_win: number; avg_loss: number; fees_total: number; funding_total: number;
  largest_win: number; largest_loss: number; first_entry: string; last_exit: string;
  active_days: number; monthly: MonthlyRow[]; curve: [number, number][];
}
export interface Signal {
  id: string; family: string; symbol: string; direction: string;
  entry_t: string; entry_px: number; exit_t: string; exit_px: number;
  reason: string; stop_pct: number; hist_net_pct: number; prob: number; status: string;
}
export type Bar = [number, number, number, number, number, number]; // t,o,h,l,c,v
export interface MarketData { sample_end: string; source: string; symbols: Record<string, Bar[]>; }
