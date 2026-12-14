/* =========================================================
   game.js — page3 星星收集游戏（v4）
   三关：限时 + 目标分
     第 1 关：15 秒内收集 10 分
     第 2 关：20 秒内收集 15 分
     第 3 关：25 秒内收集 20 分
   逻辑：随机生成星星 → 点击得分（带合成音效）→ 反馈动效
        → 达标过关弹窗 / 超时“重新来”弹窗 → 重置 / 重开本关
   v4 返回修复（彻底版）：
     - 页面头部与弹窗内的所有“返回 page2”链接，点击时先清理
       游戏内部状态（计时、延时任务、连击），再交回跳转流程；
     - 700ms 兜底：若淡出跳转未生效（脚本异常），强制跳转；
     - pagehide 停止计时与全部延时任务；
     - pageshow（bfcache 返回）恢复正确状态，避免计时错乱。

   与 page3.html 的约定（ID / 类名）：
   - #game-stage        游戏区域（.game-stage，需可定位）
   - #level-value       当前关卡显示（如 “1 / 3”）
   - #score-value       当前分数
   - #target-value      当前关卡目标分数
   - #time-value        剩余时间显示（“15 秒”）
   - #reset-btn         重置按钮
   - #modal            弹窗背景（.modal-backdrop）
   - #modal-title / #modal-text / #modal-btn / #modal-btn-label
                         弹窗标题、正文、主按钮与主按钮文字
   - #modal-btn-alt / #modal-btn-alt-label
                         弹窗次按钮与文字（超时“重新开始”时显示）
   ========================================================= */

(function () {
  'use strict';

  /* ---------- 元素与配置 ---------- */

  var stage = document.getElementById('game-stage');
  if (!stage) return; // 非游戏页直接退出，不产生任何副作用

  var levelValue = document.getElementById('level-value');
  var scoreValue = document.getElementById('score-value');
  var targetValue = document.getElementById('target-value');
  var timeValue = document.getElementById('time-value');
  var resetBtn = document.getElementById('reset-btn');
  var modal = document.getElementById('modal');
  var modalTitle = document.getElementById('modal-title');
  var modalText = document.getElementById('modal-text');
  var modalBtn = document.getElementById('modal-btn');
  var modalBtnLabel = document.getElementById('modal-btn-label');
  var modalBtnAlt = document.getElementById('modal-btn-alt');
  var modalBtnAltLabel = document.getElementById('modal-btn-alt-label');

  var LEVELS = [
    {
      target: 10,
      time: 15,
      blessing: '第一簇星光已经落进你手里——好事的开关，从这一刻打开。'
    },
    {
      target: 15,
      time: 20,
      blessing: '星光越聚越多，像你正走向的 2027，一路都在变亮。'
    },
    {
      target: 20,
      time: 25,
      blessing: '所有的星星都到齐了。生日快乐，张译丹——愿你想要的，都排着队走向你。'
    }
  ];

  var STAR_COUNT = 4;      // 场上同时存在的星星数
  var MIN_STAR = 46;       // 星星最小尺寸（px，不小于 44 触摸区）
  var MAX_STAR = 64;       // 星星最大尺寸（px，桌面端不过大）

  /* ---------- 游戏状态 ---------- */

  var state = {
    level: 0,              // 当前关卡（0 起）
    score: 0,              // 当前分数
    status: 'playing'      // playing | cleared | failed
  };

  var stars = [];          // 场上星星：[{ el, x, y, size }]，x/y 为相对舞台的像素
  var timers = [];         // 本模块的全部延时任务，重置时统一清理
  var modalConfirm = null; // 弹窗主按钮回调
  var modalAltAction = null; // 弹窗次按钮回调
  var previousFocus = null;
  var deadline = 0;        // 本关截止时间戳（毫秒）
  var tickId = null;       // 倒计时 interval

  function later(fn, ms) {
    var id = window.setTimeout(fn, ms);
    timers.push(id);
    return id;
  }

  function clearTimers() {
    timers.forEach(function (id) {
      window.clearTimeout(id);
    });
    timers = [];
  }

  /* ---------- 音效：Web Audio 合成 ----------
     只在用户点击星星后触发，符合自动播放限制；
     短促清脆，连击时音高逐级上升；音量克制（主增益 0.12）。 */

  var soundCtx = null;
  var soundGain = null;
  var combo = 0;
  var comboTimer = null;
  var COMBO_WINDOW = 1600; // 连击窗口（毫秒）
  // 上行音阶（E5 → E6），连击越多音越高
  var POP_SCALE = [659.25, 739.99, 830.61, 880.00, 987.77, 1046.50, 1174.66, 1318.51];

  function ensureSound() {
    var AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    if (!soundCtx) {
      soundCtx = new AC();
      soundGain = soundCtx.createGain();
      soundGain.gain.value = 0.12; // 克制音量，不盖过其他声音
      soundGain.connect(soundCtx.destination);
    }
    if (soundCtx.state === 'suspended') {
      soundCtx.resume();
    }
    return soundCtx;
  }

  // 仅当上下文已由用户手势解锁时才返回可用上下文（用于非点击触发的声音）
  function ensureRunning() {
    if (!soundCtx) return null;
    if (soundCtx.state === 'suspended') {
      try {
        soundCtx.resume();
      } catch (err) {
        /* 忽略 */
      }
    }
    return soundCtx.state === 'running' ? soundCtx : null;
  }

  function tone(ctx, freq, start, gain, dur, type) {
    var osc = ctx.createOscillator();
    var g = ctx.createGain();
    osc.type = type;
    osc.frequency.value = freq;
    g.gain.setValueAtTime(0.0001, start);
    g.gain.exponentialRampToValueAtTime(gain, start + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0001, start + dur);
    osc.connect(g);
    g.connect(soundGain);
    osc.start(start);
    osc.stop(start + dur + 0.05);
  }

  function playPop() {
    var ctx = ensureSound();
    if (!ctx) return;
    var step = Math.min(combo, POP_SCALE.length - 1);
    var freq = POP_SCALE[step];
    var now = ctx.currentTime;
    tone(ctx, freq, now, 0.5, 0.16, 'sine');
    tone(ctx, freq * 2.01, now, 0.1, 0.12, 'sine');
    tone(ctx, freq * 1.5, now + 0.01, 0.06, 0.1, 'triangle');
    combo += 1;
    window.clearTimeout(comboTimer);
    comboTimer = window.setTimeout(resetCombo, COMBO_WINDOW);
  }

  function playSuccess() {
    var ctx = ensureRunning();
    if (!ctx) return;
    var now = ctx.currentTime;
    tone(ctx, 1046.50, now, 0.3, 0.35, 'sine');      // C6
    tone(ctx, 1318.51, now + 0.12, 0.28, 0.4, 'sine'); // E6
    tone(ctx, 2093.00, now + 0.12, 0.06, 0.3, 'sine'); // 高八度泛音
  }

  function playFail() {
    var ctx = ensureRunning();
    if (!ctx) return;
    var now = ctx.currentTime;
    tone(ctx, 220.00, now, 0.22, 0.4, 'sine');      // A3
    tone(ctx, 196.00, now + 0.18, 0.18, 0.5, 'sine'); // G3
  }

  function resetCombo() {
    combo = 0;
    window.clearTimeout(comboTimer);
    comboTimer = null;
  }

  /* ---------- 倒计时 ---------- */

  function startTimer() {
    stopTimer();
    deadline = Date.now() + LEVELS[state.level].time * 1000;
    updateTime();
    tickId = window.setInterval(updateTime, 200);
  }

  function stopTimer() {
    if (tickId) {
      window.clearInterval(tickId);
      tickId = null;
    }
  }

  function updateTime() {
    if (state.status !== 'playing') return; // 双保险：非游戏中不处理
    var remain = Math.max(0, deadline - Date.now());
    var secs = Math.ceil(remain / 1000);
    if (timeValue) {
      timeValue.textContent = secs + ' 秒';
      var statEl = timeValue.parentElement;
      if (statEl) statEl.classList.toggle('is-low', secs <= 5);
    }
    if (remain <= 0) {
      onTimeout();
    }
  }

  function onTimeout() {
    stopTimer();
    state.status = 'failed';
    resetCombo();
    clearStars();
    playFail();
    openFailModal();
  }

  /* ---------- 星星生成 ---------- */

  function spawnStar() {
    if (state.status !== 'playing') return;
    if (!stage) return;

    var rect = stage.getBoundingClientRect();
    var size = MIN_STAR + Math.random() * (MAX_STAR - MIN_STAR);
    var pos = findPosition(rect, size);

    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'game-star';
    btn.setAttribute('aria-label', '收集这颗星星');
    btn.style.setProperty('--s', Math.round(size) + 'px');
    btn.style.setProperty('--x', pos.xPercent + '%');
    btn.style.setProperty('--y', pos.yPercent + '%');
    stage.appendChild(btn);

    stars.push({ el: btn, x: pos.x, y: pos.y, size: size });
  }

  // 在舞台内随机找一个不与已有星星重叠的位置（百分比定位，缩放窗口也不偏移）
  function findPosition(rect, size) {
    var pad = size / 2 + 10;

    function randomPos() {
      var x = pad + Math.random() * (rect.width - pad * 2);
      var y = pad + Math.random() * (rect.height - pad * 2);
      return {
        x: x,
        y: y,
        xPercent: (x / rect.width) * 100,
        yPercent: (y / rect.height) * 100
      };
    }

    for (var attempt = 0; attempt < 24; attempt++) {
      var pos = randomPos();
      var ok = true;
      for (var i = 0; i < stars.length; i++) {
        var s = stars[i];
        var dx = pos.x - s.x;
        var dy = pos.y - s.y;
        var minDist = (size + s.size) / 2 + 12;
        if (dx * dx + dy * dy < minDist * minDist) {
          ok = false;
          break;
        }
      }
      if (ok) return pos;
    }
    return randomPos(); // 极端情况下退化为随机位置，保证永远能生成
  }

  /* ---------- 得分与反馈 ---------- */

  function onPop(rec) {
    if (state.status !== 'playing') return;

    playPop(); // 点击音效（连击升调）
    rec.el.classList.add('is-popped'); // 缩放消融动画（CSS）
    spawnRing(rec.x, rec.y, rec.size); // 扩散光晕
    spawnFloat(rec.x, rec.y);          // “+1”上浮

    stars.splice(stars.indexOf(rec), 1);
    state.score += 1;
    updateHud();

    later(function () {
      if (rec.el && rec.el.parentNode) rec.el.remove();
    }, 430);

    if (state.score >= LEVELS[state.level].target) {
      // 达标：时间未到即过关
      stopTimer();
      state.status = 'cleared';
      resetCombo();
      clearStars();
      playSuccess();
      later(showLevelClear, 480);
    } else {
      later(spawnStar, 260); // 保持场上星星数量
    }
  }

  function clearStars() {
    stars.forEach(function (s) {
      if (s.el && s.el.parentNode) s.el.remove();
    });
    stars = [];
  }

  function spawnRing(x, y, size) {
    var ring = document.createElement('span');
    ring.className = 'star-burst';
    ring.style.setProperty('--x', Math.round(x) + 'px');
    ring.style.setProperty('--y', Math.round(y) + 'px');
    ring.style.setProperty('--s', Math.round(size) + 'px');
    stage.appendChild(ring);
    later(function () {
      ring.remove();
    }, 520);
  }

  function spawnFloat(x, y) {
    var f = document.createElement('span');
    f.className = 'score-float';
    f.textContent = '+1';
    f.style.setProperty('--x', Math.round(x) + 'px');
    f.style.setProperty('--y', Math.round(y) + 'px');
    stage.appendChild(f);
    later(function () {
      f.remove();
    }, 900);
  }

  /* ---------- 界面更新 ---------- */

  function updateHud() {
    if (levelValue) {
      levelValue.textContent = state.level + 1 + ' / 3';
    }
    if (scoreValue) {
      scoreValue.textContent = state.score;
    }
    if (targetValue) {
      targetValue.textContent = LEVELS[state.level].target;
    }
  }

  /* ---------- 弹窗（自定义，非原生 alert） ---------- */

  function openModal(title, text, btnText, onConfirm, altText, altAction) {
    if (!modal) return;
    modalTitle.textContent = title;
    modalText.textContent = text;
    modalBtnLabel.textContent = btnText;
    modalConfirm = onConfirm;
    modalAltAction = altAction || null;
    if (modalBtnAlt) {
      modalBtnAlt.classList.toggle('is-hidden', !altAction);
    }
    if (modalBtnAltLabel && altText) {
      modalBtnAltLabel.textContent = altText;
    }
    previousFocus = document.activeElement;
    modal.classList.add('is-open');
    modalBtn.focus(); // 焦点移入弹窗，便于键盘操作
  }

  function closeModal() {
    if (!modal || !modal.classList.contains('is-open')) return;
    modal.classList.remove('is-open');
    modalConfirm = null;
    modalAltAction = null;
    if (previousFocus && previousFocus.isConnected) {
      previousFocus.focus();
    } else if (stage) {
      stage.focus();
    }
  }

  // 过关祝福弹窗（达标）
  function showLevelClear() {
    var isLast = state.level === LEVELS.length - 1;
    var lvl = state.level + 1;

    openModal(
      isLast ? '第三关 · 完成' : '第 ' + lvl + ' 关 · 完成',
      LEVELS[state.level].blessing,
      isLast ? '重新开始' : '进入第 ' + (lvl + 1) + ' 关',
      function () {
        if (isLast) {
          resetGame();
        } else {
          advanceLevel();
        }
      }
    );
  }

  // 超时弹窗：重新挑战本关 或 全部重新开始
  function openFailModal() {
    openModal(
      '时间到 · 重新来',
      '这一关的星光还差一点点——再试一次，或者从第一关重新出发。',
      '重新挑战本关',
      retryLevel,
      '重新开始',
      resetGame
    );
  }

  function advanceLevel() {
    clearTimers();
    state.level += 1;
    state.score = 0;
    state.status = 'playing';
    updateHud();
    closeModal();
    resetCombo();
    startTimer();
    for (var i = 0; i < STAR_COUNT; i++) {
      spawnStar();
    }
  }

  // 只重开本关：分数清零、本关时间重计，关卡不变
  function retryLevel() {
    clearTimers();
    clearStars();
    state.score = 0;
    state.status = 'playing';
    updateHud();
    closeModal();
    resetCombo();
    startTimer();
    for (var j = 0; j < STAR_COUNT; j++) {
      spawnStar();
    }
  }

  function resetGame() {
    clearTimers();
    clearStars();
    state.level = 0;
    state.score = 0;
    state.status = 'playing';
    updateHud();
    closeModal();
    resetCombo();
    startTimer();
    for (var k = 0; k < STAR_COUNT; k++) {
      spawnStar();
    }
  }

  /* ---------- 事件 ---------- */

  stage.addEventListener('click', function (e) {
    var target = e.target instanceof Element ? e.target : null;
    var starEl = target ? target.closest('.game-star') : null;
    if (!starEl || starEl.classList.contains('is-popped')) return;

    var rec = null;
    for (var i = 0; i < stars.length; i++) {
      if (stars[i].el === starEl) {
        rec = stars[i];
        break;
      }
    }
    if (rec) onPop(rec);
  });

  if (resetBtn) {
    resetBtn.addEventListener('click', resetGame);
  }

  if (modalBtn) {
    modalBtn.addEventListener('click', function () {
      if (modalConfirm) modalConfirm();
    });
    // 进度弹窗不响应 Escape / 点击背景关闭：
    // 只有弹窗内的按钮能推进流程；弹窗内另提供“返回 page2”入口。
  }

  if (modalBtnAlt) {
    modalBtnAlt.addEventListener('click', function () {
      if (modalAltAction) modalAltAction();
    });
  }

  /* ---------- 生命周期：离开 / 返回页面（v4 返回导航修复） ---------- */

  // 统一停止游戏内部工作
  function haltGame() {
    stopTimer();
    clearTimers();
  }

  // 所有指向 page2 的链接（页面头部 + 弹窗内）：
  // 点击时先清理游戏内部状态，再交回 app.js 淡出跳转
  // （或 JS 失效时的原生跳转），保证干净退出。
  var backLinks = document.querySelectorAll('a[href$="page2.html"]');
  Array.prototype.forEach.call(backLinks, function (link) {
    link.addEventListener('click', function () {
      haltGame();
      resetCombo();
      // 700ms 兜底：若淡出跳转未生效（脚本异常），强制跳转，
      // 确保任何情况下点击“返回 page2”都能正确离开。
      window.setTimeout(function () {
        if (
          location.pathname.indexOf('page3.html') !== -1 &&
          !document.body.classList.contains('is-leaving')
        ) {
          location.href = 'page2.html';
        }
      }, 700);
    });
  });

  // 离开页面：停止计时与全部延时任务
  window.addEventListener('pagehide', haltGame);

  // bfcache 返回：清掉残留状态，若游戏仍在进行则重开本关倒计时，
  // 避免“回来后计时错乱 / 直接超时 / 状态残留”。
  window.addEventListener('pageshow', function (e) {
    if (!e.persisted) return;
    if (modal && modal.classList.contains('is-open')) return; // 弹窗状态原样保留
    if (state.status === 'playing') {
      stopTimer();
      startTimer();
      if (timeValue) {
        var statEl = timeValue.parentElement;
        if (statEl) statEl.classList.remove('is-low');
      }
    }
  });

  /* ---------- 启动 ---------- */

  stage.setAttribute('tabindex', '-1'); // 供弹窗关闭后焦点回落
  updateHud();
  startTimer(); // 进入游戏区域立即开始计时
  for (var m = 0; m < STAR_COUNT; m++) {
    spawnStar();
  }
})();
