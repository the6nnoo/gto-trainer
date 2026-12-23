/* 8 人桌无限注德州扑克：牌局流程、下注、边池、摊牌 */
(function (root) {
  'use strict';
  const E = root.GTOEngine;
  const SB = 50, BB = 100, START_STACK = 10000;
  const N = 8;

  class Hand {
    // opts: { button, stacks:[8], rng, handNo, dealFn }
    constructor(opts) {
      this.rng = opts.rng || Math.random;
      this.handNo = opts.handNo || 1;
      this.button = opts.button;
      this.players = [];
      for (let i = 0; i < N; i++) {
        this.players.push({
          seat: i, stack: START_STACK, hole: [], folded: false, allIn: false,
          streetBet: 0, committed: 0, acted: false, pos: E.POSITIONS[(i - this.button + N) % N],
          lastAction: ''
        });
      }
      this.deck = [];
      for (let c = 0; c < 52; c++) this.deck.push(c);
      for (let i = 51; i > 0; i--) { const j = (this.rng() * (i + 1)) | 0; [this.deck[i], this.deck[j]] = [this.deck[j], this.deck[i]]; }
      this.deckPos = 0;
      this.board = [];
      this.street = 'preflop';
      this.actions = []; // 全部动作记录
      this.currentBet = 0;
      this.lastRaiseSize = BB;
      this.raises = 0; // 本街加注次数（翻前含大盲）
      this.preflopRaises = 0;
      this.done = false;
      this.result = null;
      this.aggressor = -1; // 最后主动下注/加注者
      this.preflopAggressor = -1;

      // 发牌
      for (let r = 0; r < 2; r++) for (let k = 0; k < N; k++) {
        const seat = (this.button + 1 + k) % N;
        this.players[seat].hole.push(this.deck[this.deckPos++]);
      }
      // 盲注
      const sb = (this.button + 1) % N, bb = (this.button + 2) % N;
      this.post(sb, SB, '小盲');
      this.post(bb, BB, '大盲');
      this.currentBet = BB;
      this.toAct = (this.button + 3) % N;
      this.bbSeat = bb;
    }

    post(seat, amt, label) {
      const p = this.players[seat];
      const a = Math.min(amt, p.stack);
      p.stack -= a; p.streetBet += a; p.committed += a;
      if (p.stack === 0) p.allIn = true;
      p.lastAction = label;
    }

    pot() { return this.players.reduce((s, p) => s + p.committed, 0); }
    activePlayers() { return this.players.filter(p => !p.folded); }
    canActPlayers() { return this.players.filter(p => !p.folded && !p.allIn); }

    // 当前行动者可做的事
    legal() {
      const p = this.players[this.toAct];
      const toCall = this.currentBet - p.streetBet;
      const maxTo = p.streetBet + p.stack; // 本街最多能下到
      const acts = [];
      if (toCall > 0) acts.push('fold');
      if (toCall <= 0) acts.push('check'); else acts.push('call');
      // 加注/下注
      let minTo;
      if (this.currentBet === 0) minTo = BB; else minTo = this.currentBet + this.lastRaiseSize;
      const canRaise = maxTo > this.currentBet && this.canActPlayers().some(q => q !== p);
      // 如果其他还能行动的人都已经全下？简化：只要自己能超过当前注且还有对手未弃牌
      if (canRaise && this.activePlayers().length > 1) {
        acts.push(this.currentBet === 0 ? 'bet' : 'raise');
      }
      return {
        toCall: Math.max(0, Math.min(toCall, p.stack)),
        canCheck: toCall <= 0,
        minTo: Math.min(minTo, maxTo),
        maxTo,
        canRaise: acts.includes('bet') || acts.includes('raise'),
        acts
      };
    }

    // action: { type:'fold'|'check'|'call'|'bet'|'raise', to?: 本街下到的总额 }
    apply(action) {
      const seat = this.toAct;
      const p = this.players[seat];
      const lg = this.legal();
      const rec = {
        seat, pos: p.pos, street: this.street, type: action.type,
        potBefore: this.pot(), toCall: lg.toCall, currentBet: this.currentBet,
        stackBefore: p.stack, board: this.board.slice(),
        raisesBefore: this.street === 'preflop' ? this.preflopRaises : this.raises,
        activeBefore: this.activePlayers().length,
        aggressor: this.street === 'preflop' ? this.preflopAggressor : this.aggressor,
        limpers: this.street === 'preflop' ? this.players.filter(q => !q.folded && q.committed > 0 && q.seat !== this.bbSeat && q.streetBet === BB).length - (this.preflopRaises === 0 ? 0 : 0) : 0
      };
      let t = action.type;
      if (t === 'fold') {
        if (lg.toCall <= 0) t = 'check'; // 能过牌时弃牌视为过牌
      }
      if (t === 'fold') { p.folded = true; p.lastAction = '弃牌'; }
      else if (t === 'check') { p.lastAction = '过牌'; p.acted = true; }
      else if (t === 'call') {
        const a = Math.min(lg.toCall, p.stack);
        p.stack -= a; p.streetBet += a; p.committed += a;
        if (p.stack === 0) p.allIn = true;
        const limp = this.street === 'preflop' && rec.raisesBefore === 0 && p.pos !== 'BB';
        p.lastAction = p.allIn ? '全下跟注 ' + fmt(a) : (limp ? '溜入 ' : '跟注 ') + fmt(a);
        p.acted = true;
        rec.amount = a;
      } else if (t === 'bet' || t === 'raise') {
        let to = Math.round(action.to);
        to = Math.max(to, lg.minTo);
        to = Math.min(to, lg.maxTo);
        const add = to - p.streetBet;
        const prevBet = this.currentBet;
        p.stack -= add; p.streetBet = to; p.committed += add;
        if (p.stack === 0) p.allIn = true;
        if (to > prevBet) {
          const raiseSize = to - prevBet;
          if (raiseSize >= this.lastRaiseSize || prevBet === 0) this.lastRaiseSize = Math.max(raiseSize, prevBet === 0 ? BB : 0) || this.lastRaiseSize;
          if (to > prevBet) {
            // 其他人需要重新行动
            this.players.forEach(q => { if (q !== p) q.acted = false; });
          }
          this.currentBet = to;
          this.raises++;
          if (this.street === 'preflop') this.preflopRaises++;
          this.aggressor = seat;
          if (this.street === 'preflop') this.preflopAggressor = seat;
        }
        p.acted = true;
        const verb = this.street === 'preflop' ? (rec.raisesBefore === 0 ? '加注到 ' : (rec.raisesBefore === 1 ? '3bet 到 ' : rec.raisesBefore === 2 ? '4bet 到 ' : '再加注到 ')) : (rec.currentBet === 0 ? '下注 ' : '加注到 ');
        p.lastAction = (p.allIn ? '全下 ' : verb) + fmt(this.street === 'preflop' || rec.currentBet !== 0 ? to : add);
        rec.to = to;
        rec.amount = add;
        rec.raiseLevel = this.street === 'preflop' ? this.preflopRaises : this.raises;
      }
      rec.type = t;
      rec.allIn = p.allIn;
      rec.text = p.lastAction;
      this.actions.push(rec);
      this.advance();
      return rec;
    }

    advance() {
      if (this.done) return;
      const alive = this.activePlayers();
      if (alive.length === 1) { this.finishByFold(alive[0]); return; }
      if (this.streetComplete()) { this.nextStreet(); return; }
      // 下一个需要行动的人
      let s = this.toAct;
      for (let k = 1; k <= N; k++) {
        const q = this.players[(s + k) % N];
        if (!q.folded && !q.allIn && (!q.acted || q.streetBet < this.currentBet)) { this.toAct = q.seat; return; }
      }
      this.nextStreet();
    }

    streetComplete() {
      const can = this.canActPlayers();
      if (can.length === 0) return true;
      // 只剩一人能行动，且他已经跟上最大注，且其他人都全下或弃牌
      return can.every(p => p.acted && p.streetBet === this.currentBet);
    }

    nextStreet() {
      // 收注
      this.players.forEach(p => { p.streetBet = 0; p.acted = false; if (!p.folded) p.lastAction = ''; });
      this.currentBet = 0;
      this.lastRaiseSize = BB;
      this.raises = 0;
      this.aggressor = -1;
      const order = ['preflop', 'flop', 'turn', 'river'];
      const idx = order.indexOf(this.street);
      const runout = this.canActPlayers().length <= 1;
      if (this.street === 'river') { this.showdown(); return; }
      this.street = order[idx + 1];
      const draw = this.street === 'flop' ? 3 : 1;
      this.deckPos++; // 烧牌
      for (let i = 0; i < draw; i++) this.board.push(this.deck[this.deckPos++]);
      if (runout) { this.nextStreet(); return; }
      // 翻后从庄位左手第一个还能行动的人开始
      for (let k = 1; k <= N; k++) {
        const q = this.players[(this.button + k) % N];
        if (!q.folded && !q.allIn) { this.toAct = q.seat; return; }
      }
      this.nextStreet();
    }

    finishByFold(winner) {
      const pot = this.pot();
      winner.stack += pot;
      this.done = true;
      this.street = 'done';
      this.result = { type: 'fold', winners: [winner.seat], pots: [{ amount: pot, winners: [winner.seat] }], showdown: false, net: this.netFrom(pot) };
    }

    netFrom() {
      return null;
    }

    showdown() {
      // 边池
      const ps = this.players;
      const levels = [...new Set(ps.filter(p => p.committed > 0).map(p => p.committed))].sort((a, b) => a - b);
      const pots = [];
      let prev = 0;
      for (const lv of levels) {
        let amount = 0;
        ps.forEach(p => { amount += Math.max(0, Math.min(p.committed, lv) - prev); });
        const eligible = ps.filter(p => !p.folded && p.committed >= lv).map(p => p.seat);
        if (amount > 0) {
          if (eligible.length === 0 && pots.length) pots[pots.length - 1].amount += amount;
          else pots.push({ amount, eligible });
        }
        prev = lv;
      }
      const strength = {};
      ps.forEach(p => { if (!p.folded) strength[p.seat] = E.evalBest(p.hole.concat(this.board)); });
      const won = new Array(N).fill(0);
      for (const pot of pots) {
        let best = -1;
        pot.eligible.forEach(s => { if (strength[s] > best) best = strength[s]; });
        const winners = pot.eligible.filter(s => strength[s] === best);
        // 从庄位左手开始分配零头
        const orderW = winners.slice().sort((a, b) => ((a - this.button + N - 1) % N) - ((b - this.button + N - 1) % N));
        const share = Math.floor(pot.amount / winners.length);
        let rem = pot.amount - share * winners.length;
        orderW.forEach(s => { let w = share; if (rem > 0) { w++; rem--; } won[s] += w; });
        pot.winners = winners;
      }
      won.forEach((w, s) => { ps[s].stack += w; });
      this.done = true;
      this.street = 'done';
      this.result = { type: 'showdown', showdown: true, pots, strength, won };
    }
  }

  function fmt(chips) {
    const bb = chips / BB;
    return (Math.round(bb * 10) / 10) + 'bb';
  }

  root.GTOGame = { Hand, SB, BB, START_STACK, N, fmt };
})(typeof window !== 'undefined' ? window : globalThis);
