/* GTO 近似策略：翻前用位置范围表，翻后用权益 + 底池赔率 + 牌面结构给出混合频率，并估算各动作 EV */
(function (root) {
  'use strict';
  const E = root.GTOEngine, G = root.GTOGame;
  const BB = G.BB;

  // ---------- 对手范围估计 ----------
  // 根据对手在本局的动作，给 169 类起手牌一个权重
  function estimateRange(hand, seat) {
    const p = hand.players[seat];
    const acts = hand.actions.filter(a => a.seat === seat);
    const w = new Map();
    const pos = p.pos;
    const pre = acts.filter(a => a.street === 'preflop');
    const raised = pre.some(a => a.type === 'raise' || a.type === 'bet');
    const called = pre.some(a => a.type === 'call');
    const checked = pre.some(a => a.type === 'check');
    const maxRaiseLevel = Math.max(0, ...pre.filter(a => a.type === 'raise').map(a => a.raiseLevel || 1));

    for (const cls of E.ALL_CLASSES) {
      const pc = E.pctl(cls);
      let wt = 1;
      if (raised) {
        if (maxRaiseLevel >= 3) wt = pc < 0.035 ? 1 : pc < 0.06 ? 0.4 : (pc > 0.08 && pc < 0.16 && cls.endsWith('s')) ? 0.25 : 0.03;
        else if (maxRaiseLevel === 2) wt = pc < 0.06 ? 1 : pc < 0.10 ? 0.5 : (pc < 0.22 && cls.endsWith('s')) ? 0.3 : 0.04;
        else {
          const open = E.OPEN_PCT[pos] || 0.25;
          wt = pc < open ? 1 : pc < open + 0.06 ? 0.35 : 0.03;
        }
      } else if (called) {
        // 跟注：中等强度为主，去掉最强（会加注）和最弱
        const limped = pre.some(a => a.type === 'call' && a.raisesBefore === 0);
        if (limped && pos !== 'BB') wt = pc < 0.08 ? 0.3 : pc < 0.45 ? 1 : pc < 0.6 ? 0.4 : 0.08;
        else wt = pc < 0.03 ? 0.35 : pc < 0.30 ? 1 : pc < 0.42 ? 0.45 : 0.06;
      } else if (checked && pos === 'BB') {
        wt = pc < 0.10 ? 0.45 : 1; // 大盲过牌，强牌部分会加注
      }
      // 翻后动作收缩范围
      for (const a of acts) {
        if (a.street === 'preflop') continue;
        const strong = postflopMade(p.hole, a.board);
        void strong;
      }
      w.set(cls, wt);
    }
    // 翻后：按对手在该街的下注/跟注，整体上移范围（用权益无法对每个类算，改用类的相对强度近似）
    const post = acts.filter(a => a.street !== 'preflop');
    if (post.length && hand.board.length >= 3) {
      for (const cls of E.ALL_CLASSES) {
        let wt = w.get(cls);
        const combos = E.classCombos(cls).filter(c => !hand.board.includes(c[0]) && !hand.board.includes(c[1]) && c[0] !== p.hole[0] && c[1] !== p.hole[1]);
        if (!combos.length) { w.set(cls, 0); continue; }
        // 用该类别的代表组合在当前公共牌上的强度
        let best = 0;
        for (const c of combos.slice(0, 3)) {
          const v = E.evalBest(c.concat(hand.board));
          best = Math.max(best, madeScore(v, c, hand.board));
        }
        for (const a of post) {
          if (a.type === 'bet' || a.type === 'raise') wt *= 0.25 + 0.75 * best;
          else if (a.type === 'call') wt *= 0.35 + 0.65 * Math.min(1, best + 0.25);
          else if (a.type === 'check') wt *= 1.05 - 0.35 * best;
        }
        w.set(cls, wt);
      }
    }
    return E.makeRange(w);
  }

  function postflopMade(hole, board) { return 0; }

  // 0..1 的成手强度
  function madeScore(v, hole, board) {
    const cat = E.handCategory(v);
    let s = [0.12, 0.42, 0.68, 0.8, 0.9, 0.94, 0.97, 0.99, 1][cat];
    if (cat === 1) {
      // 区分顶对/中对/底对、口袋对
      const pairRank = pairRankOf(hole, board);
      const br = board.map(c => c >> 2).sort((a, b) => b - a);
      if (pairRank !== null) {
        if (pairRank >= br[0]) s = 0.55;
        else if (br.length > 1 && pairRank >= br[1]) s = 0.42;
        else s = 0.32;
        // 踢脚
        const kicker = Math.max(hole[0] >> 2, hole[1] >> 2);
        if (pairRank >= br[0] && kicker >= 10) s += 0.06;
      }
    }
    if (cat === 0) {
      if (E.hasFlushDraw(hole, board)) s += 0.22;
      if (E.hasStraightDraw(hole, board)) s += 0.16;
      const hi = Math.max(hole[0] >> 2, hole[1] >> 2);
      if (hi === 12) s += 0.05;
    }
    return Math.min(1, s);
  }
  function pairRankOf(hole, board) {
    const h0 = hole[0] >> 2, h1 = hole[1] >> 2;
    if (h0 === h1) return h0;
    if (board.some(c => (c >> 2) === h0)) return h0;
    if (board.some(c => (c >> 2) === h1)) return h1;
    return null;
  }

  // ---------- 翻前策略 ----------
  function clamp01(x) { return Math.max(0, Math.min(1, x)); }
  // 在阈值附近平滑过渡
  function smooth(pc, thr, width) { return clamp01((thr + width - pc) / (2 * width)); }

  function preflopAdvice(hand, seat) {
    const p = hand.players[seat];
    const cls = E.handClass(p.hole[0], p.hole[1]);
    const pc = E.pctl(cls);
    const lg = hand.legal();
    const pos = p.pos;
    const raises = hand.preflopRaises;
    const freq = {};
    let note = '';
    const suited = cls.endsWith('s');
    const pair = cls.length === 2;
    const aggSeat = hand.preflopAggressor;
    const aggPos = aggSeat >= 0 ? hand.players[aggSeat].pos : null;

    if (raises === 0) {
      if (lg.canCheck) {
        // 大盲面对溜入，或所有人弃牌到大盲（后者不会轮到行动）
        const thr = 0.16;
        const r = smooth(pc, thr, 0.03);
        freq.raise = r; freq.check = 1 - r;
        note = '大盲位无人加注，强牌可以加注做大底池，其余过牌看翻牌。';
      } else {
        const thr = E.OPEN_PCT[pos] || 0.2;
        const limpers = hand.players.filter(q => q.seat !== seat && !q.folded && q.committed >= BB && q.pos !== 'BB').length;
        const r = smooth(pc, thr * (limpers ? 0.85 : 1), 0.025);
        freq.raise = r; freq.fold = 1 - r;
        note = String(pos).replace('UTG1', 'UTG+1') + ' 位置的开池范围约为前 ' + Math.round(thr * 100) + '% 的起手牌' + (limpers ? '，前面有人溜入时范围略收紧并加大尺度' : '') + '。';
        if (pos === 'SB') note = '小盲位通常采用加注或弃牌，开池范围约为前 40%。';
      }
    } else if (raises === 1) {
      // 面对一次开池
      const openW = aggPos ? (E.OPEN_PCT[aggPos] || 0.25) : 0.25;
      const ip = isInPositionVs(pos, aggPos);
      let threeThr = 0.03 + openW * 0.06 + (ip ? 0.012 : 0);
      let callThr;
      if (pos === 'BB') callThr = 0.30 + openW * 0.35;
      else if (pos === 'SB') callThr = 0.10;
      else callThr = ip ? 0.12 + openW * 0.25 : 0.07 + openW * 0.1;
      // 开池后有人跟注时，跟注价格更好，防守范围放宽；多人底池里同花和连张更有价值
      const callers = hand.players.filter(q => q.seat !== seat && !q.folded && q.seat !== aggSeat && q.streetBet >= hand.currentBet && q.committed >= hand.currentBet).length;
      if (callers > 0) {
        callThr += Math.min(0.28, callers * (pos === 'BB' ? 0.10 : 0.05));
        if (pos === 'BB' && lg.toCall <= 2 * BB) callThr += 0.06;
      }
      // 同花、对子更适合跟注
      let adj = pc;
      const three = smooth(pc, threeThr, 0.012);
      // 3bet 诈唬：A5s-A2s, 同花连张，少量
      let bluff = 0;
      if ((suited && cls[0] === 'A' && '5432'.includes(cls[1])) || (suited && isConnector(cls) && pc > 0.15 && pc < 0.4)) bluff = ip ? 0.35 : 0.25;
      let r3 = Math.max(three, bluff);
      let call = 0;
      if (r3 < 1) {
        let c = smooth(adj, callThr, 0.03);
        if (pair) c = Math.max(c, pc < 0.6 ? 0.8 : 0.3);
        if (suited && pc < callThr + 0.12) c = Math.max(c, 0.6);
        if (callers > 0 && suited && isConnector(cls) && pc < 0.75) c = Math.max(c, pos === 'BB' ? 0.85 : 0.55);
        if (callers > 0 && pair) c = Math.max(c, 0.9);
        if (pos === 'BB' && callers >= 2 && suited && pc < 0.92) c = Math.max(c, 0.8);
        if (pos === 'BB' && callers >= 2 && pc < 0.80) c = Math.max(c, 0.7);
        call = c * (1 - r3);
      }
      freq.raise = r3; freq.call = call; freq.fold = Math.max(0, 1 - r3 - call);
      note = '面对 ' + (aggPos ? String(aggPos).replace('UTG1', 'UTG+1') : '对手') + ' 的开池：用最强的牌和少量同花 A、同花连张做 3bet，' + (pos === 'BB' ? '大盲有底池赔率，可以较宽地跟注' : ip ? '有位置时可以跟注一部分中等牌' : '没位置时跟注范围要窄') + (callers > 0 ? '。已经有 ' + callers + ' 人跟注，价格更好，可以多用同花牌、连张和小对子跟注' : '') + '。';
    } else if (raises === 2) {
      // 面对 3bet
      const four = smooth(pc, 0.028, 0.008);
      let bluff = (suited && cls[0] === 'A' && '5432'.includes(cls[1])) ? 0.3 : 0;
      let r4 = Math.max(four, bluff);
      let call = smooth(pc, 0.085, 0.02) * (1 - r4);
      if (pair && pc < 0.2) call = Math.max(call, 0.85 * (1 - r4));
      if (suited && (cls[0] === 'A' || isConnector(cls)) && pc < 0.25) call = Math.max(call, 0.5 * (1 - r4));
      freq.raise = r4; freq.call = call; freq.fold = Math.max(0, 1 - r4 - call);
      note = '面对 3bet：QQ+ 和 AK 以 4bet 为主，中等对子、AJ、KQ、同花连张可以跟注，其余弃牌。';
    } else {
      // 面对 4bet 或更多
      const five = smooth(pc, 0.012, 0.005);
      let call = smooth(pc, 0.03, 0.008) * (1 - five);
      if (pair && cls[0] === 'J') call = Math.max(call, 0.5);
      freq.raise = five; freq.call = call; freq.fold = Math.max(0, 1 - five - call);
      note = '面对 4bet：KK+ 继续加注或全下，QQ、AK 可以跟注，其余多数弃牌。';
    }
    normalize(freq);
    // 推荐尺度
    const size = preflopSize(hand, seat, raises);
    return { freq, size, note, cls, kind: 'preflop' };
  }

  function isConnector(cls) {
    const a = E.RANKS.indexOf(cls[0]), b = E.RANKS.indexOf(cls[1]);
    return a - b <= 2 && a !== b;
  }
  function isInPositionVs(pos, opp) {
    const order = ['SB', 'BB', 'UTG', 'UTG1', 'MP', 'HJ', 'CO', 'BTN'];
    if (!opp) return true;
    return order.indexOf(pos) > order.indexOf(opp);
  }
  function preflopSize(hand, seat, raises) {
    const p = hand.players[seat];
    const lg = hand.legal();
    let to;
    if (raises === 0) {
      const limpers = hand.players.filter(q => q.seat !== seat && !q.folded && q.committed >= BB && q.pos !== 'BB').length;
      to = (p.pos === 'SB' ? 3 : 2.5) * BB + limpers * BB;
    } else if (raises === 1) {
      const ip = ['BTN', 'CO', 'HJ'].includes(p.pos);
      to = hand.currentBet * (ip ? 3 : 4);
    } else {
      to = hand.currentBet * 2.3;
    }
    to = Math.round(to / 10) * 10;
    return Math.max(lg.minTo, Math.min(lg.maxTo, to));
  }

  function normalize(f) {
    let s = 0;
    for (const k in f) { if (f[k] < 0.005) f[k] = 0; s += f[k]; }
    if (s <= 0) { f.fold = 1; return; }
    for (const k in f) f[k] = f[k] / s;
  }

  // ---------- 翻后策略 ----------
  function postflopAdvice(hand, seat, rng) {
    const p = hand.players[seat];
    const lg = hand.legal();
    const board = hand.board;
    const opps = hand.players.filter(q => q.seat !== seat && !q.folded);
    const ranges = opps.map(q => estimateRange(hand, q.seat));
    const iters = opps.length >= 3 ? 350 : 500;
    const eq = E.equity(p.hole, board, ranges, iters, rng);
    const pot = hand.pot();
    const tex = E.boardTexture(board);
    const v = E.evalBest(p.hole.concat(board));
    const made = madeScore(v, p.hole, board);
    const fd = E.hasFlushDraw(p.hole, board), sd = E.hasStraightDraw(p.hole, board);
    const draw = fd || sd;
    const nOpp = opps.length;
    const freq = {};
    let note = '';
    let sizeFrac = tex.wet > 0.55 ? 0.7 : 0.4;
    if (board.length === 5) sizeFrac = 0.66;
    if (nOpp >= 2) sizeFrac = Math.max(sizeFrac, 0.55);

    const multiPenalty = nOpp >= 2 ? 0.06 * (nOpp - 1) : 0;

    if (lg.canCheck) {
      // 下注或过牌
      let betF = 0;
      const valueThr = 0.62 + multiPenalty;
      if (eq >= valueThr) betF = 0.55 + 0.4 * clamp01((eq - valueThr) / 0.2);
      else if (eq >= 0.5 + multiPenalty) betF = 0.2 + 0.3 * (eq - 0.5) / 0.12 * (tex.wet > 0.5 ? 1.2 : 0.7);
      else if (draw && board.length < 5) betF = fd && sd ? 0.6 : fd ? 0.45 : 0.32;
      else if (eq < 0.32) {
        // 空气牌诈唬：干燥牌面、单挑、自己是进攻方时更常诈唬
        betF = 0.18;
        if (tex.wet < 0.35) betF += 0.1;
        if (nOpp >= 2) betF -= 0.1;
        if (hand.preflopAggressor === seat) betF += 0.08;
        if (board.length === 5 && eq < 0.15) betF += 0.05;
      } else betF = 0.08;
      betF = clamp01(betF);
      if (!lg.canRaise) betF = 0;
      freq.bet = betF; freq.check = 1 - betF;
      note = eq >= valueThr ? '权益较高，属于价值下注区域。' : draw && eq < 0.5 ? '有听牌，可以作为半诈唬下注。' : eq < 0.32 ? '牌力较弱，只能用一部分组合诈唬，其余过牌。' : '中等牌力，以过牌控制底池为主。';
    } else {
      const toCall = lg.toCall;
      const potOdds = toCall / (pot + toCall);
      const betFrac = toCall / Math.max(1, pot - toCall);
      let raise = 0, call = 0, fold = 0;
      const margin = 0.03 + multiPenalty;
      const edge = eq - potOdds - multiPenalty * 0.5;
      if (eq >= 0.78 + multiPenalty && lg.canRaise) { raise = 0.7; call = 0.3; }
      else {
        // 权益和底池赔率接近时混合跟注和弃牌，差距越大越偏向一边
        call = clamp01(1 / (1 + Math.exp(-(edge - 0.015) / 0.04)));
        fold = 1 - call;
        if (lg.canRaise && eq >= 0.68 && call > 0.5) { raise = 0.28; call -= 0.28; }
        else if (lg.canRaise && draw && board.length < 5 && nOpp === 1 && edge > -0.12 && edge < 0.08) {
          raise = fd ? 0.22 : 0.12;
          fold = Math.max(0, fold - raise * 0.6);
          call = Math.max(0, 1 - fold - raise);
        }
      }
      freq.raise = raise; freq.call = call; freq.fold = fold;
      note = '需要跟注 ' + G.fmt(toCall) + '，底池赔率要求约 ' + Math.round(potOdds * 100) + '% 的权益；你对对手范围的估计权益约 ' + Math.round(eq * 100) + '%。';
      sizeFrac = 0.75;
    }
    normalize(freq);
    // 下注尺度
    const size = postflopSize(hand, seat, sizeFrac);
    // EV 估算
    const ev = {};
    const eqReal = eq;
    if (lg.canCheck) {
      ev.check = eqReal * pot * 0.95;
      const bet = Math.max(BB, size - p.streetBet);
      const fe = clamp01(0.25 + 0.25 * sizeFrac - 0.08 * (nOpp - 1) + (tex.wet < 0.35 ? 0.05 : 0));
      const calledEq = clamp01(eqReal - 0.08);
      ev.bet = fe * pot + (1 - fe) * (calledEq * (pot + 2 * bet) - bet);
      if (!lg.canRaise) delete ev.bet;
    } else {
      const toCall = lg.toCall;
      ev.fold = 0;
      ev.call = eqReal * (pot + toCall) - toCall;
      if (lg.canRaise) {
        const raiseTo = size;
        const add = raiseTo - p.streetBet;
        const fe = clamp01(0.3 - 0.08 * (nOpp - 1));
        const calledEq = clamp01(eqReal - 0.1);
        ev.raise = fe * pot + (1 - fe) * (calledEq * (pot + 2 * add - toCall) - add);
      }
    }
    return { freq, size, note, eq, ev, kind: 'postflop', made, draw };
  }

  function postflopSize(hand, seat, frac) {
    const p = hand.players[seat];
    const lg = hand.legal();
    const pot = hand.pot();
    let to;
    if (lg.canCheck) to = p.streetBet + Math.round(pot * frac);
    else to = hand.currentBet + Math.round((pot + lg.toCall) * frac);
    to = Math.round(to / 10) * 10;
    return Math.max(lg.minTo, Math.min(lg.maxTo, to));
  }

  function advise(hand, seat, rng) {
    const a = hand.street === 'preflop' ? preflopAdvice(hand, seat) : postflopAdvice(hand, seat, rng);
    // 合法动作过滤
    const lg = hand.legal();
    const map = {};
    for (const k in a.freq) {
      let kk = k;
      const openBet = lg.canCheck && hand.currentBet === 0;
      if ((k === 'bet' || k === 'raise')) kk = openBet ? 'bet' : 'raise';
      if (k === 'check' && !lg.canCheck) kk = 'call';
      if (k === 'call' && lg.canCheck) kk = 'check';
      if (k === 'fold' && lg.canCheck) kk = 'check';
      map[kk] = (map[kk] || 0) + a.freq[k];
    }
    if (!lg.canRaise) {
      const r = (map.bet || 0) + (map.raise || 0);
      if (r) {
        delete map.bet; delete map.raise;
        const k = lg.canCheck ? 'check' : 'call';
        map[k] = (map[k] || 0) + r;
      }
    }
    a.freq = map;
    // 最佳动作
    let best = null, bf = -1;
    for (const k in map) if (map[k] > bf) { bf = map[k]; best = k; }
    a.best = best;
    return a;
  }

  // 评估玩家的选择。评分以页面上显示的策略频率为主，避免频率和结论互相矛盾。
  // ctx: { street, raisesBefore, to, allIn, pot, stackBefore }
  function grade(advice, chosen, hand, seat, ctx) {
    ctx = ctx || {};
    const f = advice.freq[chosen] || 0;
    const street = ctx.street || hand.street;
    const raisesBefore = ctx.raisesBefore || 0;
    const bestF = advice.freq[advice.best] || 0;
    const potBB = Math.max(1, (ctx.pot || 0) / BB);

    let loss = 0;
    if (!(f >= 0.25 || (chosen === advice.best && f >= 0.2))) {
      const gap = Math.max(0, bestF - f);
      // 底池越大，偏离的代价越高，但单次偏离有上限
      loss = gap * Math.min(6, 0.8 + potBB * 0.18);
      if (street === 'preflop' && raisesBefore >= 1) loss *= 1.4;
      if (street === 'preflop' && raisesBefore >= 2) loss *= 1.3;
      if (f >= 0.08) loss *= 0.5;
      // 过牌、跟注这类偏保守的选择，最多算明显偏差，不按严重失误计
      const passive = chosen === 'check' || chosen === 'call';
      if (passive) loss = Math.min(loss, 1.8);
      loss = Math.min(loss, 12);
    }

    // 尺度偏差：动作类型可以，但下注大小差得太多
    let sizeNote = '';
    if ((chosen === 'bet' || chosen === 'raise') && advice.size && ctx.to && f >= 0.08) {
      const ratio = ctx.to / advice.size;
      if (ratio > 1.8 || ratio < 0.55) {
        let pen = Math.min(6, Math.abs(Math.log(ratio)) * 2.2);
        if (street === 'preflop' && ctx.allIn && ctx.to >= 20 * BB && f < 0.2) pen = Math.max(pen, Math.min(12, ctx.to / BB * 0.06));
        loss += pen;
        sizeNote = '你的尺度是 ' + G.fmt(ctx.to) + '，参考尺度约 ' + G.fmt(advice.size) + '。';
      }
    } else if ((chosen === 'bet' || chosen === 'raise') && advice.size && ctx.to) {
      const ratio = ctx.to / advice.size;
      if (ratio > 1.8 || ratio < 0.55) {
        sizeNote = '你的尺度是 ' + G.fmt(ctx.to) + '，参考尺度约 ' + G.fmt(advice.size) + '。';
        if (street === 'preflop' && ctx.allIn && ctx.to >= 20 * BB) loss += Math.min(6, ctx.to / BB * 0.04);
      }
    }

    loss = Math.round(loss * 100) / 100;
    let label;
    if (f >= 0.25 || (chosen === advice.best && f >= 0.2)) label = '符合 GTO';
    else if (f >= 0.08) label = '轻微偏差';
    else if (f >= 0.02 || chosen === 'check' || chosen === 'call' || loss < 2) label = '明显偏差';
    else label = '严重失误';
    if (sizeNote && loss >= 2 && label === '符合 GTO') label = '明显偏差';
    else if (sizeNote && loss >= 0.6 && label === '符合 GTO') label = '轻微偏差';
    if (sizeNote && loss >= 6 && label !== '严重失误' && street === 'preflop' && ctx.allIn) label = '严重失误';
    return { freq: f, loss, label, sizeNote };
  }

  root.GTOStrategy = { advise, grade, estimateRange, madeScore };
})(typeof window !== 'undefined' ? window : globalThis);
