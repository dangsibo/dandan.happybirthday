/* =========================================================
   app.js — 全站共享脚本
   职责：
   1. 页面淡入 / 内部导航淡出跳转（渐进增强）
   2. 祝福语轮播（首页）
   3. Web Audio 合成《Happy Birthday》（首页）
   4. 吹蜡烛：点击按钮后才请求麦克风，失败自动降级（首页）
   5. 许愿交互：即时反馈，不保存、不发请求（page2）
   6. 首页开场庆祝：彩带飘落 + 蛋糕暖金光点（约 10 秒自动结束）
   v4：许愿动画改为「星愿升空」——
       愿望文字逐字浮现 → 一颗暖金星星携光柱缓缓升起，
       在顶点绽放为光环；暖色光尘环绕升起；卡片呼吸微光。

   与 HTML 的约定（ID / 类名）：
   - 页面过渡：body 加 .is-ready / .is-leaving；
     <head> 内联脚本给 <html> 加 .js 类
   - #blessing-text  祝福语文字（轮播）
   - #song-btn + #song-label  生日歌按钮与文字
   - #cake / #blow-btn / #blow-label / #blow-hint  蛋糕与吹蜡烛
   - #wish-form / #wish-input / #wish-counter / #wish-hint
     #wish-card / #wish-stage / #wish-result / #wish-btn
     #wish-btn-label / #wish-echo / #wish-launch  许愿
   ========================================================= */

(function () {
  'use strict';

  /* ---------- 通用小工具 ---------- */

  var REDUCED_MOTION =
    window.matchMedia &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  function qs(id) {
    return document.getElementById(id);
  }

  /* ---------- 1. 页面过渡（淡入 / 淡出） ---------- */

  function initTransitions() {
    // 进入页面：先让“初始隐藏”状态完成一次绘制，再加 .is-ready 触发淡入
    window.requestAnimationFrame(function () {
      window.requestAnimationFrame(function () {
        document.body.classList.add('is-ready');
      });
    });
    // 兜底：即使 rAF 异常也保证页面可见
    window.addEventListener('load', function () {
      document.body.classList.add('is-ready');
    });

    // 从 bfcache 返回时复位状态
    window.addEventListener('pageshow', function (e) {
      document.body.classList.remove('is-leaving');
      if (e.persisted) {
        document.body.classList.remove('is-ready');
        window.requestAnimationFrame(function () {
          document.body.classList.add('is-ready');
        });
      }
    });

    // 内部导航：点击 .html 链接 → 柔和淡出 → 跳转（JS 失效时普通链接照常工作）
    document.addEventListener('click', function (e) {
      if (e.defaultPrevented || e.button !== 0) return;
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;

      var target = e.target instanceof Element ? e.target : null;
      var link = target ? target.closest('a[href]') : null;
      if (!link) return;
      if (link.target && link.target !== '_self') return;
      if (link.hasAttribute('download')) return;

      var url;
      try {
        url = new URL(link.href, location.href);
      } catch (err) {
        return; // 非法链接交给浏览器默认处理
      }
      if (url.origin !== location.origin) return;
      if (!url.pathname.endsWith('.html')) return;
      if (url.pathname === location.pathname) return; // 锚点等交给默认行为

      e.preventDefault();
      stopAllAudio(); // 离开页面前收掉声音与麦克风
      document.body.classList.add('is-leaving');
      window.setTimeout(
        function () {
          location.href = link.href;
        },
        REDUCED_MOTION ? 0 : 300
      );
    });

    // 离开 / 关闭页面时释放麦克风（隐私）
    window.addEventListener('pagehide', function () {
      stopListening();
      stopSongNodes();
    });
  }

  /* ---------- 2. 祝福语轮播（首页） ---------- */

  var BLESSINGS = [
    '十六岁的你，正站在一段很美的风景前面。',
    '愿所有星光都绕着你走，所有好事都如约而至。',
    '2027 年，会记得你今天许下的每一个愿望。',
    '被爱包围的人，眼里总是有光——就像此刻的你。',
    '新的一岁，愿你从容、明亮，也常常开怀。',
    '愿时间待你温柔，愿远方比你想象的更近。',
    '十六岁，是一切「可能」刚刚苏醒的年纪。',
    '生日快乐，张译丹。世界正为你留着最好的位置。'
  ];

  function initBlessings() {
    var el = qs('blessing-text');
    if (!el) return;

    var index = 0;

    function show(text) {
      el.classList.remove('is-active'); // 先淡出
      window.setTimeout(function () {
        el.textContent = text; // 换文字后淡入
        el.classList.add('is-active');
      }, 520);
    }

    show(BLESSINGS[0]);
    window.setInterval(function () {
      index = (index + 1) % BLESSINGS.length;
      show(BLESSINGS[index]);
    }, 3600); // 约每 3.6 秒切换一条
  }

  /* ---------- 3. 生日歌：Web Audio 合成（首页） ---------- */

  // 《Happy Birthday》旋律（音名 + 拍数，C 大调，3/4 拍）
  var SONG_MELODY = [
    ['G4', 0.75], ['G4', 0.25], ['A4', 1], ['G4', 1], ['C5', 1], ['B4', 2],
    ['G4', 0.75], ['G4', 0.25], ['A4', 1], ['G4', 1], ['D5', 1], ['C5', 2],
    ['G4', 0.75], ['G4', 0.25], ['G5', 1], ['E5', 1], ['C5', 1], ['B4', 1], ['A4', 2],
    ['F5', 0.75], ['F5', 0.25], ['E5', 1], ['C5', 1], ['D5', 1], ['C5', 2]
  ];

  var NOTE_FREQ = {
    G4: 392.00,
    A4: 440.00,
    B4: 493.88,
    C5: 523.25,
    D5: 587.33,
    E5: 659.25,
    F5: 698.46,
    G5: 783.99
  };

  var BEAT_SECONDS = 0.45; // 每拍时长，整体节奏从容
  var audioCtx = null;
  var songGain = null;      // 主音量（克制）
  var songNodes = [];       // 当前已调度的节点，用于停止
  var songToken = 0;        // 播放令牌，识别“自然结束”
  var songEndTimer = null;
  var songPlaying = false;

  function ensureAudio() {
    var AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    if (!audioCtx) {
      audioCtx = new AC();
      songGain = audioCtx.createGain();
      songGain.gain.value = 0.13; // 柔和、克制的整体音量
      songGain.connect(audioCtx.destination);
    }
    if (audioCtx.state === 'suspended') {
      audioCtx.resume();
    }
    return audioCtx;
  }

  // 用一个音：基频正弦 + 弱二倍频泛音，柔和温暖，无爆音包络
  function scheduleNote(ctx, freq, start, beats) {
    var dur = beats * BEAT_SECONDS;
    var end = start + dur;

    var osc1 = ctx.createOscillator();
    var osc2 = ctx.createOscillator();
    var g1 = ctx.createGain();
    var g2 = ctx.createGain();

    osc1.type = 'sine';
    osc1.frequency.value = freq;
    osc2.type = 'sine';
    osc2.frequency.value = freq * 2.003; // 轻微失谐，音色更暖

    g1.gain.setValueAtTime(0, start);
    g1.gain.linearRampToValueAtTime(0.55, start + 0.025);
    g1.gain.setValueAtTime(0.55, Math.max(start + 0.025, start + dur * 0.6));
    g1.gain.exponentialRampToValueAtTime(0.0008, end);

    g2.gain.setValueAtTime(0, start);
    g2.gain.linearRampToValueAtTime(0.09, start + 0.025);
    g2.gain.setValueAtTime(0.09, Math.max(start + 0.025, start + dur * 0.6));
    g2.gain.exponentialRampToValueAtTime(0.0008, end);

    osc1.connect(g1);
    g1.connect(songGain);
    osc2.connect(g2);
    g2.connect(songGain);

    osc1.start(start);
    osc2.start(start);
    osc1.stop(end + 0.05);
    osc2.stop(end + 0.05);

    songNodes.push(osc1, osc2, g1, g2);
  }

  function playSong() {
    var ctx = ensureAudio();
    if (!ctx) return false;

    stopSongNodes(); // 清掉上次可能残留的节点
    songToken += 1;
    var token = songToken;
    var t = ctx.currentTime + 0.08;

    SONG_MELODY.forEach(function (note) {
      scheduleNote(ctx, NOTE_FREQ[note[0]], t, note[1]);
      t += note[1] * BEAT_SECONDS;
    });

    // 自然播完时自动切回“播放”状态
    songEndTimer = window.setTimeout(function () {
      if (songToken === token) {
        setSongState(false);
      }
    }, (t - ctx.currentTime) * 1000 + 200);

    return true;
  }

  function stopSongNodes() {
    var now = 0;
    if (audioCtx) now = audioCtx.currentTime;
    songNodes.forEach(function (node) {
      try {
        if (node instanceof OscillatorNode) {
          node.stop(now + 0.02);
        }
        node.disconnect();
      } catch (err) {
        /* 节点可能已结束，忽略 */
      }
    });
    songNodes = [];
  }

  function setSongState(playing) {
    songPlaying = playing;
    var btn = qs('song-btn');
    if (!btn) return;
    btn.classList.toggle('is-playing', playing);
    btn.setAttribute('aria-pressed', playing ? 'true' : 'false');
    var label = qs('song-label');
    if (label) {
      label.textContent = playing ? '停止生日歌' : '播放生日歌';
    }
  }

  function toggleSong() {
    if (songPlaying) {
      stopSongNodes();
      window.clearTimeout(songEndTimer);
      songToken += 1; // 使自然结束回调失效
      setSongState(false);
      return;
    }
    if (playSong()) {
      setSongState(true);
    }
  }

  function initSong() {
    var btn = qs('song-btn');
    if (!btn) return;

    // 浏览器不支持 Web Audio 时禁用按钮，避免无响应
    var AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) {
      btn.disabled = true;
      var label = qs('song-label');
      if (label) label.textContent = '当前浏览器不支持音频';
      return;
    }

    btn.addEventListener('click', toggleSong);
  }

  /* ---------- 4. 吹蜡烛（首页） ----------
     原则：
     - 只在用户点击“吹蜡烛”按钮后，才请求麦克风权限；
       权限弹窗由用户手动选择“允许 / 拒绝”。
     - 麦克风可用：检测持续吹气（音量超过阈值约 200ms）→ 吹灭。
     - 麦克风不可用 / 被拒绝 / 浏览器不支持 / 超时未检测到吹气：
       自动降级，点击即可直接吹灭，功能不受影响。 */

  var BLOW_THRESHOLD = 0.07;   // 吹气音量阈值（RMS）
  var BLOW_STREAK = 12;        // 连续超过阈值的帧数（约 200ms）
  var BLOW_MAX_FRAMES = 720;   // 监听上限（约 12 秒），超时自动降级

  var blowStream = null;
  var blowSource = null;
  var blowRaf = 0;
  var blowListening = false;

  function initBlow() {
    var cake = qs('cake');
    var btn = qs('blow-btn');
    if (!cake || !btn) return;

    var hint = qs('blow-hint');

    function setHint(text) {
      if (hint) hint.textContent = text;
    }

    btn.addEventListener('click', function () {
      if (cake.classList.contains('is-out')) return;

      // 正在监听时再次点击 → 直接吹灭（可靠兜底）
      if (blowListening) {
        stopListening();
        blowOut(cake, btn, hint, 'tap');
        return;
      }

      setHint('正在请求麦克风权限——请在浏览器弹窗中选择「允许」');
      try {
        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
          throw new Error('not-supported');
        }
        navigator.mediaDevices
          .getUserMedia({ audio: true })
          .then(function (stream) {
            startListening(cake, btn, hint, stream);
          })
          .catch(function () {
            // 权限被拒绝或设备不可用 → 降级
            stopListening();
            blowOut(cake, btn, hint, 'fallback');
          });
      } catch (err) {
        stopListening();
        blowOut(cake, btn, hint, 'fallback');
      }
    });
  }

  function startListening(cake, btn, hint, stream) {
    var ctx = ensureAudio();
    if (!ctx) {
      stopListening();
      blowOut(cake, btn, hint, 'fallback');
      return;
    }

    blowStream = stream;
    blowListening = true;

    var source = ctx.createMediaStreamSource(stream);
    var analyser = ctx.createAnalyser();
    analyser.fftSize = 512;
    analyser.smoothingTimeConstant = 0.4;
    source.connect(analyser);
    blowSource = source;

    var data = new Uint8Array(analyser.fftSize);
    var streak = 0;
    var frames = 0;

    if (hint) {
      hint.textContent = '对着麦克风轻轻吹一口气…（再点一次按钮可直接吹灭）';
    }

    function tick() {
      if (!blowListening) return;

      analyser.getByteTimeDomainData(data);
      var sum = 0;
      for (var i = 0; i < data.length; i++) {
        var v = (data[i] - 128) / 128;
        sum += v * v;
      }
      var rms = Math.sqrt(sum / data.length);

      if (rms > BLOW_THRESHOLD) {
        streak += 1;
      } else {
        streak = 0;
      }
      frames += 1;

      if (streak >= BLOW_STREAK) {
        // 检测到持续吹气 → 熄灭
        stopListening();
        blowOut(cake, btn, hint, 'mic');
        return;
      }
      if (frames >= BLOW_MAX_FRAMES) {
        // 长时间未检测到吹气 → 温和降级
        stopListening();
        blowOut(cake, btn, hint, 'timeout');
        return;
      }
      blowRaf = window.requestAnimationFrame(tick);
    }

    blowRaf = window.requestAnimationFrame(tick);
  }

  function stopListening() {
    blowListening = false;
    window.cancelAnimationFrame(blowRaf);
    if (blowSource) {
      try {
        blowSource.disconnect();
      } catch (err) {
        /* 忽略 */
      }
      blowSource = null;
    }
    if (blowStream) {
      blowStream.getTracks().forEach(function (track) {
        track.stop(); // 立刻释放麦克风
      });
      blowStream = null;
    }
  }

  function blowOut(cake, btn, hint, reason) {
    cake.classList.add('is-out');
    spawnBurst(cake.closest('.cake-scene') || cake.parentElement);

    btn.disabled = true;
    var label = qs('blow-label');
    if (label) label.textContent = '已吹灭';

    var text = {
      mic: '听到了你的吹气——蜡烛熄灭 ✨',
      tap: '轻触即灭——蜡烛熄灭 ✨',
      fallback: '未检测到可用麦克风，指尖代劳——蜡烛熄灭 ✨',
      timeout: '风没有来，愿望先到了——蜡烛熄灭 ✨'
    }[reason] || '蜡烛熄灭 ✨';

    if (hint) hint.textContent = text;
  }

  // 熄灭后的光点庆祝：在蛋糕周围升起一簇暖色光点
  function spawnBurst(scene) {
    if (!scene) return;
    var colors = ['#d9b46f', '#e8b98a', '#c98d7a', '#ffe9bd', '#f7ead8'];
    for (var i = 0; i < 16; i++) {
      (function () {
        var dot = document.createElement('span');
        dot.className = 'burst-dot';
        dot.style.left = 40 + Math.random() * 20 + '%';
        dot.style.top = 6 + Math.random() * 26 + '%';
        dot.style.setProperty('--dot', colors[Math.floor(Math.random() * colors.length)]);
        dot.style.setProperty('--dx', Math.round(Math.random() * 140 - 70) + 'px');
        dot.style.setProperty('--dy', -Math.round(50 + Math.random() * 110) + 'px');
        dot.style.animationDelay = (Math.random() * 0.25).toFixed(2) + 's';
        scene.appendChild(dot);
        window.setTimeout(function () {
          dot.remove();
        }, 1800);
      })();
    }
  }

  /* ---------- 5. 许愿（page2） ----------
     原则：纯前端即时反馈。
     不发送网络请求、不保存愿望内容、不写 localStorage。
     v4 动画「星愿升空」：
       1. 愿望文字逐字浮现（暖金微光）；
       2. 一颗暖金星星携光柱缓缓升起，在顶点绽放为光环；
       3. 暖色光尘环绕升起；
       4. 卡片呼吸微光，结果文案渐显。
     本次会话内锁定许愿（模块内存变量，刷新即恢复）。 */

  var WISH_MAX = 60;

  function initWish() {
    var form = qs('wish-form');
    var input = qs('wish-input');
    if (!form || !input) return;

    var counter = qs('wish-counter');
    var hint = qs('wish-hint');
    var card = qs('wish-card');
    var stage = qs('wish-stage');
    var result = qs('wish-result');
    var btn = qs('wish-btn');
    var btnLabel = qs('wish-btn-label');
    var echo = qs('wish-echo');
    var launch = qs('wish-launch');

    var granting = false;
    var wishUsed = false; // 本次会话只许一次愿（不持久化）
    var DEFAULT_HINT = '愿望在这一刻闪亮，终会达成';

    function updateCounter() {
      if (!counter) return;
      var len = input.value.length;
      counter.textContent = len + ' / ' + WISH_MAX;
      counter.classList.toggle('is-full', len >= WISH_MAX);
    }

    input.addEventListener('input', function () {
      updateCounter();
      if (input.value.length > 0 && hint) {
        hint.classList.remove('is-error');
        hint.textContent = DEFAULT_HINT;
      }
    });

    function finishWish() {
      granting = false;
      if (result) result.classList.add('is-shown'); // 结果文案渐显
      if (btnLabel) btnLabel.textContent = '愿望已许下';
      // 输入框与按钮保持禁用：本次会话内不能再次许愿；
      // 不做任何持久化，刷新页面或重新进入网站即可再次许愿。
    }

    form.addEventListener('submit', function (e) {
      e.preventDefault();
      if (granting || wishUsed) return;

      var text = input.value.trim();

      // 空输入：页面内温和提示，不用 alert
      if (!text) {
        if (hint) {
          hint.textContent = '先写下一点什么，再许愿吧 ✨';
          hint.classList.add('is-error');
        }
        input.focus();
        return;
      }

      wishUsed = true;
      granting = true;
      if (btn) btn.disabled = true;
      input.disabled = true;
      if (card) card.classList.add('is-granted', 'is-wishing');
      // 输入内容只存在于当前页面，不做任何存储或发送

      // 减少动态偏好：跳过动画，直接显示文字与结果
      if (REDUCED_MOTION) {
        renderEcho(text, echo);
        window.setTimeout(finishWish, 300);
        return;
      }

      // 时间轴：文字逐字浮现(0ms) → 星升空(150ms) → 光尘(250ms)
      //        → 结果渐显(2400ms) → 呼吸微光收尾(3600ms)
      renderEcho(text, echo);
      window.setTimeout(function () {
        if (launch) launch.classList.add('is-active');
      }, 150);
      window.setTimeout(function () {
        spawnWishMotes(stage, 18);
      }, 250);
      window.setTimeout(finishWish, 2400);
      window.setTimeout(function () {
        if (card) card.classList.remove('is-wishing');
        if (launch) launch.classList.remove('is-active');
      }, 3600);
    });

    updateCounter();
  }

  // 愿望文字逐字浮现（按码点拆分，emoji 也不会被拆坏）
  function renderEcho(text, echo) {
    if (!echo) return;
    echo.textContent = '';
    echo.classList.add('is-shown');
    Array.from(text).forEach(function (ch, i) {
      var s = document.createElement('span');
      s.textContent = ch === ' ' ? '\u00A0' : ch;
      s.style.setProperty('--i', i);
      echo.appendChild(s);
    });
  }

  // 暖色光尘：许愿时缓缓升起（克制数量，不循环）
  function spawnWishMotes(stage, count) {
    if (!stage) return;
    var colors = ['#d9b46f', '#e8b98a', '#c98d7a', '#ffe9c4'];
    for (var i = 0; i < count; i++) {
      (function () {
        var m = document.createElement('span');
        m.className = 'wish-mote';
        m.style.left = (12 + Math.random() * 76).toFixed(1) + '%';
        m.style.bottom = (2 + Math.random() * 18).toFixed(1) + '%';
        m.style.setProperty('--m', (1.5 + Math.random() * 2.2).toFixed(1) + 'px');
        m.style.setProperty('--dot', colors[Math.floor(Math.random() * colors.length)]);
        m.style.setProperty('--rise', (2.4 + Math.random() * 1.6).toFixed(2) + 's');
        m.style.setProperty('--delay', (Math.random() * 0.8).toFixed(2) + 's');
        m.style.setProperty('--sway', Math.round(Math.random() * 60 - 30) + 'px');
        stage.appendChild(m);
        window.setTimeout(function () {
          m.remove();
        }, 5600);
      })();
    }
  }

  /* ---------- 6. 首页开场庆祝：彩带 + 暖金光点 ----------
     页面打开即触发一次，约 10 秒自然结束，不循环。
     彩带层 pointer-events: none，绝不遮挡任何按钮。
     减少动态偏好开启时：完全跳过。 */

  function initCelebration() {
    if (REDUCED_MOTION) return; // 用户偏好减少动态 → 取消彩带
    var cake = qs('cake');
    if (!cake) return;          // 仅首页

    // 1) 全屏彩带层（约 8 秒内陆续飘落，随后自然落完）
    var layer = document.createElement('div');
    layer.className = 'confetti-layer';
    layer.setAttribute('aria-hidden', 'true');
    document.body.appendChild(layer);

    var COLORS = ['#d9b46f', '#e8b98a', '#c98d7a', '#f7ead8', '#f2d9a4'];
    var PIECE_TOTAL = 46;
    var SPAWN_UNTIL = Date.now() + 8000; // 最后约 2 秒留给彩带飘完
    var spawned = 0;

    var spawnTimer = window.setInterval(function () {
      if (spawned >= PIECE_TOTAL || Date.now() > SPAWN_UNTIL) {
        window.clearInterval(spawnTimer);
        // 等最后一片彩带落定后移除整层（不循环）
        window.setTimeout(function () {
          if (layer.parentNode) layer.parentNode.removeChild(layer);
        }, 4600);
        return;
      }
      spawnPiece(layer, COLORS);
      spawned += 1;
    }, 180);

    // 2) 蛋糕周围升起少量暖金光点（克制）
    var scene = cake.closest('.cake-scene') || cake.parentElement;
    for (var i = 0; i < 14; i++) {
      (function (idx) {
        window.setTimeout(function () {
          if (!scene || !scene.isConnected) return;
          var d = document.createElement('span');
          d.className = 'festival-dot';
          d.style.left = (30 + Math.random() * 40).toFixed(1) + '%';
          d.style.bottom = (10 + Math.random() * 30).toFixed(1) + '%';
          d.style.setProperty('--dot', COLORS[idx % COLORS.length]);
          d.style.setProperty('--rise', (2.2 + Math.random() * 1.4).toFixed(2) + 's');
          d.style.setProperty('--dx', Math.round(Math.random() * 120 - 60) + 'px');
          scene.appendChild(d);
          window.setTimeout(function () {
            d.remove();
          }, 4600);
        }, idx * 500);
      })(i);
    }
  }

  function spawnPiece(layer, colors) {
    var p = document.createElement('span');
    p.className = 'confetti-piece';
    if (Math.random() < 0.35) p.classList.add('is-dot');
    var w = p.classList.contains('is-dot') ? 6 + Math.random() * 4 : 5 + Math.random() * 5;
    var h = p.classList.contains('is-dot') ? w : 12 + Math.random() * 10;
    p.style.width = w.toFixed(0) + 'px';
    p.style.height = h.toFixed(0) + 'px';
    p.style.left = (Math.random() * 100).toFixed(1) + '%';
    p.style.background = colors[Math.floor(Math.random() * colors.length)];
    p.style.setProperty('--sway', Math.round(Math.random() * 70 - 35) + 'px');
    p.style.setProperty('--fall', (2.8 + Math.random() * 1.6).toFixed(2) + 's');
    p.style.setProperty('--rot', Math.round(Math.random() * 560 - 280) + 'deg');
    layer.appendChild(p);
    window.setTimeout(function () {
      p.remove();
    }, 5200);
  }

  /* ---------- 收尾：统一停止声音与麦克风 ---------- */

  function stopAllAudio() {
    stopListening();
    stopSongNodes();
    window.clearTimeout(songEndTimer);
    songToken += 1;
    setSongState(false);
  }

  /* ---------- 启动 ---------- */

  function init() {
    // 每个模块独立 try/catch：任一模块出错都不影响其他功能，
    // 且页面淡入一定执行，不会白屏。
    initTransitions();

    try {
      initBlessings();
    } catch (err) { /* 记录但不中断 */ }

    try {
      initSong();
    } catch (err) { /* 记录但不中断 */ }

    try {
      initBlow();
    } catch (err) { /* 记录但不中断 */ }

    try {
      initWish();
    } catch (err) { /* 记录但不中断 */ }

    try {
      initCelebration();
    } catch (err) { /* 记录但不中断 */ }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
