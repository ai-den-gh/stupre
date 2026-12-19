/* Daily streak for the games, kept in this browser. A day counts when a reader finishes any puzzle
   without showing the answers. Shows a streak card after a puzzle and a badge on /games. */
(function () {
  'use strict';
  var KEY = 'games:days';
  var pad = function (n) { return (n < 10 ? '0' : '') + n; };
  function today() { var d = new Date(); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  function load() { try { var v = JSON.parse(localStorage.getItem(KEY)); return Array.isArray(v) ? v : []; } catch (e) { return []; } }
  function dayNum(s) { var p = s.split('-'); return Math.round(Date.UTC(+p[0], +p[1] - 1, +p[2]) / 864e5); }

  function stats() {
    var nums = load().map(dayNum).filter(function (n) { return !isNaN(n); }).sort(function (a, b) { return a - b; });
    nums = nums.filter(function (n, i) { return i === 0 || n !== nums[i - 1]; });
    var best = 0, run = 0;
    nums.forEach(function (n, i) { run = i && n === nums[i - 1] + 1 ? run + 1 : 1; if (run > best) best = run; });
    var t = dayNum(today()), last = nums[nums.length - 1], current = 0;
    // A streak survives until the end of the day after the last puzzle.
    if (nums.length && last >= t - 1) { current = 1; for (var i = nums.length - 1; i > 0 && nums[i - 1] === nums[i] - 1; i--) current++; }
    return { current: current, best: best, played: nums.length, today: last === t };
  }

  function record() {
    var days = load();
    if (days.indexOf(today()) < 0) { days.push(today()); try { localStorage.setItem(KEY, JSON.stringify(days.slice(-400))); } catch (e) { /* private mode */ } }
    return stats();
  }

  // The card shown when a puzzle is finished, with a button to share the result.
  function card(s, shareText) {
    var box = document.createElement('div');
    box.className = 'streak-card';
    var big = document.createElement('p');
    big.className = 'streak-big';
    big.textContent = '🔥 ' + s.current + '-day streak';
    var small = document.createElement('p');
    small.className = 'streak-small';
    small.textContent = 'Best: ' + s.best + (s.best === 1 ? ' day' : ' days') + ' · Puzzles on ' + s.played + (s.played === 1 ? ' day' : ' days') + '. Come back tomorrow to keep it going.';
    var btn = document.createElement('button');
    btn.type = 'button'; btn.className = 'btn'; btn.textContent = 'Share result';
    var text = shareText + ' 🔥' + s.current + '\n' + location.href;
    btn.addEventListener('click', function () {
      if (navigator.share) { navigator.share({ text: text }).catch(function () {}); return; }
      if (navigator.clipboard) navigator.clipboard.writeText(text).then(function () { btn.textContent = 'Copied!'; setTimeout(function () { btn.textContent = 'Share result'; }, 2000); });
    });
    box.append(big, small, btn);
    return box;
  }

  window.Streak = { record: record, stats: stats, card: card };

  document.addEventListener('DOMContentLoaded', function () {
    var badge = document.getElementById('streak-badge');
    if (!badge) return;
    var s = stats();
    if (s.current) badge.textContent = '🔥 ' + s.current + '-day streak' + (s.today ? '. You’ve played today.' : '. Finish a puzzle today to keep it.');
    else if (s.played) badge.textContent = 'Finish a puzzle today to start a new streak.';
    else return;
    badge.hidden = false;
  });
})();
