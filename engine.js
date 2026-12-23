/* 德州扑克 GTO 训练器 - 牌局引擎、手牌评估、GTO 近似策略
 * 可在浏览器和 Node 中运行。 */
(function (root) {
  'use strict';

  // ---------- 随机数（可设定种子，便于测试） ----------
  function mulberry32(a) {
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  const RANKS = '23456789TJQKA';
  const SUITS = 'cdhs';
  const SUIT_SYM = { c: '♣', d: '♦', h: '♥', s: '♠' };
  const RANK_LABEL = { T: '10' };

  function cardStr(c) { return RANKS[c >> 2] + SUITS[c & 3]; }
  function cardRank(c) { return c >> 2; }
  function cardSuit(c) { return c & 3; }
  function parseCard(s) {
    const r = RANKS.indexOf(s[0].toUpperCase());
    const u = SUITS.indexOf(s[1].toLowerCase());
    if (r < 0 || u < 0) throw new Error('bad card ' + s);
    return r * 4 + u;
  }

  // ---------- 5 张牌评估 ----------
  // 返回一个可比较的整数，越大越强。
  function eval5(cards) {
    const rc = new Array(13).fill(0);
    const sc = [0, 0, 0, 0];
    for (let i = 0; i < 5; i++) { rc[cards[i] >> 2]++; sc[cards[i] & 3]++; }
    const flush = sc[0] === 5 || sc[1] === 5 || sc[2] === 5 || sc[3] === 5;
    // 顺子
    let straightHigh = -1;
    let run = 0;
    for (let r = 12; r >= 0; r--) {
      if (rc[r]) { run++; if (run >= 5) { straightHigh = r + 4; break; } }
      else run = 0;
    }
    if (straightHigh < 0 && rc[12] && rc[0] && rc[1] && rc[2] && rc[3]) straightHigh = 3; // A2345
    // 按 (数量, 点数) 排序
    const groups = [];
    for (let r = 12; r >= 0; r--) if (rc[r]) groups.push([rc[r], r]);
    groups.sort((a, b) => b[0] - a[0] || b[1] - a[1]);
    let cat, tb;
    const g = groups;
    if (flush && straightHigh >= 0) { cat = 8; tb = [straightHigh]; }
    else if (g[0][0] === 4) { cat = 7; tb = [g[0][1], g[1][1]]; }
    else if (g[0][0] === 3 && g[1][0] === 2) { cat = 6; tb = [g[0][1], g[1][1]]; }
    else if (flush) { cat = 5; tb = g.map(x => x[1]); }
    else if (straightHigh >= 0) { cat = 4; tb = [straightHigh]; }
    else if (g[0][0] === 3) { cat = 3; tb = [g[0][1], g[1][1], g[2][1]]; }
    else if (g[0][0] === 2 && g[1][0] === 2) { cat = 2; tb = [g[0][1], g[1][1], g[2][1]]; }
    else if (g[0][0] === 2) { cat = 1; tb = [g[0][1], g[1][1], g[2][1], g[3][1]]; }
    else { cat = 0; tb = g.map(x => x[1]); }
    let v = cat;
    for (let i = 0; i < 5; i++) v = v * 13 + (tb[i] || 0);
    return v;
  }

  const COMBOS_7 = [];
  for (let a = 0; a < 7; a++) for (let b = a + 1; b < 7; b++) {
    const c = [];
    for (let i = 0; i < 7; i++) if (i !== a && i !== b) c.push(i);
    COMBOS_7.push(c);
  }
  const COMBOS_6 = [];
  for (let a = 0; a < 6; a++) {
    const c = [];
    for (let i = 0; i < 6; i++) if (i !== a) c.push(i);
    COMBOS_6.push(c);
  }

  const buf5 = [0, 0, 0, 0, 0];
  function evalBest(cards) {
    const n = cards.length;
    if (n === 5) return eval5(cards);
    let best = -1;
    const combos = n === 7 ? COMBOS_7 : n === 6 ? COMBOS_6 : null;
    if (!combos) throw new Error('need 5-7 cards');
    for (let k = 0; k < combos.length; k++) {
      const c = combos[k];
      for (let i = 0; i < 5; i++) buf5[i] = cards[c[i]];
      const v = eval5(buf5);
      if (v > best) best = v;
    }
    return best;
  }
  function handCategory(v) { let x = v; for (let i = 0; i < 5; i++) x = Math.floor(x / 13); return x; }
  const CAT_NAMES = ['高牌', '一对', '两对', '三条', '顺子', '同花', '葫芦', '四条', '同花顺'];

  // ---------- 起手牌分类 ----------
  function handClass(c1, c2) {
    let r1 = c1 >> 2, r2 = c2 >> 2;
    if (r1 < r2) { const t = r1; r1 = r2; r2 = t; }
    const a = RANKS[r1], b = RANKS[r2];
    if (r1 === r2) return a + b;
    return a + b + ((c1 & 3) === (c2 & 3) ? 's' : 'o');
  }
  function classCombos(cls) {
    const out = [];
    const r1 = RANKS.indexOf(cls[0]), r2 = RANKS.indexOf(cls[1]);
    if (cls.length === 2) {
      for (let s1 = 0; s1 < 4; s1++) for (let s2 = s1 + 1; s2 < 4; s2++) out.push([r1 * 4 + s1, r2 * 4 + s2]);
    } else if (cls[2] === 's') {
      for (let s = 0; s < 4; s++) out.push([r1 * 4 + s, r2 * 4 + s]);
    } else {
      for (let s1 = 0; s1 < 4; s1++) for (let s2 = 0; s2 < 4; s2++) if (s1 !== s2) out.push([r1 * 4 + s1, r2 * 4 + s2]);
    }
    return out;
  }

  // Chen 公式：用于给 169 种起手牌排序
  function chen(cls) {
    const val = r => r === 12 ? 10 : r === 11 ? 8 : r === 10 ? 7 : r === 9 ? 6 : (r + 2) / 2;
    const r1 = RANKS.indexOf(cls[0]), r2 = RANKS.indexOf(cls[1]);
    let score = val(r1);
    if (cls.length === 2) return Math.max(5, Math.ceil(score * 2));
    if (cls[2] === 's') score += 2;
    const gap = r1 - r2 - 1;
    score -= gap === 0 ? 0 : gap === 1 ? 1 : gap === 2 ? 2 : gap === 3 ? 4 : 5;
    if (gap <= 1 && r1 < 10 && !(r1 === 12)) score += 1;
    return Math.ceil(score);
  }

  const ALL_CLASSES = [];
  for (let i = 12; i >= 0; i--) for (let j = i; j >= 0; j--) {
    if (i === j) ALL_CLASSES.push(RANKS[i] + RANKS[j]);
    else { ALL_CLASSES.push(RANKS[i] + RANKS[j] + 's'); ALL_CLASSES.push(RANKS[i] + RANKS[j] + 'o'); }
  }
  // 169 类按常见翻前强度排序（强到弱）。对子和同花连张比单纯的高牌权益更有可玩性。
  const CLASS_ORDER = (
    'AA KK QQ JJ TT AKs 99 AQs AKo AJs KQs 88 ATs AQo AJo KJs 77 KQo A9s ATo QJs KTs A8s KJo QTs A7s A5s ' +
    '66 KTo A4s QJo A3s K9s A6s QTs A2s QTo 55 JTs K8s Q9s JTo K7s A9o 44 K9o J9s Q8s A8o K6s KTo ' +
    'A5o A7o 33 K5s T9s J8s A4o Q9o K4s A6o QTo A3o K8o 22 K3s Q7s T8s J9o K7o A2o K2s 98s Q6s J7s ' +
    'Q5s K6o T9o 97s 87s 76s 65s 54s Q4s J6s K5o T7s Q8o Q3s J5s K4o J8o Q2s 65s J4s T8o Q7o K3o 86s J3s ' +
    'T6s Q6o K2o J7o 75s T7o 98o J2s 96s Q5o T5s 64s J6o 87o 53s T4s Q4o 85s T3s 97o J5o Q3o ' +
    '43s 76o T2s 74s Q2o 95s 65o J4o T6o 52s 86o 63s 93s J3o 84s 54o T5o 42s 92s 75o J2o 73s 64o ' +
    'T4o 62s 83s 53o 82s 96o 43o T3o 94s 32s 85o 72s 52o 63o 74o 42o T2o 92o 32o 62o 83o 73o 82o ' +
    '95o 93o 84o 94o 72o'
  ).split(/\s+/).filter(Boolean);
  // 去重并补齐遗漏
  {
    const seen = new Set();
    const ordered = [];
    for (const c of CLASS_ORDER) if (!seen.has(c) && ALL_CLASSES.includes(c)) { seen.add(c); ordered.push(c); }
    for (const c of ALL_CLASSES) if (!seen.has(c)) ordered.push(c);
    CLASS_ORDER.length = 0;
    ordered.forEach(c => CLASS_ORDER.push(c));
  }
  // 每个类在所有组合中的累计百分位（该类结束处）
  const CLASS_PCTL = {};
  {
    let acc = 0;
    for (const cls of CLASS_ORDER) {
      const n = cls.length === 2 ? 6 : cls[2] === 's' ? 4 : 12;
      acc += n;
      CLASS_PCTL[cls] = acc / 1326;
    }
    // 用类的中点更合理
    let prev = 0;
    for (const cls of CLASS_ORDER) {
      const end = CLASS_PCTL[cls];
      CLASS_PCTL[cls] = (prev + end) / 2;
      prev = end;
    }
  }
  function pctl(cls) { return CLASS_PCTL[cls]; }

  // ---------- 位置 ----------
  const POSITIONS = ['BTN', 'SB', 'BB', 'UTG', 'UTG1', 'MP', 'HJ', 'CO'];
  const POS_CN = { BTN: '庄位 BTN', SB: '小盲 SB', BB: '大盲 BB', UTG: '枪口 UTG', UTG1: 'UTG+1', MP: '中位 MP', HJ: '劫位 HJ', CO: '关位 CO' };

  // 开池加注范围（近似 GTO，8 人桌 100bb）
  const OPEN_PCT = { UTG: 0.15, UTG1: 0.165, MP: 0.19, HJ: 0.225, CO: 0.28, BTN: 0.44, SB: 0.40, BB: 0.12 };
  function isOpenHand(cls, pos) { return pctl(cls) <= (OPEN_PCT[pos] || 0.2); }

  // ---------- 权益计算（蒙特卡洛） ----------
  function sampleFromRange(range, dead, rng) {
    // range: [{c:[a,b], w}] 或 null 表示随机
    if (!range) {
      let a, b;
      do { a = (rng() * 52) | 0; } while (dead[a]);
      do { b = (rng() * 52) | 0; } while (dead[b] || b === a);
      return [a, b];
    }
    for (let tries = 0; tries < 200; tries++) {
      let x = rng() * range.total;
      let pick = range.list[range.list.length - 1];
      for (let i = 0; i < range.list.length; i++) { x -= range.list[i].w; if (x <= 0) { pick = range.list[i]; break; } }
      if (!dead[pick.c[0]] && !dead[pick.c[1]]) return pick.c;
    }
    let a, b;
    do { a = (rng() * 52) | 0; } while (dead[a]);
    do { b = (rng() * 52) | 0; } while (dead[b] || b === a);
    return [a, b];
  }
  function makeRange(entries) {
    // entries: Map cls -> weight
    const list = [];
    let total = 0;
    for (const [cls, w] of entries) {
      if (w <= 0) continue;
      for (const c of classCombos(cls)) { list.push({ c, w }); total += w; }
    }
    return { list, total };
  }

  function equity(hole, board, oppRanges, iters, rng) {
    rng = rng || Math.random;
    const dead = new Uint8Array(52);
    dead[hole[0]] = 1; dead[hole[1]] = 1;
    board.forEach(c => dead[c] = 1);
    let win = 0;
    const nOpp = Math.max(1, oppRanges.length);
    const my = new Array(7), op = new Array(7);
    for (let it = 0; it < iters; it++) {
      const d = dead.slice();
      const full = board.slice();
      while (full.length < 5) {
        let c; do { c = (rng() * 52) | 0; } while (d[c]);
        d[c] = 1; full.push(c);
      }
      my[0] = hole[0]; my[1] = hole[1];
      for (let i = 0; i < 5; i++) my[2 + i] = full[i];
      const mine = evalBest(my);
      let beaten = false, ties = 0;
      for (let o = 0; o < nOpp; o++) {
        const oc = sampleFromRange(oppRanges[o] || null, d, rng);
        d[oc[0]] = 1; d[oc[1]] = 1;
        op[0] = oc[0]; op[1] = oc[1];
        for (let i = 0; i < 5; i++) op[2 + i] = full[i];
        const ov = evalBest(op);
        d[oc[0]] = 0; d[oc[1]] = 0;
        if (ov > mine) { beaten = true; break; }
        if (ov === mine) ties++;
      }
      if (!beaten) win += 1 / (ties + 1);
    }
    return win / iters;
  }

  // ---------- 牌面特征 ----------
  function boardTexture(board) {
    if (board.length < 3) return { wet: 0.3, paired: false, flushy: false, high: 0 };
    const ranks = board.map(c => c >> 2).sort((a, b) => b - a);
    const suits = [0, 0, 0, 0];
    board.forEach(c => suits[c & 3]++);
    const maxSuit = Math.max(...suits);
    const paired = new Set(ranks).size < ranks.length;
    const uniq = [...new Set(ranks)];
    let connected = 0;
    for (let i = 0; i < uniq.length - 1; i++) if (uniq[i] - uniq[i + 1] <= 2) connected++;
    let wet = 0.15;
    if (maxSuit >= 3) wet += 0.35; else if (maxSuit === 2) wet += 0.15;
    wet += Math.min(0.35, connected * 0.15);
    if (paired) wet -= 0.1;
    return { wet: Math.max(0, Math.min(1, wet)), paired, flushy: maxSuit >= 3, high: ranks[0] };
  }

  function hasFlushDraw(hole, board) {
    if (board.length >= 5) return false;
    const suits = [0, 0, 0, 0];
    board.forEach(c => suits[c & 3]++);
    for (let s = 0; s < 4; s++) {
      const inHole = (hole[0] & 3) === s ? 1 : 0 + ((hole[1] & 3) === s ? 1 : 0);
      if (suits[s] >= 2 && inHole >= 1 && suits[s] + inHole >= 4) return true;
    }
    return false;
  }
  function hasStraightDraw(hole, board) {
    if (board.length >= 5) return false;
    const set = new Set([...board, ...hole].map(c => c >> 2));
    if (set.has(12)) set.add(-1);
    const arr = [...set];
    for (const r of arr) {
      let cnt = 0;
      for (let k = 0; k < 5; k++) if (set.has(r + k)) cnt++;
      if (cnt === 4) {
        // 必须用到手牌
        const usesHole = hole.some(c => { const hr = c >> 2; return (hr >= r && hr <= r + 4) || (hr === 12 && r === -1); });
        if (usesHole) return true;
      }
    }
    return false;
  }

  // 成手牌强度分类，用于范围收缩
  function madeStrength(hole, board) {
    const cards = hole.concat(board);
    const v = evalBest(cards.length >= 5 ? cards : cards.concat([]));
    return v;
  }

  root.GTOEngine = {
    mulberry32, RANKS, SUITS, SUIT_SYM, RANK_LABEL, cardStr, cardRank, cardSuit, parseCard,
    eval5, evalBest, handCategory, CAT_NAMES, handClass, classCombos, chen, ALL_CLASSES, CLASS_ORDER, pctl,
    POSITIONS, POS_CN, OPEN_PCT, isOpenHand, equity, makeRange, boardTexture, hasFlushDraw, hasStraightDraw
  };
})(typeof window !== 'undefined' ? window : globalThis);
