// Plays the puzzles on /games/:slug. Progress is kept in this browser (localStorage).
(function () {
  'use strict';
  var root = document.getElementById('game');
  var dataEl = document.getElementById('game-data');
  if (!root || !dataEl) return;
  var data = JSON.parse(dataEl.textContent);
  var KEY = 'game:' + root.dataset.key;

  function load() { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch (e) { return {}; } }
  function save(state) { try { localStorage.setItem(KEY, JSON.stringify(state)); } catch (e) { /* private mode */ } }
  function el(tag, attrs, kids) {
    var n = document.createElement(tag);
    for (var k in attrs || {}) {
      if (k === 'text') n.textContent = attrs[k];
      else if (k === 'class') n.className = attrs[k];
      else if (k.slice(0, 2) === 'on') n.addEventListener(k.slice(2), attrs[k]);
      else if (attrs[k] !== null && attrs[k] !== undefined && attrs[k] !== false) n.setAttribute(k, attrs[k] === true ? '' : attrs[k]);
    }
    (kids || []).forEach(function (c) { if (c) n.appendChild(typeof c === 'string' ? document.createTextNode(c) : c); });
    return n;
  }
  // One polite announcement area for screen readers.
  var live = el('p', { class: 'sr', 'aria-live': 'polite' });
  function say(msg) { live.textContent = ''; setTimeout(function () { live.textContent = msg; }, 30); }

  // Simple elapsed-time clock for the puzzles.
  function Timer(state, onTick) {
    var start = Date.now() - (state.elapsed || 0) * 1000, id = null;
    function tick() { state.elapsed = Math.floor((Date.now() - start) / 1000); onTick(fmt(state.elapsed)); }
    return {
      start: function () { if (!id && !state.done) { start = Date.now() - (state.elapsed || 0) * 1000; id = setInterval(tick, 1000); tick(); } },
      stop: function () { if (id) { clearInterval(id); id = null; } tick(); },
    };
  }
  // Streak card after a finished puzzle (streak.js). Shown answers don't count toward a streak.
  var streakShown = false, loading = true;
  function streak(shareText, counts) {
    if (!window.Streak || streakShown) return;
    streakShown = true;
    // Only a puzzle finished during this visit counts; reopening one finished earlier just shows the streak.
    root.appendChild(window.Streak.card(counts && !loading ? window.Streak.record() : window.Streak.stats(), shareText));
  }
  var gameName = (document.querySelector('h1') || {}).textContent || 'a puzzle';
  function fmt(s) { s = s || 0; return Math.floor(s / 60) + ':' + ('0' + (s % 60)).slice(-2); }
  function statusBar(label) {
    var clock = el('span', { class: 'game-clock', 'aria-label': 'Time' , text: '0:00' });
    var msg = el('span', { class: 'game-msg', text: label || '' });
    return { node: el('div', { class: 'game-bar' }, [msg, clock]), clock: clock, msg: msg };
  }

  // ---------------- News quiz ----------------
  function quiz() {
    var state = load(); state.answers = state.answers || {};
    var qs = data.questions;
    var score = el('p', { class: 'quiz-score', 'aria-live': 'polite' });
    var list = el('ol', { class: 'quiz-list' });
    function refreshScore() {
      var done = Object.keys(state.answers).length;
      var right = qs.filter(function (q, i) { return state.answers[i] === q.answer; }).length;
      score.textContent = done < qs.length ? done + ' of ' + qs.length + ' answered' :
        'You got ' + right + ' of ' + qs.length + ' right. ' + (right === qs.length ? 'Perfect score!' : right >= qs.length / 2 ? 'Nice work.' : 'Time to catch up on the news.');
      score.classList.toggle('final', done === qs.length);
      if (done === qs.length) streak(gameName + ': ' + right + '/' + qs.length, true);
    }
    qs.forEach(function (q, i) {
      var feedback = el('div', { class: 'quiz-feedback' });
      var buttons = q.options.map(function (o, j) {
        return el('button', { type: 'button', class: 'quiz-choice', onclick: function () { choose(j); } }, [o]);
      });
      function show(j) {
        buttons.forEach(function (b, k) {
          b.disabled = true;
          if (k === q.answer) b.classList.add('right');
          if (k === j && j !== q.answer) b.classList.add('wrong');
          b.setAttribute('aria-label', o(k));
        });
        function o(k) { return q.options[k] + (k === q.answer ? ' (correct answer)' : k === j ? ' (your answer)' : ''); }
        feedback.textContent = '';
        feedback.appendChild(el('strong', { text: j === q.answer ? 'Correct. ' : 'Not quite. ' }));
        if (q.explain) feedback.appendChild(document.createTextNode(q.explain + ' '));
        if (q.story) feedback.appendChild(el('a', { href: q.story.url, text: 'Read: ' + q.story.title }));
      }
      function choose(j) {
        state.answers[i] = j; save(state); show(j); refreshScore();
        say((j === q.answer ? 'Correct. ' : 'Not quite. The answer is ' + q.options[q.answer] + '. ') + (q.explain || ''));
      }
      list.appendChild(el('li', { class: 'quiz-item' }, [
        el('fieldset', {}, [el('legend', { class: 'quiz-question', text: q.q }), el('div', { class: 'quiz-choices' }, buttons), feedback]),
      ]));
      if (state.answers[i] !== undefined) show(state.answers[i]);
    });
    var again = el('button', { type: 'button', class: 'btn', onclick: function () { save({}); location.reload(); } }, ['Start over']);
    root.append(list, score, el('p', {}, [again]), live);
    refreshScore();
  }

  // ---------------- Word search ----------------
  function wordsearch() {
    var state = load(); state.found = state.found || [];
    var n = data.size, rows = data.rows;
    var bar = statusBar(); var timer = Timer(state, function (t) { bar.clock.textContent = t; });
    var grid = el('div', { class: 'ws-grid', role: 'group', 'aria-label': 'Letter grid. Pick the first letter of a word, then the last.', style: 'grid-template-columns: repeat(' + n + ', 1fr)' });
    var cells = [], anchor = null, cur = { r: 0, c: 0 };
    var wordItems = {};
    var wordList = el('ul', { class: 'ws-words', 'aria-label': 'Words to find' }, data.words.map(function (w) {
      return (wordItems[w] = el('li', { text: w }));
    }));
    for (var r = 0; r < n; r++) {
      var row = el('div', { class: 'ws-row' });
      cells.push([]);
      for (var c = 0; c < n; c++) {
        (function (r, c) {
          var b = el('button', { type: 'button', class: 'ws-cell', tabindex: r || c ? -1 : 0, 'aria-label': rows[r][c] + ', row ' + (r + 1) + ', column ' + (c + 1),
            onclick: function () { pick(r, c); }, onkeydown: function (e) { key(e, r, c); } }, [rows[r][c]]);
          cells[r].push(b); row.appendChild(b);
        })(r, c);
      }
      grid.appendChild(row);
    }
    function place(p) { var out = []; for (var k = 0; k < p.word.length; k++) out.push([p.r + p.dr * k, p.c + p.dc * k]); return out; }
    function mark(word) {
      var p = data.placements.filter(function (x) { return x.word === word; })[0];
      place(p).forEach(function (rc) { cells[rc[0]][rc[1]].classList.add('found'); });
      wordItems[word].classList.add('found');
      wordItems[word].setAttribute('aria-label', word + ', found');
    }
    function finishCheck() {
      bar.msg.textContent = state.found.length + ' of ' + data.words.length + ' found';
      if (state.found.length === data.words.length && !state.done) {
        state.done = true; timer.stop(); save(state);
        bar.msg.textContent = 'All ' + data.words.length + ' words found in ' + fmt(state.elapsed) + '!';
        say(bar.msg.textContent);
      }
      if (state.done) {
        bar.msg.textContent = 'All ' + data.words.length + ' words found in ' + fmt(state.elapsed) + '!'; root.classList.add('solved');
        if (!state.revealed) streak(gameName + ': all ' + data.words.length + ' words in ' + fmt(state.elapsed), true);
      }
    }
    function clearAnchor() { if (anchor) cells[anchor.r][anchor.c].classList.remove('anchor'); anchor = null; }
    function pick(r, c) {
      timer.start(); focus(r, c);
      if (!anchor) { anchor = { r: r, c: c }; cells[r][c].classList.add('anchor'); say('Start ' + rows[r][c] + '. Now pick the last letter.'); return; }
      var a = anchor; clearAnchor();
      if (a.r === r && a.c === c) { say('Cleared.'); return; }
      var hit = data.placements.filter(function (p) {
        var er = p.r + p.dr * (p.word.length - 1), ec = p.c + p.dc * (p.word.length - 1);
        return (p.r === a.r && p.c === a.c && er === r && ec === c) || (p.r === r && p.c === c && er === a.r && ec === a.c);
      })[0];
      if (hit && state.found.indexOf(hit.word) < 0) {
        state.found.push(hit.word); save(state); mark(hit.word); say('Found ' + hit.word + '.'); finishCheck();
      } else if (hit) { say(hit.word + ' is already found.'); }
      else {
        say('No word there. Try again.');
        grid.classList.add('miss'); setTimeout(function () { grid.classList.remove('miss'); }, 300);
      }
    }
    function focus(r, c) { cells[cur.r][cur.c].tabIndex = -1; cur = { r: r, c: c }; cells[r][c].tabIndex = 0; cells[r][c].focus(); }
    function key(e, r, c) {
      var m = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] }[e.key];
      if (m) { e.preventDefault(); focus(Math.max(0, Math.min(n - 1, r + m[0])), Math.max(0, Math.min(n - 1, c + m[1]))); }
      else if (e.key === 'Escape') { clearAnchor(); say('Cleared.'); }
    }
    var reveal = el('button', { type: 'button', class: 'btn', onclick: function () {
      if (!confirm('Show all the words? This ends the puzzle.')) return;
      data.words.forEach(function (w) { if (state.found.indexOf(w) < 0) { state.found.push(w); mark(w); } });
      state.done = true; state.revealed = true; timer.stop(); save(state); bar.msg.textContent = 'Answers shown.'; root.classList.add('solved');
    } }, ['Show answers']);
    var reset = el('button', { type: 'button', class: 'btn', onclick: function () { save({}); location.reload(); } }, ['Start over']);
    root.append(bar.node, el('div', { class: 'ws-layout' }, [grid, el('div', { class: 'ws-side' }, [
      el('h2', { class: 'box-title', text: 'Find these words' }), wordList,
      el('p', { class: 'small muted', text: 'Click the first letter of a word, then its last letter. With a keyboard: arrow keys to move, Enter to pick, Escape to cancel.' }),
      el('p', { class: 'game-buttons' }, [reveal, ' ', reset])])]), live);
    state.found.forEach(mark);
    finishCheck();
    if (state.done && state.revealed) bar.msg.textContent = 'Answers shown.';
    bar.clock.textContent = fmt(state.elapsed);
  }

  // ---------------- Mini crossword ----------------
  function crossword() {
    var state = load(); state.letters = state.letters || {};
    var R = data.rows.length, C = data.rows[0].length;
    var bar = statusBar(); var timer = Timer(state, function (t) { bar.clock.textContent = t; });
    var dir = 'across', cur = null;
    var inputs = [];
    var entries = { across: data.across, down: data.down };
    // For each cell: which across and down entry it belongs to.
    var owner = {};
    ['across', 'down'].forEach(function (d) {
      entries[d].forEach(function (e) {
        for (var k = 0; k < e.answer.length; k++) {
          var r = e.row + (d === 'down' ? k : 0), c = e.col + (d === 'across' ? k : 0);
          (owner[r + ',' + c] = owner[r + ',' + c] || {})[d] = { e: e, k: k };
        }
      });
    });
    var clueBar = el('div', { class: 'xw-current', 'aria-hidden': 'true' });
    var table = el('div', { class: 'xw-grid', style: 'grid-template-columns: repeat(' + C + ', 1fr)' });
    for (var r = 0; r < R; r++) {
      inputs.push([]);
      for (var c = 0; c < C; c++) {
        if (data.rows[r][c] === '#') { table.appendChild(el('div', { class: 'xw-block' })); inputs[r].push(null); continue; }
        (function (r, c) {
          var o = owner[r + ',' + c];
          var label = ['across', 'down'].filter(function (d) { return o[d]; }).map(function (d) {
            return o[d].e.num + ' ' + d + ', letter ' + (o[d].k + 1) + ' of ' + o[d].e.answer.length;
          }).join('; ');
          var inp = el('input', { class: 'xw-input', maxlength: 1, autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false', 'aria-label': label,
            value: state.letters[r + ',' + c] || '' });
          inp.addEventListener('focus', function () { if (!cur || cur.r !== r || cur.c !== c) setCur(r, c); });
          inp.addEventListener('mousedown', function () { if (document.activeElement === inp) toggleDir(); });
          inp.addEventListener('keydown', function (e) { key(e, r, c); });
          inp.addEventListener('input', function () { typed(r, c, inp.value); });
          var cell = el('div', { class: 'xw-cell' }, [data.numbers[r][c] ? el('span', { class: 'xw-num', 'aria-hidden': 'true', text: data.numbers[r][c] }) : null, inp]);
          table.appendChild(cell); inputs[r].push(inp);
        })(r, c);
      }
    }
    var clueLists = {};
    var clueCols = el('div', { class: 'xw-clues' }, ['across', 'down'].map(function (d) {
      clueLists[d] = el('ol', {}, entries[d].map(function (e) {
        e.li = el('li', {}, [el('button', { type: 'button', class: 'xw-clue', onclick: function () { dir = d; setCur(e.row, e.col); } }, [el('b', { text: e.num + ' ' }), e.clue])]);
        return e.li;
      }));
      return el('div', {}, [el('h2', { class: 'box-title', text: d === 'across' ? 'Across' : 'Down' }), clueLists[d]]);
    }));
    function entryAt(r, c, d) { var o = owner[r + ',' + c]; return o && o[d] ? o[d] : null; }
    function setCur(r, c) {
      timer.start();
      if (!entryAt(r, c, dir)) dir = dir === 'across' ? 'down' : 'across';
      cur = { r: r, c: c };
      paint();
      if (document.activeElement !== inputs[r][c]) inputs[r][c].focus();
    }
    function toggleDir() { var other = dir === 'across' ? 'down' : 'across'; if (entryAt(cur.r, cur.c, other)) { dir = other; paint(); } }
    function paint() {
      root.querySelectorAll('.xw-cell.hl, .xw-cell.at').forEach(function (x) { x.classList.remove('hl', 'at'); });
      root.querySelectorAll('.xw-clue.on').forEach(function (x) { x.classList.remove('on'); });
      var o = entryAt(cur.r, cur.c, dir); if (!o) return;
      for (var k = 0; k < o.e.answer.length; k++) {
        var rr = o.e.row + (dir === 'down' ? k : 0), cc = o.e.col + (dir === 'across' ? k : 0);
        inputs[rr][cc].parentNode.classList.add('hl');
      }
      inputs[cur.r][cur.c].parentNode.classList.add('at');
      o.e.li.firstChild.classList.add('on');
      clueBar.textContent = o.e.num + ' ' + (dir === 'across' ? 'Across' : 'Down') + ': ' + o.e.clue;
    }
    function step(r, c, delta) {
      var o = entryAt(r, c, dir); if (!o) return;
      var k = o.k + delta;
      if (k < 0 || k >= o.e.answer.length) return;
      setCur(o.e.row + (dir === 'down' ? k : 0), o.e.col + (dir === 'across' ? k : 0));
    }
    function typed(r, c, v) {
      v = (v || '').replace(/[^a-z]/gi, '').slice(-1).toUpperCase();
      inputs[r][c].value = v;
      inputs[r][c].classList.remove('wrong');
      if (v) state.letters[r + ',' + c] = v; else delete state.letters[r + ',' + c];
      save(state);
      if (v) { step(r, c, 1); check(false); }
    }
    function key(e, r, c) {
      var moves = { ArrowUp: [-1, 0, 'down'], ArrowDown: [1, 0, 'down'], ArrowLeft: [0, -1, 'across'], ArrowRight: [0, 1, 'across'] };
      var m = moves[e.key];
      if (/^[a-z]$/i.test(e.key) && !e.ctrlKey && !e.metaKey && !e.altKey) {
        // Handle letters here so a filled square can be typed over.
        e.preventDefault(); if (!state.done) typed(r, c, e.key);
      } else if (m) {
        e.preventDefault();
        if (dir !== m[2] && entryAt(r, c, m[2])) { dir = m[2]; paint(); return; }
        var rr = r + m[0], cc = c + m[1];
        while (rr >= 0 && rr < R && cc >= 0 && cc < C && !inputs[rr][cc]) { rr += m[0]; cc += m[1]; }
        if (rr >= 0 && rr < R && cc >= 0 && cc < C) setCur(rr, cc);
      } else if (e.key === 'Backspace' && !inputs[r][c].value) {
        e.preventDefault(); step(r, c, -1);
        if (cur.r !== r || cur.c !== c) { inputs[cur.r][cur.c].value = ''; delete state.letters[cur.r + ',' + cur.c]; save(state); }
      } else if (e.key === ' ') { e.preventDefault(); toggleDir(); }
      else if (e.key === 'Enter') { e.preventDefault(); nextClue(e.shiftKey ? -1 : 1); }
    }
    function nextClue(delta) {
      var all = entries.across.map(function (e) { return ['across', e]; }).concat(entries.down.map(function (e) { return ['down', e]; }));
      var o = entryAt(cur.r, cur.c, dir);
      var i = all.findIndex(function (x) { return x[0] === dir && x[1] === o.e; });
      var nx = all[(i + delta + all.length) % all.length];
      dir = nx[0]; setCur(nx[1].row, nx[1].col);
    }
    function check(markWrong) {
      var full = true, right = true;
      for (var r = 0; r < R; r++) for (var c = 0; c < C; c++) {
        if (!inputs[r][c]) continue;
        var v = inputs[r][c].value;
        if (!v) full = false;
        if (v && v !== data.rows[r][c]) { right = false; if (markWrong) inputs[r][c].classList.add('wrong'); }
      }
      if (full && right && !state.done) {
        state.done = true; timer.stop(); save(state); solved();
        say('Solved! Every square is right. Time ' + fmt(state.elapsed) + '.');
      } else if (markWrong) {
        say(right ? (full ? '' : 'Everything so far is right.') : 'Wrong letters are marked in red.');
        bar.msg.textContent = right ? 'Everything so far is right.' : 'Wrong letters are marked.';
      } else if (full && !right) { bar.msg.textContent = 'Every square is filled, but something’s off.'; }
    }
    function solved() {
      root.classList.add('solved');
      bar.msg.textContent = (state.revealed ? 'Answers shown.' : 'Solved in ' + fmt(state.elapsed) + '!');
      if (!state.revealed) streak(gameName + ': solved in ' + fmt(state.elapsed), true);
      inputs.forEach(function (row) { row.forEach(function (i) { if (i) i.readOnly = true; }); });
    }
    var checkBtn = el('button', { type: 'button', class: 'btn', onclick: function () { check(true); } }, ['Check']);
    var revealBtn = el('button', { type: 'button', class: 'btn', onclick: function () {
      if (!confirm('Show the answers? This ends the puzzle.')) return;
      for (var r = 0; r < R; r++) for (var c = 0; c < C; c++) if (inputs[r][c]) { inputs[r][c].value = data.rows[r][c]; state.letters[r + ',' + c] = data.rows[r][c]; }
      state.done = true; state.revealed = true; timer.stop(); save(state); solved();
    } }, ['Show answers']);
    var reset = el('button', { type: 'button', class: 'btn', onclick: function () { save({}); location.reload(); } }, ['Start over']);
    root.append(bar.node, el('div', { class: 'xw-layout' }, [
      el('div', {}, [clueBar, table, el('p', { class: 'game-buttons' }, [checkBtn, ' ', revealBtn, ' ', reset]),
        el('p', { class: 'small muted', text: 'Click a square or a clue and type. Click the square again or press Space to switch between across and down; Enter jumps to the next clue.' })]),
      clueCols]), live);
    bar.clock.textContent = fmt(state.elapsed);
    if (state.done) solved();
    else { var first = data.across[0]; cur = { r: first.row, c: first.col }; paint(); }
  }

  ({ quiz: quiz, wordsearch: wordsearch, crossword: crossword })[root.dataset.type]();
  loading = false;
})();
