// Unit tests for the Binance live client (pure functions only — no network,
// no API keys). Run: npx tsx quantpro/scripts/live-test.mts
import {
  buildQuery, friendlyBinanceError, qtyForRisk, roundPrice, roundQtyDown,
  signQuery, toBinanceSymbol,
} from '../src/live/binance.ts';

let pass = 0, fail = 0;
const failed: string[] = [];
function check(name: string, cond: boolean, extra = '') {
  if (cond) { pass++; } else { fail++; failed.push(`${name} ${extra}`); }
}
function eq(name: string, got: unknown, want: unknown) {
  check(name, got === want, `(got ${JSON.stringify(got)}, want ${JSON.stringify(want)})`);
}
function near(name: string, got: number, want: number, tol = 1e-9) {
  check(name, Math.abs(got - want) <= tol, `(got ${got}, want ${want})`);
}

async function main() {
  // --- HMAC-SHA256 signing (published known-answer vector) ---
  const sig = await signQuery('key', 'The quick brown fox jumps over the lazy dog');
  eq('hmac known vector', sig, 'f7bc83f430538424b13298e6aa6fb143ef4d59a14946175997479dbc2d1a3cd8');
  const sig2 = await signQuery('key', 'The quick brown fox jumps over the lazy dog');
  eq('hmac deterministic', sig2, sig);
  check('hmac differs by message', (await signQuery('key', 'other')) !== sig);

  // --- query building ---
  eq('buildQuery order preserved', buildQuery([['b', 2], ['a', 1]]), 'b=2&a=1');
  eq('buildQuery encodes', buildQuery([['s', 'A B']]), 's=A%20B');

  // --- symbol normalization ---
  eq('sym passthrough', toBinanceSymbol('BTCUSDT'), 'BTCUSDT');
  eq('sym slash', toBinanceSymbol('BTC/USDT'), 'BTCUSDT');
  eq('sym okx swap usdt', toBinanceSymbol('BTC-USDT-SWAP'), 'BTCUSDT');
  eq('sym okx swap usdc', toBinanceSymbol('ETH-USDC-SWAP'), 'ETHUSDC');
  eq('sym bare coin', toBinanceSymbol('SOL'), 'SOLUSDT');
  eq('sym lowercase', toBinanceSymbol('dogeusdt'), 'DOGEUSDT');
  eq('sym 1000 prefix kept', toBinanceSymbol('1000BULLAUSDT'), '1000BULLAUSDT');
  eq('sym underscore', toBinanceSymbol('btc_usdt'), 'BTCUSDT');

  // --- qty flooring to LOT_SIZE step ---
  near('qty floor 3dp', roundQtyDown(0.1239, 0.001), 0.123);
  near('qty floor 2dp', roundQtyDown(1.9999, 0.01), 1.99);
  near('qty exact multiple floats', roundQtyDown(0.29, 0.01), 0.29);
  eq('qty below step -> 0', roundQtyDown(0.0009, 0.001), 0);
  near('qty integer step', roundQtyDown(100.7, 1), 100);
  eq('qty invalid -> 0', roundQtyDown(-1, 0.001), 0);
  near('qty large step 0.1', roundQtyDown(12.34, 0.1), 12.3);
  near('qty step 1e-5', roundQtyDown(1.23456789, 0.00001), 1.23456);

  // --- price tick rounding ---
  near('price tick 0.01', roundPrice(123.456, 0.01), 123.46);
  near('price tick 0.0001', roundPrice(0.123456, 0.0001), 0.1235);
  near('price tick 1', roundPrice(67000.4, 1), 67000);
  near('price tick 0.001 up', roundPrice(1.2346, 0.001), 1.235);

  // --- risk sizing ---
  near('risk qty basic', qtyForRisk(10000, 1, 100, 90), 10);
  near('risk qty short dist', qtyForRisk(10000, 1, 100, 104), 25);
  near('risk qty 0.5pct tight stop', qtyForRisk(5000, 0.5, 50, 49), 25);
  eq('risk zero balance', qtyForRisk(0, 1, 100, 90), 0);
  eq('risk zero stop dist', qtyForRisk(10000, 1, 100, 100), 0);

  // --- friendly errors ---
  check('friendly -2015 mentions key/whitelist', friendlyBinanceError(-2015, 'x').includes('whitelist'));
  check('friendly -1021 mentions clock', friendlyBinanceError(-1021, 'x').includes('clock'));
  check('friendly unknown passes through', friendlyBinanceError(-9999, 'Boom').includes('Boom'));

  console.log(`live-test: ${pass} passed, ${fail} failed`);
  if (failed.length) { for (const f of failed) console.log('  FAIL:', f); process.exit(1); }
}
void main();
