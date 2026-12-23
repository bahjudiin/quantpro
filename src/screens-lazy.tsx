// Lazy screen entry points: the whole screens module (market lists, signal
// cards, chart detail) is split out of the initial bundle so the app shell
// paints immediately; each tab's chunk loads on first visit. The ChartRoute
// type is type-only (erased at compile time, no runtime cost).
import { lazy } from 'react';
import type { ChartRoute as ChartRouteT } from './screens';
export type ChartRoute = ChartRouteT;

const load = () => import('./screens');
export const MarketScreen = lazy(() => load().then(m => ({ default: m.MarketScreen })));
export const SignalsScreen = lazy(() => load().then(m => ({ default: m.SignalsScreen })));
export const PortfolioScreen = lazy(() => load().then(m => ({ default: m.PortfolioScreen })));
export const MoreScreen = lazy(() => load().then(m => ({ default: m.MoreScreen })));
export const ChartDetail = lazy(() => load().then(m => ({ default: m.ChartDetail })));
export const BacktestUi = lazy(() => import('./backtest/BacktestUi').then(m => ({ default: m.BacktestUi })));
export const StrategiesScreen = lazy(() => import('./strategies/StrategiesScreen').then(m => ({ default: m.StrategiesScreen })));
