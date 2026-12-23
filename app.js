/* 训练流程与界面 */
(function () {
  'use strict';
  const E = window.GTOEngine, G = window.GTOGame, S = window.GTOStrategy;
  const HERO = 0;
  let TOTAL = 100;
  const SAVE_KEY = 'gto-trainer-8max-v1';
  const NAMES = ['你', '对手 1', '对手 2', '对手 3', '对手 4', '对手 5', '对手 6', '对手 7'];

  const $ = id => document.getElementById(id);
  function posLabel(pos) { return String(pos || '').replace('UTG1', 'UTG+1'); }
  const LEVELS = [
    { from: 1, to: 20, name: '入门', desc: '对手偏松被动，喜欢跟注，很少诈唬' },
    { from: 21, to: 40, name: '初级', desc: '对手开始有一些攻击性，但仍会犯较多错误' },
    { from: 41, to: 60, name: '中级', desc: '对手接近常规玩家，会做 3bet 和持续下注' },
    { from: 61, to: 80, name: '高级', desc: '对手大体按策略行动，偶尔偏离' },
    { from: 81, to: 100, name: '高手', desc: '对手基本按近似 GTO 行动，包含平衡的诈唬' }
  ];
  // 难度：levelMode 为 'progress' 时随局数逐渐提高，否则固定为 levelIndex 对应的档位
  function levelOf(n) {
    if (state && state.levelMode === 'fixed') return LEVELS[state.levelIndex] || LEVELS[0];
    return LEVELS[progressIndex(n, (state && state.total) || TOTAL || 100)];
  }
  // 逐渐提高时每一局对应的难度档。局数少于 5 时从入门开始逐局连续升级，不跳档
  function progressIndex(n, total) {
    if (total < 5) return Math.min(4, Math.max(0, n - 1));
    return Math.min(4, Math.floor((n - 1) * 5 / Math.max(1, total)));
  }
  function skillOf(n) {
    if (state && state.levelMode === 'fixed') return [0.05, 0.28, 0.5, 0.75, 1][state.levelIndex] ?? 0.05;
    const total = (state && state.total) || TOTAL || 100;
    if (total < 5) return [0.05, 0.28, 0.5, 0.75, 1][progressIndex(n, total)];
    return Math.min(1, Math.max(0, (n - 1) / Math.max(1, total - 1)));
  }
  function randomRng() {
    if (window.crypto && crypto.getRandomValues) {
      return function () { const a = new Uint32Array(1); crypto.getRandomValues(a); return a[0] / 4294967296; };
    }
    return Math.random;
  }

  // ---------- 音效（浏览器本地合成，不依赖外部文件） ----------
  let audioCtx = null;
  let muted = false;
  try { muted = localStorage.getItem('gto-trainer-muted') === '1'; } catch (e) {}
  function ensureAudio() {
    try {
      audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
      if (audioCtx.state === 'suspended') audioCtx.resume();
    } catch (e) { audioCtx = null; }
    return audioCtx;
  }
  function tone(freq, dur, type, gain, delay) {
    const ac = ensureAudio();
    if (muted || !ac) return;
    const t = ac.currentTime + (delay || 0);
    const o = ac.createOscillator(), g = ac.createGain();
    o.type = type || 'sine';
    o.frequency.setValueAtTime(freq, t);
    g.gain.setValueAtTime(gain || 0.05, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g); g.connect(ac.destination);
    o.start(t); o.stop(t + dur + 0.02);
  }
  function swish(delay) {
    const ac = ensureAudio();
    if (muted || !ac) return;
    const t = ac.currentTime + (delay || 0);
    const len = Math.floor(ac.sampleRate * 0.07);
    const buf = ac.createBuffer(1, len, ac.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len);
    const src = ac.createBufferSource(); src.buffer = buf;
    const f = ac.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = 2400;
    const g = ac.createGain(); g.gain.value = 0.12;
    src.connect(f); f.connect(g); g.connect(ac.destination);
    src.start(t);
  }
  const sfx = {
    deal() { for (let i = 0; i < 4; i++) swish(i * 0.06); },
    board(n) { for (let i = 0; i < n; i++) swish(i * 0.07); },
    fold() { tone(180, 0.12, 'triangle', 0.06); },
    check() { tone(520, 0.05, 'square', 0.035); setTimeout(() => tone(420, 0.05, 'square', 0.03), 70); },
    chips() { tone(1400, 0.04, 'square', 0.03); tone(1900, 0.05, 'square', 0.025, 0.05); },
    win() { tone(660, 0.12, 'sine', 0.06); tone(880, 0.18, 'sine', 0.06, 0.12); },
    lose() { tone(330, 0.16, 'sine', 0.05); tone(247, 0.22, 'sine', 0.05, 0.15); }
  };
  function syncSoundButton() { const b = $('btnSound'); if (b) b.textContent = muted ? '音效：关' : '音效：开'; }

  let state = null; // 训练进度
  let hand = null;
  let rng = Math.random;
  let decisions = [];
  let busy = false;
  let timer = null;
  let lastBoardLen = 0;

  function newState(opts) {
    opts = opts || {};
    const total = Math.max(1, Math.min(500, Math.round(opts.total || 100)));
    return {
      handNo: 1, button: Math.floor(Math.random() * 8), seed: (Math.random() * 1e9) | 0, history: [], finished: false,
      total, levelMode: opts.levelMode || 'progress', levelIndex: opts.levelIndex || 0
    };
  }
  function save() { try { localStorage.setItem(SAVE_KEY, JSON.stringify(state)); } catch (e) {} }
  function load() { try { const s = localStorage.getItem(SAVE_KEY); return s ? JSON.parse(s) : null; } catch (e) { return null; } }

  // ---------- 牌面渲染 ----------
  function cardEl(c, small) {
    const d = document.createElement('span');
    const suit = c & 3;
    d.className = 'card' + (small ? ' small' : '') + (suit === 1 || suit === 2 ? ' red' : '');
    const r = E.RANKS[c >> 2];
    d.innerHTML = '<span>' + (r === 'T' ? '10' : r) + '</span><span class="s">' + E.SUIT_SYM[E.SUITS[suit]] + '</span>';
    return d;
  }
  function backEl(small) { const d = document.createElement('span'); d.className = 'card back' + (small ? ' small' : ''); return d; }

  const SEAT_POS = [
    [50, 90], [16, 76], [5, 42], [18, 10], [50, 5], [82, 10], [95, 42], [84, 76]
  ];

  function renderTable() {
    const table = $('table');
    table.querySelectorAll('.seat').forEach(e => e.remove());
    if (!hand) return;
    for (let i = 0; i < 8; i++) {
      const p = hand.players[i];
      const el = document.createElement('div');
      el.className = 'seat seat-' + i + (i === HERO ? ' hero' : '') + (p.folded ? ' folded' : '') + (!hand.done && hand.toAct === i ? ' acting' : '');
      el.style.left = SEAT_POS[i][0] + '%';
      el.style.top = SEAT_POS[i][1] + '%';
      const posName = posLabel(p.pos);
      el.innerHTML = '<div class="name">' + NAMES[i] + '</div><div class="pos">' + posName + '</div>' +
        '<div class="stack">' + G.fmt(p.stack) + '</div><div class="last">' + (p.lastAction || '') + (p.streetBet ? ' · 已下 ' + G.fmt(p.streetBet) : '') + '</div>';
      if (hand.button === i) { const dl = document.createElement('div'); dl.className = 'dealer'; dl.textContent = 'D'; el.appendChild(dl); }
      const cards = document.createElement('div'); cards.className = 'cards';
      const reveal = i === HERO || (hand.done && hand.result && hand.result.showdown && !p.folded);
      if (p.hole.length) {
        if (reveal) p.hole.forEach(c => cards.appendChild(cardEl(c, true)));
        else if (!p.folded) { cards.appendChild(backEl(true)); cards.appendChild(backEl(true)); }
      }
      el.appendChild(cards);
      table.appendChild(el);
    }
    $('pot').textContent = '底池 ' + G.fmt(hand.pot());
    const b = $('board'); b.innerHTML = '';
    hand.board.forEach(c => b.appendChild(cardEl(c, false)));
    if (hand.board.length > lastBoardLen) { sfx.board(hand.board.length - lastBoardLen); lastBoardLen = hand.board.length; }
    const names = { preflop: '翻前', flop: '翻牌', turn: '转牌', river: '河牌', done: '本局结束' };
    $('streetLabel').textContent = names[hand.street] || '';
  }

  function logLine(text) {
    const d = document.createElement('div');
    d.textContent = text;
    $('log').appendChild(d);
    $('log').scrollTop = $('log').scrollHeight;
  }

  function renderMeta() {
    const lv = levelOf(state.handNo);
    const losses = state.history.reduce((s, h) => s + h.loss, 0);
    TOTAL = state.total || 100;
    $('meta').textContent = '第 ' + Math.min(state.handNo, TOTAL) + ' / ' + TOTAL + ' 局 · 难度：' + lv.name + (state.levelMode === 'fixed' ? '（固定）' : '') + ' · ' + lv.desc +
      ' · 累计偏离 ' + losses.toFixed(1) + ' bb';
  }

  // ---------- 对手 ----------
  function sampleFreq(freq, r) {
    let x = r;
    let last = null;
    for (const k of ['fold', 'check', 'call', 'bet', 'raise']) {
      if (freq[k] === undefined) continue;
      last = k;
      x -= freq[k];
      if (x <= 0) return k;
    }
    return last;
  }

  function opponentAction(seat) {
    const skill = skillOf(state.handNo);
    const lg = hand.legal();
    const p = hand.players[seat];
    const adv = S.advise(hand, seat, rng);
    let type;
    if (rng() < skill) {
      type = sampleFreq(adv.freq, rng());
    } else {
      // 弱对手：翻前范围更宽、更爱跟注；翻后跟注过多、诈唬不足
      const cls = E.handClass(p.hole[0], p.hole[1]);
      const pc = E.pctl(cls);
      if (hand.street === 'preflop') {
        if (hand.preflopRaises === 0) {
          if (lg.canCheck) type = pc < 0.15 ? 'raise' : 'check';
          else if (pc < (E.OPEN_PCT[p.pos] || 0.2) * 0.9) type = 'raise';
          else if (pc < 0.55) type = rng() < 0.7 ? 'call' : 'fold';
          else type = 'fold';
        } else {
          if (pc < 0.04) type = 'raise';
          else if (pc < 0.45) type = 'call';
          else type = rng() < 0.5 ? 'fold' : 'call';
        }
      } else {
        const eq = adv.eq;
        if (lg.canCheck) {
          if (eq > 0.62) type = lg.canRaise ? 'bet' : 'check';
          else if (eq > 0.45) type = lg.canRaise && rng() < 0.3 ? 'bet' : 'check';
          else type = 'check';
        } else {
          if (eq > 0.75 && lg.canRaise && rng() < 0.5) type = 'raise';
          else if (eq > 0.3) type = 'call';
          else type = rng() < 0.35 ? 'call' : 'fold';
        }
      }
      // 随着技能提高，弱打法里混入一部分策略打法
      if (rng() < skill * 0.5) type = sampleFreq(adv.freq, rng());
    }
    if (!type) type = lg.canCheck ? 'check' : 'fold';
    if ((type === 'bet' || type === 'raise') && !lg.canRaise) type = lg.canCheck ? 'check' : 'call';
    if (type === 'check' && !lg.canCheck) type = 'call';
    if (type === 'call' && lg.canCheck) type = 'check';
    if (type === 'fold' && lg.canCheck) type = 'check';
    let to = adv.size;
    if (skill < 0.5 && (type === 'bet' || type === 'raise')) {
      // 弱对手尺度不标准
      const mult = 0.7 + rng() * 0.8;
      to = Math.round(to * mult);
    }
    return { type, to };
  }

  // ---------- 流程 ----------
  function startHand() {
    decisions = [];
    $('log').innerHTML = '';
    rng = randomRng();
    sfx.deal();
    lastBoardLen = 0;
    hand = new G.Hand({ button: state.button, rng, handNo: state.handNo });
    hand.startStacks = hand.players.map(p => p.stack + p.committed);
    logLine('—— 第 ' + state.handNo + ' 局 · 难度 ' + levelOf(state.handNo).name + ' ——');
    renderMeta();
    renderTable();
    step();
  }

  function step() {
    renderTable();
    if (hand.done) { onHandDone(); return; }
    if (hand.toAct === HERO) { showHeroControls(); return; }
    $('controls').innerHTML = '<span class="hint">等待其他玩家行动…</span>';
    busy = true;
    const heroOut = hand.players[HERO].folded;
    timer = setTimeout(() => {
      const seat = hand.toAct;
      const act = opponentAction(seat);
      const rec = hand.apply(act);
      logLine(NAMES[seat] + '（' + posLabel(hand.players[seat].pos) + '）' + (rec.text || rec.type));
      if (rec.type === 'fold') sfx.fold();
      else if (rec.type === 'check') sfx.check();
      else sfx.chips();
      busy = false;
      step();
    }, heroOut ? 60 : 450);
  }

  function describe(rec) {
    const p = hand.players[rec.seat];
    return ' ' + (p.lastAction || rec.type);
  }

  function showHeroControls() {
    const lg = hand.legal();
    const p = hand.players[HERO];
    const c = $('controls');
    c.innerHTML = '';
    const hint = document.createElement('span');
    hint.className = 'hint';
    hint.textContent = '轮到你（' + posLabel(p.pos) + '）' + (lg.toCall > 0 ? '，需要跟注 ' + G.fmt(lg.toCall) : '，可以过牌');
    c.appendChild(hint);
    if (lg.toCall > 0) c.appendChild(btn('弃牌', 'fold', () => heroAct({ type: 'fold' })));
    if (lg.canCheck) c.appendChild(btn('过牌', 'call', () => heroAct({ type: 'check' })));
    else c.appendChild(btn('跟注 ' + G.fmt(lg.toCall), 'call', () => heroAct({ type: 'call' })));
    if (lg.canRaise) {
      const isBet = lg.canCheck && hand.currentBet === 0;
      const sizes = document.createElement('div');
      sizes.className = 'sizes';
      const pot = hand.pot();
      const options = [];
      if (hand.street === 'preflop') {
        if (hand.preflopRaises === 0) options.push(['2.5bb', 250], ['3bb', 300]);
        else options.push(['3 倍', hand.currentBet * 3], ['4 倍', hand.currentBet * 4]);
      } else if (isBet) {
        options.push(['1/3 池', Math.round(pot / 3)], ['1/2 池', Math.round(pot / 2)], ['2/3 池', Math.round(pot * 2 / 3)], ['满池', pot]);
      } else {
        const base = hand.currentBet;
        options.push(['2.5 倍', Math.round(base * 2.5)], ['3 倍', base * 3]);
        options.push(['满池', hand.currentBet + pot + lg.toCall]);
      }
      const seenTo = new Set();
      let addedAllIn = false;
      options.forEach(([label, to]) => {
        const t = Math.max(lg.minTo, Math.min(lg.maxTo, Math.round(to)));
        if (seenTo.has(t)) return;
        seenTo.add(t);
        const allInSize = t >= lg.maxTo;
        if (allInSize) { addedAllIn = true; label = '全下'; }
        sizes.appendChild(btn(label + ' (' + G.fmt(t) + ')', 'raise', () => heroAct({ type: isBet ? 'bet' : 'raise', to: t })));
      });
      const slider = document.createElement('input');
      slider.type = 'range';
      slider.min = lg.minTo; slider.max = lg.maxTo; slider.step = 10;
      slider.value = Math.max(lg.minTo, Math.min(lg.maxTo, options.length ? Math.round(options[0][1]) : lg.minTo));
      const out = document.createElement('span');
      out.textContent = G.fmt(+slider.value);
      slider.oninput = () => { out.textContent = G.fmt(+slider.value); };
      const go = btn(isBet ? '下注' : '加注', 'raise', () => heroAct({ type: isBet ? 'bet' : 'raise', to: +slider.value }));
      sizes.appendChild(slider); sizes.appendChild(out); sizes.appendChild(go);
      if (!addedAllIn && lg.maxTo > hand.currentBet) sizes.appendChild(btn('全下 ' + G.fmt(lg.maxTo), 'raise', () => heroAct({ type: isBet ? 'bet' : 'raise', to: lg.maxTo })));
      c.appendChild(sizes);
    }
  }
  function btn(label, cls, fn) { const b = document.createElement('button'); b.textContent = label; if (cls) b.className = cls; b.onclick = fn; return b; }

  function heroAct(action) {
    if (busy || !hand || hand.done || hand.toAct !== HERO) return;
    const adv = S.advise(hand, HERO, rng);
    const before = {
      street: hand.street, board: hand.board.slice(), pos: hand.players[HERO].pos,
      hole: hand.players[HERO].hole.slice(), pot: hand.pot(), toCall: hand.legal().toCall,
      raisesBefore: hand.street === 'preflop' ? hand.preflopRaises : hand.raises
    };
    const rec = hand.apply(action);
    let chosen = rec.type;
    const g = S.grade(adv, chosen, hand, HERO, { street: before.street, raisesBefore: before.raisesBefore, to: rec.to, allIn: rec.allIn, pot: before.pot });
    decisions.push({ before, chosen, to: rec.to, adv: serializeAdv(adv), grade: g, actionText: rec.text });
    logLine('你（' + posLabel(before.pos) + '）' + (rec.text || chosen));
    if (chosen === 'fold') sfx.fold();
    else if (chosen === 'check') sfx.check();
    else sfx.chips();
    step();
  }
  function serializeAdv(a) {
    return { freq: a.freq, best: a.best, note: a.note, eq: a.eq, size: a.size, ev: a.ev };
  }

  const ACT_CN = { fold: '弃牌', check: '过牌', call: '跟注', bet: '下注', raise: '加注' };
  const STREET_CN = { preflop: '翻前', flop: '翻牌', turn: '转牌', river: '河牌' };

  function onHandDone() {
    const hero = hand.players[HERO];
    const net = hero.stack - 10000;
    const loss = decisions.reduce((s, d) => s + d.grade.loss, 0);
    const record = {
      handNo: state.handNo, level: levelOf(state.handNo).name, net, loss: Math.round(loss * 100) / 100,
      decisions: decisions.length,
      mistakes: decisions.filter(d => d.grade.label === '明显偏差' || d.grade.label === '严重失误').length
    };
    state.history = state.history.filter(h => h.handNo !== state.handNo);
    state.history.push(record);
    save();
    renderMeta();
    if (net > 0) sfx.win(); else if (net < 0) sfx.lose();
    showReview(record);
  }

  function cardsHtml(cards) {
    return cards.map(c => {
      const suit = c & 3; const r = E.RANKS[c >> 2];
      const red = suit === 1 || suit === 2;
      return '<span class="card small' + (red ? ' red' : '') + '"><span>' + (r === 'T' ? '10' : r) + '</span><span class="s">' + E.SUIT_SYM[E.SUITS[suit]] + '</span></span>';
    }).join('');
  }

  function showReview(record) {
    const card = $('modalCard');
    const hero = hand.players[HERO];
    let html = '<h2>第 ' + record.handNo + ' 局复盘 · ' + record.level + '</h2>';
    html += '<div class="summary">';
    html += '<div class="chip">你的手牌 ' + cardsHtml(hero.hole) + '</div>';
    html += '<div class="chip">公共牌 ' + (hand.board.length ? cardsHtml(hand.board) : '无') + '</div>';
    html += '<div class="chip">本局输赢 <b>' + (record.net >= 0 ? '+' : '') + (record.net / 100).toFixed(1) + ' bb</b></div>';
    html += '<div class="chip">策略偏离合计 <b>' + record.loss.toFixed(2) + ' bb</b></div>';
    html += '</div>';
    if (hand.result.showdown) {
      html += '<div class="showdown">';
      hand.players.forEach(p => {
        if (p.folded) return;
        const v = hand.result.strength[p.seat];
        const won = hand.result.won[p.seat];
        html += '<div class="pl"><span>' + NAMES[p.seat] + ' ' + posLabel(p.pos) + '</span>' + cardsHtml(p.hole) + '<span>' + E.CAT_NAMES[E.handCategory(v)] + (won ? ' · 赢得 ' + G.fmt(won) : '') + '</span></div>';
      });
      html += '</div>';
    } else {
      const w = hand.result.winners[0];
      html += '<p class="note">其他人都弃牌，' + NAMES[w] + ' 赢得底池。</p>';
    }

    if (!decisions.length) html += '<p>这一局你没有需要做决定的时刻。</p>';
    decisions.forEach((d, i) => {
      const tagCls = d.grade.label === '符合 GTO' ? 'ok' : d.grade.label === '轻微偏差' ? 'minor' : d.grade.label === '明显偏差' ? 'bad' : 'severe';
      html += '<div class="decision"><div class="head"><div><b>' + (i + 1) + '. ' + STREET_CN[d.before.street] + '</b> · ' + posLabel(d.before.pos) +
        ' · 底池 ' + G.fmt(d.before.pot) + '<br>你的选择：<b>' + (d.actionText || ACT_CN[d.chosen]) + '</b></div>' +
        '<div><span class="tag ' + tagCls + '">' + d.grade.label + '</span> 偏离 ' + d.grade.loss.toFixed(2) + ' bb</div></div>';
      if (d.before.board.length) html += '<div style="margin-top:6px">' + cardsHtml(d.before.board) + '</div>';
      html += '<div class="bars">';
      ['fold', 'check', 'call', 'bet', 'raise'].forEach(k => {
        if (d.adv.freq[k] === undefined && k !== d.chosen) return;
        const pct = Math.round((d.adv.freq[k] || 0) * 100);
        html += '<div class="bar' + (k === d.chosen ? ' chosen' : '') + '"><span>' + ACT_CN[k] + (k === d.chosen ? ' ◀' : '') + '</span><div class="track"><div class="fill" style="width:' + pct + '%"></div></div><span>' + pct + '%</span></div>';
      });
      html += '</div>';
      let note = d.adv.note || '';
      if (d.adv.size && (d.adv.freq.bet > 0.05 || d.adv.freq.raise > 0.05)) note += ' 参考尺度约 ' + G.fmt(d.adv.size) + '。';
      if (d.grade.sizeNote) note += ' ' + d.grade.sizeNote;
      note += ' 金色是你的选择。';
      html += '<div class="note">' + note + '</div></div>';
    });
    TOTAL = state.total || 100;
    const last = state.handNo >= TOTAL;
    html += '<div class="modal-actions">' + (last ? '<button class="primary" id="mNext">查看总结</button>' : '<button class="primary" id="mNext">下一局</button>') + '</div>';
    card.innerHTML = html;
    $('modal').classList.remove('hidden');
    $('mNext').onclick = () => {
      $('modal').classList.add('hidden');
      if (last) { state.finished = true; save(); showSummary(); return; }
      state.handNo++;
      state.button = (state.button + 1) % 8;
      save();
      startHand();
    };
  }

  function showSummary() {
    const hs = state.history;
    const card = $('modalCard');
    const totalLoss = hs.reduce((s, h) => s + h.loss, 0);
    const totalNet = hs.reduce((s, h) => s + h.net, 0);
    const dec = hs.reduce((s, h) => s + h.decisions, 0);
    TOTAL = state.total || 100;
    let html = '<h2>' + (state.finished ? '训练总结' : '训练总览') + '</h2>';
    html += '<div class="summary"><div class="chip">已完成 <b>' + hs.length + '</b> 局</div><div class="chip">决策次数 <b>' + dec + '</b></div>' +
      '<div class="chip">累计策略偏离 <b>' + totalLoss.toFixed(1) + ' bb</b></div><div class="chip">每次决策平均偏离 <b>' + (dec ? (totalLoss / dec).toFixed(2) : '0') + ' bb</b></div>' +
      '<div class="chip">累计输赢 <b>' + (totalNet >= 0 ? '+' : '') + (totalNet / 100).toFixed(1) + ' bb</b></div></div>';
        const rows = [];
    html += '<table class="stats"><tr><th>难度</th><th>局数</th><th>决策</th><th>平均每局偏离</th><th>明显偏差及以上</th><th>输赢</th></tr>';
    LEVELS.forEach(l => {
      const part = hs.filter(h => h.level === l.name);
      if (!part.length) return;
      const loss = part.reduce((s, h) => s + h.loss, 0);
      const d = part.reduce((s, h) => s + h.decisions, 0);
      const m = part.reduce((s, h) => s + h.mistakes, 0);
      const net = part.reduce((s, h) => s + h.net, 0);
      html += '<tr><td>' + l.name + '</td><td>' + part.length + '</td><td>' + d + '</td><td>' + (loss / part.length).toFixed(2) + ' bb</td><td>' + m + '</td><td>' + (net / 100).toFixed(1) + ' bb</td></tr>';
      rows.push('<div class="stat-card"><b>' + l.name + '</b>' +
        '<span>局数 ' + part.length + '</span><span>决策 ' + d + '</span>' +
        '<span>平均每局偏离 ' + (loss / part.length).toFixed(2) + ' bb</span>' +
        '<span>明显偏差及以上 ' + m + '</span>' +
        '<span>输赢 ' + (net / 100).toFixed(1) + ' bb</span></div>');
    });
    html += '</table>';
    html += '<div class="stats-cards">' + rows.join('') + '</div>';
    html += '<p class="note">偏离值是你的选择与近似 GTO 策略相比的估计损失，单位为大盲。混合策略中频率不低的动作不会被重罚。输赢受运气影响很大，判断水平更应看偏离值。</p>';
    html += '<div class="modal-actions"><button class="ghost" id="mClose">关闭</button>' + (state.finished ? '<button class="primary" id="mAgain">再来一次</button>' : '') + '</div>';
    card.innerHTML = html;
    $('modal').classList.remove('hidden');
    $('mClose').onclick = () => $('modal').classList.add('hidden');
    if ($('mAgain')) $('mAgain').onclick = () => { $('modal').classList.add('hidden'); backToStart(); };
  }

  // ---------- 启动 ----------
  $('btnStart').onclick = () => { ensureAudio(); state = newState(readSetup()); save(); showGame(); syncLevelSelect(); startHand(); };
  $('btnContinue').onclick = () => { ensureAudio(); state = load() || newState(); if (!state.total) state.total = 100; TOTAL = state.total; showGame(); syncLevelSelect(); if (state.finished) { startHandView(); showSummary(); } else startHand(); };
  $('btnReset').onclick = () => {
    if (!confirm('确定结束当前训练并重新选择局数和难度吗？当前进度会被清除。')) return;
    backToStart();
  };
  $('btnSound').onclick = () => {
    muted = !muted;
    try { localStorage.setItem('gto-trainer-muted', muted ? '1' : '0'); } catch (e) {}
    syncSoundButton();
    if (!muted) { ensureAudio(); sfx.chips(); }
  };
  $('btnStats').onclick = () => { if (state) showSummary(); };

  let setup = { total: 100, levelMode: 'progress', levelIndex: 0 };
  function readSetup() {
    const n = parseInt($('countInput').value, 10);
    setup.total = isFinite(n) ? Math.max(1, Math.min(500, n)) : 100;
    $('countInput').value = setup.total;
    return setup;
  }
  function renderPreview() {
    const box = $('levelPreview');
    if (!box) return;
    const total = setup.total;
    // 预览范围按实际使用的难度划分计算，局数少于 5 时只列出真正会出现的难度
    const handsByLevel = LEVELS.map(() => []);
    for (let n = 1; n <= total; n++) {
      handsByLevel[progressIndex(n, total)].push(n);
    }
    box.innerHTML = LEVELS.map((l, i) => {
      const hs = handsByLevel[i];
      if (setup.levelMode === 'progress' && !hs.length) return '';
      let sub = '固定难度';
      if (setup.levelMode === 'progress') {
        sub = hs[0] === hs[hs.length - 1] ? ('第 ' + hs[0] + ' 局') : ('第 ' + hs[0] + '–' + hs[hs.length - 1] + ' 局');
      }
      const on = setup.levelMode === 'fixed' && setup.levelIndex === i ? 'on' : '';
      return '<button type="button" data-level="' + i + '" class="' + on + '"><b>' + l.name + '</b><span>' + sub + '</span><em>' + l.desc + '</em></button>';
    }).join('');
    box.querySelectorAll('button').forEach(b => b.onclick = () => setLevel(b.dataset.level));
  }
  function setLevel(v) {
    if (v === 'progress') setup.levelMode = 'progress';
    else { setup.levelMode = 'fixed'; setup.levelIndex = +v; }
    $('levelChoices').querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.level === String(v)));
    renderPreview();
  }
  function setCount(n) {
    setup.total = Math.max(1, Math.min(500, Math.round(n) || 1));
    $('countInput').value = setup.total;
    $('countChoices').querySelectorAll('button').forEach(b => b.classList.toggle('on', +b.dataset.count === setup.total));
    renderPreview();
  }
  function syncLevelSelect() {
    const sel = $('levelSelect');
    if (!sel || !state) return;
    sel.value = state.levelMode === 'fixed' ? String(state.levelIndex) : 'progress';
  }
  function backToStart() {
    clearTimeout(timer);
    busy = false;
    hand = null;
    $('modal').classList.add('hidden');
    $('tableWrap').classList.add('hidden');
    $('start').classList.remove('hidden');
    $('meta').textContent = '';
    const savedNow = load();
    $('btnContinue').classList.toggle('hidden', !(savedNow && savedNow.history && savedNow.history.length));
  }

  function showGame() { $('start').classList.add('hidden'); $('tableWrap').classList.remove('hidden'); }
  function startHandView() { renderMeta(); }

  const saved = load();
  if (saved && saved.history && saved.history.length) $('btnContinue').classList.remove('hidden');
  syncSoundButton();
  $('countChoices').querySelectorAll('button').forEach(b => b.onclick = () => setCount(+b.dataset.count));
  $('countInput').onchange = () => setCount(parseInt($('countInput').value, 10));
  $('levelChoices').querySelectorAll('button').forEach(b => b.onclick = () => setLevel(b.dataset.level));
  renderPreview();
  const sel = document.createElement('select');
  sel.id = 'levelSelect';
  sel.title = '切换难度';
  sel.innerHTML = '<option value="progress">难度：逐渐提高</option>' + LEVELS.map((l, i) => '<option value="' + i + '">难度：' + l.name + '</option>').join('');
  sel.onchange = () => {
    if (!state) return;
    if (sel.value === 'progress') state.levelMode = 'progress';
    else { state.levelMode = 'fixed'; state.levelIndex = +sel.value; }
    save();
    renderMeta();
  };
  $('btnSound').parentNode.insertBefore(sel, $('btnSound'));
})();
