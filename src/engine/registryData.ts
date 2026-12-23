// AUTO-GENERATED from quantpro/public/data/strategies.json (export of
// CoinUp_Million_Strategies/_work/families_final.json) plus leg dicts
// transcribed verbatim from families_final.py (PAIRS via trig_mask,
// NEW via trig2). Regenerate rather than hand-editing metrics.
export interface RawFamily { name: string; legsText: string; legA: Record<string, unknown>; legB: Record<string, unknown>; cfg: { W: number; H: number; stop: number; tp: number | null; thr: number; act: number; dist: number };
 train: Record<string, number>; post: Record<string, number>; all: Record<string, number>;
 reasons: Record<string, number>; feesTotal: number; fundingTotal: number;
 firstEntry: string | null; lastExit: string | null; activeDays: number; curveEnd: number; }

export const RAW_FAMILIES: RawFamily[] = [
 {
  "name": "Twin",
  "legsText": "Rise leg: Rise broad, no conf | Fall leg: Fall stage-1",
  "legA": {
   "conf": "NONE",
   "stage": "any",
   "bucket": null,
   "delay": 0
  },
  "legB": {
   "conf": "NONE",
   "stage": "S1",
   "bucket": null,
   "delay": 0
  },
  "cfg": {
   "W": 24,
   "H": 48,
   "stop": -0.03,
   "tp": null,
   "thr": 0.45,
   "act": 0.03,
   "dist": 0.02
  },
  "train": {
   "n": 225,
   "win": 64.4,
   "pf": 1.898,
   "roi": 570.72,
   "mdd": 17.64,
   "end": 67072.37,
   "liq": 0,
   "net": 57072.37
  },
  "post": {
   "n": 177,
   "win": 54.2,
   "pf": 1.575,
   "roi": 232.08,
   "mdd": 20.06,
   "end": 33207.89,
   "liq": 0,
   "net": 23207.89
  },
  "all": {
   "n": 402,
   "win": 60.0,
   "pf": 1.637,
   "roi": 2127.33,
   "mdd": 20.06,
   "end": 222732.98,
   "liq": 0,
   "net": 212732.98
  },
  "reasons": {
   "TRAIL": 240,
   "STOP": 161,
   "TIME": 1
  },
  "feesTotal": 21794.87,
  "fundingTotal": 883.32,
  "firstEntry": "2026-05-13",
  "lastExit": "2026-12-14",
  "activeDays": 151,
  "curveEnd": 222732.98
 },
 {
  "name": "Goldi",
  "legsText": "Rise leg: Rise bucket 10-15% | Fall leg: Fall broad",
  "legA": {
   "conf": "NONE",
   "stage": "any",
   "bucket": [
    10,
    15
   ],
   "delay": 0
  },
  "legB": {
   "conf": "NONE",
   "stage": "any",
   "bucket": null,
   "delay": 0
  },
  "cfg": {
   "W": 24,
   "H": 48,
   "stop": -0.03,
   "tp": null,
   "thr": 0.45,
   "act": 0.03,
   "dist": 0.02
  },
  "train": {
   "n": 96,
   "win": 66.7,
   "pf": 2.194,
   "roi": 147.07,
   "mdd": 19.14,
   "end": 24706.89,
   "liq": 0,
   "net": 14706.89
  },
  "post": {
   "n": 73,
   "win": 52.1,
   "pf": 2.71,
   "roi": 289.46,
   "mdd": 16.29,
   "end": 38945.9,
   "liq": 0,
   "net": 28945.9
  },
  "all": {
   "n": 169,
   "win": 60.4,
   "pf": 2.593,
   "roi": 862.23,
   "mdd": 19.14,
   "end": 96223.07,
   "liq": 0,
   "net": 86223.07
  },
  "reasons": {
   "TRAIL": 102,
   "STOP": 67
  },
  "feesTotal": 3685.86,
  "fundingTotal": 33.72,
  "firstEntry": "2026-05-13",
  "lastExit": "2026-12-13",
  "activeDays": 104,
  "curveEnd": 96223.07
 },
 {
  "name": "Goldi2",
  "legsText": "Rise leg: Rise bucket 10-15% (+2h) | Fall leg: Fall stage-1",
  "legA": {
   "conf": "NONE",
   "stage": "any",
   "bucket": [
    10,
    15
   ],
   "delay": 2
  },
  "legB": {
   "conf": "NONE",
   "stage": "S1",
   "bucket": null,
   "delay": 0
  },
  "cfg": {
   "W": 24,
   "H": 48,
   "stop": -0.025,
   "tp": null,
   "thr": 0.45,
   "act": 0.03,
   "dist": 0.02
  },
  "train": {
   "n": 76,
   "win": 65.8,
   "pf": 2.419,
   "roi": 118.18,
   "mdd": 10.75,
   "end": 21818.26,
   "liq": 0,
   "net": 11818.26
  },
  "post": {
   "n": 64,
   "win": 59.4,
   "pf": 2.481,
   "roi": 146.99,
   "mdd": 7.83,
   "end": 24698.88,
   "liq": 0,
   "net": 14698.88
  },
  "all": {
   "n": 140,
   "win": 62.9,
   "pf": 2.464,
   "roi": 438.89,
   "mdd": 10.75,
   "end": 53888.57,
   "liq": 0,
   "net": 43888.57
  },
  "reasons": {
   "TRAIL": 88,
   "STOP": 52
  },
  "feesTotal": 2603.27,
  "fundingTotal": 19.14,
  "firstEntry": "2026-05-13",
  "lastExit": "2026-12-13",
  "activeDays": 93,
  "curveEnd": 53888.57
 },
 {
  "name": "Surge",
  "legsText": "Rise leg: Rise VOL-confirmed | Fall leg: Fall stage-1",
  "legA": {
   "conf": "VOL",
   "stage": "any",
   "bucket": null,
   "delay": 0
  },
  "legB": {
   "conf": "NONE",
   "stage": "S1",
   "bucket": null,
   "delay": 0
  },
  "cfg": {
   "W": 24,
   "H": 48,
   "stop": -0.03,
   "tp": null,
   "thr": 0.45,
   "act": 0.03,
   "dist": 0.02
  },
  "train": {
   "n": 125,
   "win": 68.0,
   "pf": 3.066,
   "roi": 579.43,
   "mdd": 9.49,
   "end": 67942.59,
   "liq": 0,
   "net": 57942.59
  },
  "post": {
   "n": 94,
   "win": 53.2,
   "pf": 1.477,
   "roi": 77.76,
   "mdd": 15.38,
   "end": 17775.55,
   "liq": 0,
   "net": 7775.55
  },
  "all": {
   "n": 219,
   "win": 61.6,
   "pf": 1.799,
   "roi": 1107.72,
   "mdd": 15.38,
   "end": 120772.0,
   "liq": 0,
   "net": 110772.0
  },
  "reasons": {
   "TRAIL": 134,
   "STOP": 84,
   "TIME": 1
  },
  "feesTotal": 9191.93,
  "fundingTotal": 441.28,
  "firstEntry": "2026-05-13",
  "lastExit": "2026-12-14",
  "activeDays": 112,
  "curveEnd": 120772.0
 },
 {
  "name": "Flow",
  "legsText": "Rise leg: Rise CVD-confirmed | Fall leg: Fall broad (+2h)",
  "legA": {
   "conf": "CVD",
   "stage": "any",
   "bucket": null,
   "delay": 0
  },
  "legB": {
   "conf": "NONE",
   "stage": "any",
   "bucket": null,
   "delay": 2
  },
  "cfg": {
   "W": 24,
   "H": 48,
   "stop": -0.03,
   "tp": null,
   "thr": 0.45,
   "act": 0.03,
   "dist": 0.02
  },
  "train": {
   "n": 126,
   "win": 64.3,
   "pf": 2.441,
   "roi": 457.57,
   "mdd": 15.5,
   "end": 55756.52,
   "liq": 0,
   "net": 45756.52
  },
  "post": {
   "n": 72,
   "win": 55.6,
   "pf": 1.603,
   "roi": 67.5,
   "mdd": 14.88,
   "end": 16750.12,
   "liq": 0,
   "net": 6750.12
  },
  "all": {
   "n": 198,
   "win": 61.1,
   "pf": 1.885,
   "roi": 833.93,
   "mdd": 15.5,
   "end": 93392.81,
   "liq": 0,
   "net": 83392.81
  },
  "reasons": {
   "TRAIL": 121,
   "STOP": 77
  },
  "feesTotal": 6395.94,
  "fundingTotal": 162.89,
  "firstEntry": "2026-05-13",
  "lastExit": "2026-12-14",
  "activeDays": 100,
  "curveEnd": 93392.81
 },
 {
  "name": "Fresh",
  "legsText": "Rise leg: Rise stage-1 | Fall leg: Fall stage-1",
  "legA": {
   "conf": "NONE",
   "stage": "S1",
   "bucket": null,
   "delay": 0
  },
  "legB": {
   "conf": "NONE",
   "stage": "S1",
   "bucket": null,
   "delay": 0
  },
  "cfg": {
   "W": 24,
   "H": 48,
   "stop": -0.03,
   "tp": null,
   "thr": 0.45,
   "act": 0.03,
   "dist": 0.02
  },
  "train": {
   "n": 117,
   "win": 65.0,
   "pf": 1.475,
   "roi": 89.06,
   "mdd": 22.3,
   "end": 18905.79,
   "liq": 0,
   "net": 8905.79
  },
  "post": {
   "n": 84,
   "win": 52.4,
   "pf": 1.552,
   "roi": 74.81,
   "mdd": 17.64,
   "end": 17481.36,
   "liq": 0,
   "net": 7481.36
  },
  "all": {
   "n": 201,
   "win": 59.7,
   "pf": 1.52,
   "roi": 230.5,
   "mdd": 26.67,
   "end": 33049.98,
   "liq": 0,
   "net": 23049.98
  },
  "reasons": {
   "TRAIL": 119,
   "STOP": 81,
   "TIME": 1
  },
  "feesTotal": 2996.81,
  "fundingTotal": 207.17,
  "firstEntry": "2026-05-13",
  "lastExit": "2026-12-14",
  "activeDays": 125,
  "curveEnd": 33049.98
 },
 {
  "name": "Patient",
  "legsText": "Rise leg: Rise broad (+2h) | Fall leg: Fall broad",
  "legA": {
   "conf": "NONE",
   "stage": "any",
   "bucket": null,
   "delay": 2
  },
  "legB": {
   "conf": "NONE",
   "stage": "any",
   "bucket": null,
   "delay": 0
  },
  "cfg": {
   "W": 24,
   "H": 48,
   "stop": -0.03,
   "tp": null,
   "thr": 0.45,
   "act": 0.03,
   "dist": 0.02
  },
  "train": {
   "n": 280,
   "win": 57.9,
   "pf": 1.394,
   "roi": 271.33,
   "mdd": 17.98,
   "end": 37132.87,
   "liq": 0,
   "net": 27132.87
  },
  "post": {
   "n": 218,
   "win": 59.6,
   "pf": 1.535,
   "roi": 260.29,
   "mdd": 33.22,
   "end": 36028.67,
   "liq": 0,
   "net": 26028.67
  },
  "all": {
   "n": 498,
   "win": 58.6,
   "pf": 1.496,
   "roi": 1237.85,
   "mdd": 33.22,
   "end": 133784.7,
   "liq": 0,
   "net": 123784.7
  },
  "reasons": {
   "TRAIL": 292,
   "STOP": 205,
   "TIME": 1
  },
  "feesTotal": 17596.61,
  "fundingTotal": 765.68,
  "firstEntry": "2026-05-13",
  "lastExit": "2026-12-15",
  "activeDays": 169,
  "curveEnd": 133784.7
 },
 {
  "name": "Slow",
  "legsText": "Rise leg: Rise broad | Fall leg: Fall broad (+2h)",
  "legA": {
   "conf": "NONE",
   "stage": "any",
   "bucket": null,
   "delay": 0
  },
  "legB": {
   "conf": "NONE",
   "stage": "any",
   "bucket": null,
   "delay": 2
  },
  "cfg": {
   "W": 24,
   "H": 48,
   "stop": -0.025,
   "tp": null,
   "thr": 0.45,
   "act": 0.03,
   "dist": 0.02
  },
  "train": {
   "n": 255,
   "win": 59.6,
   "pf": 2.058,
   "roi": 899.27,
   "mdd": 19.7,
   "end": 99927.14,
   "liq": 0,
   "net": 89927.14
  },
  "post": {
   "n": 188,
   "win": 49.5,
   "pf": 1.459,
   "roi": 220.47,
   "mdd": 20.53,
   "end": 32046.66,
   "liq": 0,
   "net": 22046.66
  },
  "all": {
   "n": 443,
   "win": 55.3,
   "pf": 1.549,
   "roi": 3102.33,
   "mdd": 20.53,
   "end": 320233.03,
   "liq": 0,
   "net": 310233.03
  },
  "reasons": {
   "TRAIL": 244,
   "STOP": 198,
   "TIME": 1
  },
  "feesTotal": 37655.86,
  "fundingTotal": 1382.41,
  "firstEntry": "2026-05-13",
  "lastExit": "2026-12-14",
  "activeDays": 157,
  "curveEnd": 320233.03
 },
 {
  "name": "Dip5",
  "legsText": "Rise broad | Fall bucket 5-10%",
  "legA": {
   "conf": "NONE",
   "stage": "any",
   "bucket": null,
   "delay": 0
  },
  "legB": {
   "conf": "NONE",
   "stage": "any",
   "bucket": [
    5,
    10
   ],
   "delay": 0
  },
  "cfg": {
   "W": 24,
   "H": 48,
   "stop": -0.03,
   "tp": null,
   "thr": 0.45,
   "act": 0.03,
   "dist": 0.02
  },
  "train": {
   "n": 221,
   "win": 63.3,
   "pf": 2.049,
   "roi": 675.64,
   "mdd": 25.54,
   "end": 77563.97,
   "liq": 0,
   "net": 67563.97
  },
  "post": {
   "n": 162,
   "win": 51.9,
   "pf": 1.458,
   "roi": 153.68,
   "mdd": 20.56,
   "end": 25368.06,
   "liq": 0,
   "net": 15368.06
  },
  "all": {
   "n": 383,
   "win": 58.5,
   "pf": 1.576,
   "roi": 1867.65,
   "mdd": 25.54,
   "end": 196764.6,
   "liq": 0,
   "net": 186764.6
  },
  "reasons": {
   "TRAIL": 223,
   "STOP": 159,
   "TIME": 1
  },
  "feesTotal": 20441.32,
  "fundingTotal": 988.05,
  "firstEntry": "2026-05-13",
  "lastExit": "2026-12-14",
  "activeDays": 146,
  "curveEnd": 196764.6
 },
 {
  "name": "B5",
  "legsText": "Rise bucket 5-10% | Fall broad",
  "legA": {
   "conf": "NONE",
   "stage": "any",
   "bucket": [
    5,
    10
   ],
   "delay": 0
  },
  "legB": {
   "conf": "NONE",
   "stage": "any",
   "bucket": null,
   "delay": 0
  },
  "cfg": {
   "W": 24,
   "H": 48,
   "stop": -0.03,
   "tp": null,
   "thr": 0.45,
   "act": 0.03,
   "dist": 0.02
  },
  "train": {
   "n": 189,
   "win": 61.9,
   "pf": 1.435,
   "roi": 151.09,
   "mdd": 16.96,
   "end": 25108.62,
   "liq": 0,
   "net": 15108.62
  },
  "post": {
   "n": 159,
   "win": 52.8,
   "pf": 1.417,
   "roi": 150.25,
   "mdd": 21.76,
   "end": 25024.87,
   "liq": 0,
   "net": 15024.87
  },
  "all": {
   "n": 348,
   "win": 57.8,
   "pf": 1.422,
   "roi": 528.34,
   "mdd": 21.76,
   "end": 62834.0,
   "liq": 0,
   "net": 52834.0
  },
  "reasons": {
   "TRAIL": 200,
   "STOP": 147,
   "TIME": 1
  },
  "feesTotal": 7865.81,
  "fundingTotal": 443.59,
  "firstEntry": "2026-05-13",
  "lastExit": "2026-12-14",
  "activeDays": 160,
  "curveEnd": 62834.0
 },
 {
  "name": "B10Dip",
  "legsText": "Rise bucket 10-15% | Fall bucket 5-10%",
  "legA": {
   "conf": "NONE",
   "stage": "any",
   "bucket": [
    10,
    15
   ],
   "delay": 0
  },
  "legB": {
   "conf": "NONE",
   "stage": "any",
   "bucket": [
    5,
    10
   ],
   "delay": 0
  },
  "cfg": {
   "W": 24,
   "H": 48,
   "stop": -0.03,
   "tp": null,
   "thr": 0.45,
   "act": 0.03,
   "dist": 0.02
  },
  "train": {
   "n": 76,
   "win": 72.4,
   "pf": 3.162,
   "roi": 170.73,
   "mdd": 7.67,
   "end": 27073.17,
   "liq": 0,
   "net": 17073.17
  },
  "post": {
   "n": 55,
   "win": 52.7,
   "pf": 2.603,
   "roi": 185.59,
   "mdd": 10.09,
   "end": 28559.17,
   "liq": 0,
   "net": 18559.17
  },
  "all": {
   "n": 131,
   "win": 64.1,
   "pf": 2.715,
   "roi": 673.19,
   "mdd": 10.09,
   "end": 77318.71,
   "liq": 0,
   "net": 67318.71
  },
  "reasons": {
   "TRAIL": 84,
   "STOP": 47
  },
  "feesTotal": 2819.38,
  "fundingTotal": 24.23,
  "firstEntry": "2026-05-13",
  "lastExit": "2026-12-13",
  "activeDays": 87,
  "curveEnd": 77318.71
 },
 {
  "name": "Mid",
  "legsText": "Rise stage 2-3 | Fall broad",
  "legA": {
   "conf": "NONE",
   "stage": "S23",
   "bucket": null,
   "delay": 0
  },
  "legB": {
   "conf": "NONE",
   "stage": "any",
   "bucket": null,
   "delay": 0
  },
  "cfg": {
   "W": 24,
   "H": 48,
   "stop": -0.03,
   "tp": null,
   "thr": 0.45,
   "act": 0.03,
   "dist": 0.02
  },
  "train": {
   "n": 112,
   "win": 71.4,
   "pf": 3.846,
   "roi": 551.09,
   "mdd": 12.47,
   "end": 65109.09,
   "liq": 0,
   "net": 55109.09
  },
  "post": {
   "n": 70,
   "win": 55.7,
   "pf": 2.125,
   "roi": 167.27,
   "mdd": 11.29,
   "end": 26727.31,
   "liq": 0,
   "net": 16727.31
  },
  "all": {
   "n": 182,
   "win": 65.4,
   "pf": 2.412,
   "roi": 1640.19,
   "mdd": 12.47,
   "end": 174018.92,
   "liq": 0,
   "net": 164018.92
  },
  "reasons": {
   "TRAIL": 119,
   "STOP": 63
  },
  "feesTotal": 8298.99,
  "fundingTotal": 174.34,
  "firstEntry": "2026-05-13",
  "lastExit": "2026-12-13",
  "activeDays": 97,
  "curveEnd": 174018.92
 },
 {
  "name": "MidDip",
  "legsText": "Rise stage 2-3 | Fall stage-1",
  "legA": {
   "conf": "NONE",
   "stage": "S23",
   "bucket": null,
   "delay": 0
  },
  "legB": {
   "conf": "NONE",
   "stage": "S1",
   "bucket": null,
   "delay": 0
  },
  "cfg": {
   "W": 24,
   "H": 48,
   "stop": -0.03,
   "tp": null,
   "thr": 0.45,
   "act": 0.03,
   "dist": 0.02
  },
  "train": {
   "n": 93,
   "win": 74.2,
   "pf": 4.779,
   "roi": 421.35,
   "mdd": 7.76,
   "end": 52135.1,
   "liq": 0,
   "net": 42135.1
  },
  "post": {
   "n": 61,
   "win": 57.4,
   "pf": 1.986,
   "roi": 108.36,
   "mdd": 8.9,
   "end": 20835.55,
   "liq": 0,
   "net": 10835.55
  },
  "all": {
   "n": 154,
   "win": 67.5,
   "pf": 2.441,
   "roi": 986.26,
   "mdd": 8.9,
   "end": 108626.41,
   "liq": 0,
   "net": 98626.41
  },
  "reasons": {
   "TRAIL": 104,
   "STOP": 50
  },
  "feesTotal": 5298.75,
  "fundingTotal": 136.61,
  "firstEntry": "2026-05-13",
  "lastExit": "2026-12-13",
  "activeDays": 91,
  "curveEnd": 108626.41
 },
 {
  "name": "Late",
  "legsText": "Rise stage 4+ | Fall broad",
  "legA": {
   "conf": "NONE",
   "stage": "S4P",
   "bucket": null,
   "delay": 0
  },
  "legB": {
   "conf": "NONE",
   "stage": "any",
   "bucket": null,
   "delay": 0
  },
  "cfg": {
   "W": 24,
   "H": 48,
   "stop": -0.03,
   "tp": null,
   "thr": 0.45,
   "act": 0.03,
   "dist": 0.02
  },
  "train": {
   "n": 72,
   "win": 58.3,
   "pf": 1.687,
   "roi": 75.11,
   "mdd": 13.7,
   "end": 17511.18,
   "liq": 0,
   "net": 7511.18
  },
  "post": {
   "n": 76,
   "win": 55.3,
   "pf": 1.872,
   "roi": 115.25,
   "mdd": 14.43,
   "end": 21524.64,
   "liq": 0,
   "net": 11524.64
  },
  "all": {
   "n": 148,
   "win": 56.8,
   "pf": 1.812,
   "roi": 276.92,
   "mdd": 14.43,
   "end": 37692.13,
   "liq": 0,
   "net": 27692.13
  },
  "reasons": {
   "TRAIL": 84,
   "STOP": 64
  },
  "feesTotal": 2198.18,
  "fundingTotal": 14.82,
  "firstEntry": "2026-05-13",
  "lastExit": "2026-12-12",
  "activeDays": 90,
  "curveEnd": 37692.13
 },
 {
  "name": "CvdDip",
  "legsText": "Rise CVD-confirmed | Fall stage-1",
  "legA": {
   "conf": "CVD",
   "stage": "any",
   "bucket": null,
   "delay": 0
  },
  "legB": {
   "conf": "NONE",
   "stage": "S1",
   "bucket": null,
   "delay": 0
  },
  "cfg": {
   "W": 24,
   "H": 48,
   "stop": -0.03,
   "tp": null,
   "thr": 0.45,
   "act": 0.03,
   "dist": 0.02
  },
  "train": {
   "n": 107,
   "win": 68.2,
   "pf": 2.741,
   "roi": 414.61,
   "mdd": 11.28,
   "end": 51461.15,
   "liq": 0,
   "net": 41461.15
  },
  "post": {
   "n": 76,
   "win": 56.6,
   "pf": 1.56,
   "roi": 63.79,
   "mdd": 20.43,
   "end": 16378.86,
   "liq": 0,
   "net": 6378.86
  },
  "all": {
   "n": 183,
   "win": 63.4,
   "pf": 1.901,
   "roi": 742.88,
   "mdd": 20.43,
   "end": 84287.57,
   "liq": 0,
   "net": 74287.57
  },
  "reasons": {
   "TRAIL": 116,
   "STOP": 67
  },
  "feesTotal": 5761.71,
  "fundingTotal": 131.41,
  "firstEntry": "2026-05-13",
  "lastExit": "2026-12-14",
  "activeDays": 92,
  "curveEnd": 84287.57
 },
 {
  "name": "Vol",
  "legsText": "Rise VOL-confirmed | Fall broad",
  "legA": {
   "conf": "VOL",
   "stage": "any",
   "bucket": null,
   "delay": 0
  },
  "legB": {
   "conf": "NONE",
   "stage": "any",
   "bucket": null,
   "delay": 0
  },
  "cfg": {
   "W": 24,
   "H": 48,
   "stop": -0.03,
   "tp": null,
   "thr": 0.45,
   "act": 0.03,
   "dist": 0.02
  },
  "train": {
   "n": 148,
   "win": 64.2,
   "pf": 2.82,
   "roi": 671.39,
   "mdd": 11.05,
   "end": 77139.37,
   "liq": 0,
   "net": 67139.37
  },
  "post": {
   "n": 110,
   "win": 52.7,
   "pf": 1.504,
   "roi": 94.92,
   "mdd": 17.38,
   "end": 19492.49,
   "liq": 0,
   "net": 9492.49
  },
  "all": {
   "n": 258,
   "win": 59.3,
   "pf": 1.77,
   "roi": 1403.64,
   "mdd": 17.38,
   "end": 150363.76,
   "liq": 0,
   "net": 140363.76
  },
  "reasons": {
   "TRAIL": 152,
   "STOP": 105,
   "TIME": 1
  },
  "feesTotal": 11690.94,
  "fundingTotal": 527.49,
  "firstEntry": "2026-05-13",
  "lastExit": "2026-12-14",
  "activeDays": 124,
  "curveEnd": 150363.76
 },
 {
  "name": "FreshB",
  "legsText": "Rise stage-1 | Fall broad",
  "legA": {
   "conf": "NONE",
   "stage": "S1",
   "bucket": null,
   "delay": 0
  },
  "legB": {
   "conf": "NONE",
   "stage": "any",
   "bucket": null,
   "delay": 0
  },
  "cfg": {
   "W": 24,
   "H": 48,
   "stop": -0.03,
   "tp": null,
   "thr": 0.45,
   "act": 0.03,
   "dist": 0.02
  },
  "train": {
   "n": 143,
   "win": 64.3,
   "pf": 1.521,
   "roi": 116.31,
   "mdd": 17.72,
   "end": 21631.42,
   "liq": 0,
   "net": 11631.42
  },
  "post": {
   "n": 104,
   "win": 53.8,
   "pf": 1.56,
   "roi": 94.43,
   "mdd": 19.24,
   "end": 19443.29,
   "liq": 0,
   "net": 9443.29
  },
  "all": {
   "n": 247,
   "win": 59.9,
   "pf": 1.545,
   "roi": 320.58,
   "mdd": 22.51,
   "end": 42058.46,
   "liq": 0,
   "net": 32058.46
  },
  "reasons": {
   "TRAIL": 147,
   "STOP": 99,
   "TIME": 1
  },
  "feesTotal": 4005.36,
  "fundingTotal": 285.24,
  "firstEntry": "2026-05-13",
  "lastExit": "2026-12-14",
  "activeDays": 136,
  "curveEnd": 42058.46
 },
 {
  "name": "EU",
  "legsText": "Rise EU-session (08-16 UTC) | Fall broad",
  "legA": {
   "conf": "NONE",
   "stage": "any",
   "bucket": null,
   "delay": 0,
   "session": 1
  },
  "legB": {
   "conf": "NONE",
   "stage": "any",
   "bucket": null,
   "delay": 0
  },
  "cfg": {
   "W": 24,
   "H": 48,
   "stop": -0.03,
   "tp": null,
   "thr": 0.45,
   "act": 0.03,
   "dist": 0.02
  },
  "train": {
   "n": 169,
   "win": 62.1,
   "pf": 1.54,
   "roi": 150.53,
   "mdd": 15.1,
   "end": 25053.5,
   "liq": 0,
   "net": 15053.5
  },
  "post": {
   "n": 131,
   "win": 52.7,
   "pf": 1.433,
   "roi": 94.63,
   "mdd": 22.7,
   "end": 19463.48,
   "liq": 0,
   "net": 9463.48
  },
  "all": {
   "n": 300,
   "win": 58.0,
   "pf": 1.469,
   "roi": 387.63,
   "mdd": 22.7,
   "end": 48762.88,
   "liq": 0,
   "net": 38762.88
  },
  "reasons": {
   "TRAIL": 174,
   "STOP": 126
  },
  "feesTotal": 5395.04,
  "fundingTotal": 174.52,
  "firstEntry": "2026-05-13",
  "lastExit": "2026-12-13",
  "activeDays": 134,
  "curveEnd": 48762.88
 }
];
