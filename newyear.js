// Новогоднее оформление: падающий снег и Дед Мороз с мешком подарков, который ходит по низу экрана.
// Слой лежит поверх страницы, но не перехватывает клики (pointer-events:none), не печатается и ставится на паузу,
// когда вкладка скрыта. Выключается кнопкой в шапке (выбор запоминается в браузере); при включённой в системе
// настройке «уменьшить движение» по умолчанию выключено.
(function () {
  'use strict';
  var KEY = 'mdr_newyear';
  var reduce = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  function getPref() {
    try { var v = localStorage.getItem(KEY); if (v === 'on' || v === 'off') return v; } catch (e) {}
    return reduce ? 'off' : 'on';
  }
  function setPref(v) { try { localStorage.setItem(KEY, v); } catch (e) {} }

  var SPEED = 95; // скорость Деда Мороза, px/с: от неё зависит время прохода по экрану
  var css = [
    '#nyLayer{position:fixed;left:0;top:0;width:100%;height:100%;pointer-events:none;z-index:40;overflow:hidden;}',
    '#nySnow{position:absolute;left:0;top:0;width:100%;height:100%;}',
    '#nySanta{position:absolute;left:0;bottom:0;width:190px;height:180px;will-change:transform;animation:nyWalk 36s linear infinite;}',
    '#nySanta svg{width:100%;height:100%;overflow:visible;}',
    '#nySanta *{transform-box:view-box;}',
    // шаг: полный цикл 0,9 с — бедро качается, колено сгибается при выносе ноги вперёд, руки и мешок раскачиваются навстречу шагу
    '#nySanta .bob{animation:nyBob .9s ease-in-out infinite;}',
    '#nySanta .thigh{transform-origin:96px 112px;animation:nyThigh .9s ease-in-out infinite;}',
    '#nySanta .shin{transform-origin:96px 142px;animation:nyShin .9s linear infinite;}',
    '#nySanta .back .thigh,#nySanta .back .shin{animation-delay:-.45s;}',
    '#nySanta .armF{transform-origin:112px 72px;animation:nyArmF .9s ease-in-out infinite;}',
    '#nySanta .bagSwing{transform-origin:66px 66px;animation:nyBag .9s ease-in-out infinite;}',
    '#nySanta .hatTail{transform-origin:86px 22px;animation:nyTail .9s ease-in-out infinite;}',
    '#nySanta .beard{transform-origin:98px 52px;animation:nyBeard .9s ease-in-out infinite;}',
    '@keyframes nyWalk{0%{transform:translateX(-210px) scaleX(1);}46%{transform:translateX(calc(100vw + 30px)) scaleX(1);}46.01%{transform:translateX(calc(100vw + 30px)) scaleX(-1);}92%{transform:translateX(-210px) scaleX(-1);}100%{transform:translateX(-210px) scaleX(-1);}}',
    '@keyframes nyBob{0%,50%,100%{transform:translateY(0);}25%,75%{transform:translateY(-3.5px);}}',
    '@keyframes nyThigh{0%,100%{transform:rotate(-27deg);}50%{transform:rotate(27deg);}}',
    '@keyframes nyShin{0%,48%{transform:rotate(0deg);}70%{transform:rotate(60deg);}100%{transform:rotate(0deg);}}',
    '@keyframes nyArmF{0%,100%{transform:rotate(20deg);}50%{transform:rotate(-20deg);}}',
    '@keyframes nyBag{0%,100%{transform:rotate(3deg);}50%{transform:rotate(-3deg);}}',
    '@keyframes nyTail{0%,100%{transform:rotate(-7deg);}50%{transform:rotate(7deg);}}',
    '@keyframes nyBeard{0%,50%,100%{transform:rotate(0deg);}25%,75%{transform:rotate(-2.5deg);}}',
    '@media print{#nyLayer{display:none !important;}}',
  ].join('\n');

  // нога: бедро (поворот в бедре) + голень с сапогом (поворот в колене); вторая нога сдвинута по фазе на полцикла
  function leg(cls, pants, cuff) {
    return '<g class="' + cls + '"><g class="thigh">' +
      '<path d="M88 108 H105 L103 144 H90 Z" fill="' + pants + '"/>' +
      '<g class="shin">' +
        '<path d="M90 142 H103 L102 170 H91 Z" fill="' + pants + '"/>' +
        '<rect x="88.5" y="162" width="16.5" height="9" rx="4.5" fill="' + cuff + '"/>' +
        '<path d="M90 168 H103 L105 175 Q112 176 114 180 Q114 183 110 183 H90 Q86 183 86 179 Z" fill="url(#nyBoot)"/>' +
        '<path d="M92 178 H110" stroke="#5a5a62" stroke-width="1.2" stroke-linecap="round" opacity=".7"/>' +
      '</g></g></g>';
  }

  // Дед Мороз смотрит вправо; при обратном проходе зеркалится (scaleX(-1) в анимации ходьбы)
  var SANTA_SVG = '<svg viewBox="0 0 200 190" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">' +
    '<defs>' +
      '<linearGradient id="nyCoat" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#ee4a3e"/><stop offset="1" stop-color="#b3221a"/></linearGradient>' +
      '<linearGradient id="nyPants" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#d93a30"/><stop offset="1" stop-color="#a51e17"/></linearGradient>' +
      '<linearGradient id="nyPantsB" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#b92b22"/><stop offset="1" stop-color="#8e1913"/></linearGradient>' +
      '<linearGradient id="nySkin" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffe0c8"/><stop offset="1" stop-color="#f2b996"/></linearGradient>' +
      '<linearGradient id="nyFur" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffffff"/><stop offset="1" stop-color="#dfe4ee"/></linearGradient>' +
      '<linearGradient id="nyBag" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#c58a50"/><stop offset="1" stop-color="#7a4d25"/></linearGradient>' +
      '<linearGradient id="nyBoot" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#43434a"/><stop offset="1" stop-color="#141416"/></linearGradient>' +
    '</defs>' +
    '<ellipse cx="98" cy="184" rx="46" ry="4.5" fill="#000" opacity=".28"/>' +
    '<g class="bob">' +
      // мешок с подарками на спине
      '<g class="bagSwing">' +
        '<g transform="rotate(-12 34 44)"><rect x="18" y="26" width="24" height="22" rx="2.5" fill="#2e9e5b"/><rect x="27" y="26" width="6" height="22" fill="#f4d03f"/><rect x="18" y="34" width="24" height="5" fill="#f4d03f"/>' +
          '<path d="M30 26 q-9 -9 -13 -2 q4 6 13 2 M30 26 q9 -9 13 -2 q-4 6 -13 2" fill="#f4d03f"/></g>' +
        '<g transform="rotate(14 54 40)"><rect x="42" y="28" width="20" height="20" rx="2.5" fill="#4f8ef7"/><rect x="50" y="28" width="5" height="20" fill="#fff"/><rect x="42" y="36" width="20" height="5" fill="#fff"/>' +
          '<path d="M52.5 28 q-8 -8 -11 -1 q4 5 11 1 M52.5 28 q8 -8 11 -1 q-4 5 -11 1" fill="#fff"/></g>' +
        '<path d="M60 52 C56 36 62 26 70 20" fill="none" stroke="#fff" stroke-width="3.6" stroke-linecap="round"/><path d="M60 52 C56 36 62 26 70 20" fill="none" stroke="#e23d33" stroke-width="3.6" stroke-linecap="round" stroke-dasharray="4 4"/>' +
        '<path d="M52 58 C28 50 4 68 7 100 C10 134 50 144 68 120 C80 104 74 76 64 60 Z" fill="url(#nyBag)"/>' +
        '<path d="M16 84 C22 100 20 118 30 130 M36 70 C42 90 40 112 48 134" fill="none" stroke="#6a4220" stroke-width="1.6" opacity=".55" stroke-linecap="round"/>' +
        '<path d="M14 104 l4 0 m3 0 l4 0 m3 0 l4 0" stroke="#5e3a1c" stroke-width="1.3" stroke-linecap="round" opacity=".6"/>' +
        '<path d="M50 60 C58 68 66 68 70 62" fill="none" stroke="#5a3a1c" stroke-width="4" stroke-linecap="round"/>' +
        '<ellipse cx="53" cy="64" rx="5" ry="3" fill="#e23d33" transform="rotate(-20 53 64)"/><ellipse cx="62" cy="68" rx="5" ry="3" fill="#e23d33" transform="rotate(20 62 68)"/><circle cx="58" cy="66" r="2.4" fill="#b3221a"/>' +
        // рука, придерживающая мешок
        '<path d="M92 70 Q80 64 66 64" fill="none" stroke="#c42c23" stroke-width="12" stroke-linecap="round"/>' +
        '<rect x="60" y="56" width="8" height="16" rx="4" fill="url(#nyFur)"/><circle cx="60" cy="64" r="6.5" fill="#fff" stroke="#dfe4ee"/>' +
      '</g>' +
      // задняя нога
      leg('back', 'url(#nyPantsB)', '#e9edf5') +
      // туловище
      '<path d="M76 74 C68 96 70 116 80 124 L116 124 C128 112 128 88 118 70 C106 62 88 62 76 74 Z" fill="url(#nyCoat)"/>' +
      '<path d="M110 72 C122 92 120 112 112 122" fill="none" stroke="#8e1913" stroke-width="3" opacity=".25" stroke-linecap="round"/>' +
      '<path d="M94 64 H101 V122 H94 Z" fill="url(#nyFur)"/>' +
      '<g fill="#fff" stroke="#dfe4ee" stroke-width=".8"><circle cx="83" cy="124" r="5.4"/><circle cx="92" cy="125" r="5.6"/><circle cx="101" cy="125.5" r="5.6"/><circle cx="110" cy="124" r="5.4"/><rect x="82" y="116" width="30" height="8"/></g>' +
      '<rect x="74" y="94" width="48" height="9" fill="#1d1d21"/><rect x="89" y="91.5" width="15" height="14" rx="3" fill="#f4d03f" stroke="#c9a61c"/><rect x="92.5" y="95.5" width="8" height="6" rx="1.5" fill="#1d1d21"/>' +
      '<circle cx="97.5" cy="80" r="1.8" fill="#8e1913"/><circle cx="97.5" cy="108" r="1.8" fill="#8e1913"/>' +
      // передняя нога
      leg('front', 'url(#nyPants)', '#fff') +
      // передняя рука
      '<g class="armF">' +
        '<path d="M110 72 Q118 90 118 100" fill="none" stroke="#c42c23" stroke-width="12.5" stroke-linecap="round"/>' +
        '<rect x="110" y="92" width="16" height="8" rx="4" fill="url(#nyFur)"/><circle cx="118.5" cy="106" r="6.5" fill="#fff" stroke="#dfe4ee"/>' +
      '</g>' +
      // голова
      '<g>' +
        '<ellipse cx="98" cy="47" rx="16" ry="15" fill="url(#nySkin)"/>' +
        '<circle cx="87" cy="54" r="4.2" fill="#f08a8a" opacity=".55"/><circle cx="110" cy="54" r="4.2" fill="#f08a8a" opacity=".55"/>' +
        '<circle cx="106" cy="45" r="3.4" fill="#fff"/><circle cx="92" cy="45" r="3.4" fill="#fff"/><circle cx="107.3" cy="45.4" r="1.7" fill="#1e2a44"/><circle cx="93.3" cy="45.4" r="1.7" fill="#1e2a44"/>' +
        '<circle cx="106" cy="45" r="6.2" fill="none" stroke="#d4a72c" stroke-width="1.3"/><circle cx="92" cy="45" r="6.2" fill="none" stroke="#d4a72c" stroke-width="1.3"/><path d="M98 45 q0 -2 2 -2" fill="none" stroke="#d4a72c" stroke-width="1.2"/>' +
        '<path d="M86 38 q6 -4 12 -1 M100 37 q7 -3 13 1" fill="none" stroke="#fff" stroke-width="3.2" stroke-linecap="round"/>' +
        '<circle cx="111" cy="52" r="3.8" fill="#ee7a6f"/><circle cx="110" cy="51" r="1.2" fill="#fff" opacity=".7"/>' +
        // борода (качается при шаге)
        '<g class="beard">' +
          '<path d="M80 50 C74 70 84 88 100 88 C116 88 124 70 116 50 C110 62 88 62 80 50 Z" fill="url(#nyFur)" stroke="#dfe4ee" stroke-width=".8"/>' +
          '<path d="M86 66 q4 6 8 2 M96 72 q5 6 9 1 M102 64 q5 5 9 0" fill="none" stroke="#cfd6e4" stroke-width="1.3" stroke-linecap="round"/>' +
        '</g>' +
        '<path d="M90 58 Q98 52 107 56 Q110 62 103 62 Q98 59 94 62 Q87 63 90 58 Z" fill="#fff" stroke="#dfe4ee" stroke-width=".8"/>' +
        '<ellipse cx="102" cy="64.5" rx="3.2" ry="1.7" fill="#7a2a2a"/>' +
        // шапка: околыш из меха, колпак и хвост с помпоном
        '<g class="hatTail"><path d="M88 26 C78 12 64 16 58 34" fill="none" stroke="#d6352b" stroke-width="13" stroke-linecap="round"/><circle cx="57" cy="38" r="8" fill="url(#nyFur)" stroke="#dfe4ee" stroke-width=".8"/></g>' +
        '<path d="M82 38 C82 18 96 7 112 10 C122 13 126 26 125 38 Z" fill="#e23d33"/>' +
        '<path d="M108 12 C118 18 120 28 119 36" fill="none" stroke="#b3221a" stroke-width="3" opacity=".4" stroke-linecap="round"/>' +
        '<rect x="79" y="32" width="48" height="12" rx="6" fill="url(#nyFur)" stroke="#dfe4ee" stroke-width=".8"/>' +
      '</g>' +
    '</g>' +
    '</svg>';

  var layer = null, canvas = null, ctx = null, santa = null, raf = 0, flakes = [], w = 0, h = 0, last = 0, visible = true;

  // время одного прохода «туда и обратно» зависит от ширины окна, чтобы шаг не «скользил» на широких экранах
  function setWalkSpeed() {
    if (!santa) return;
    var width = window.innerWidth || 1280;
    var seconds = Math.max(18, (width + 240) / (0.46 * SPEED));
    santa.style.animationDuration = seconds.toFixed(1) + 's';
  }
  // (пере)засеять снег по текущему размеру окна
  function seed() {
    var count = Math.max(40, Math.min(110, Math.round(w * h / 16000)));
    flakes = []; for (var i = 0; i < count; i++) flakes.push(makeFlake(true));
  }
  function resize() {
    if (!canvas) return;
    var dpr = Math.min(window.devicePixelRatio || 1, 2), wasEmpty = !w || !h;
    w = window.innerWidth; h = window.innerHeight;
    canvas.width = Math.max(1, Math.round(w * dpr)); canvas.height = Math.max(1, Math.round(h * dpr));
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (wasEmpty && w && h) seed(); // окно стало иметь размер после запуска — рассыпаем снег заново
    setWalkSpeed();
  }
  function makeFlake(randomY) {
    var big = Math.random() < 0.28;
    return {
      x: Math.random() * w, y: randomY ? Math.random() * h : -12,
      r: big ? 5 + Math.random() * 4 : 1.2 + Math.random() * 2.2,
      speed: big ? 22 + Math.random() * 22 : 28 + Math.random() * 38,
      drift: 8 + Math.random() * 18, phase: Math.random() * Math.PI * 2, sway: 0.5 + Math.random() * 0.9,
      star: big, rot: Math.random() * Math.PI, spin: (Math.random() - 0.5) * 0.8,
      alpha: 0.55 + Math.random() * 0.4,
    };
  }
  function drawStar(f) {
    ctx.save(); ctx.translate(f.x, f.y); ctx.rotate(f.rot);
    ctx.strokeStyle = 'rgba(255,255,255,' + f.alpha + ')'; ctx.lineWidth = 1.2; ctx.lineCap = 'round';
    ctx.beginPath();
    for (var i = 0; i < 3; i++) {
      var a = i * Math.PI / 3, dx = Math.cos(a) * f.r, dy = Math.sin(a) * f.r;
      ctx.moveTo(-dx, -dy); ctx.lineTo(dx, dy);
      // «веточки» на концах лучей
      var bx = Math.cos(a) * f.r * 0.62, by = Math.sin(a) * f.r * 0.62, nx = -Math.sin(a) * f.r * 0.28, ny = Math.cos(a) * f.r * 0.28;
      ctx.moveTo(bx + nx, by + ny); ctx.lineTo(dx, dy); ctx.lineTo(bx - nx, by - ny);
      ctx.moveTo(-bx + nx, -by + ny); ctx.lineTo(-dx, -dy); ctx.lineTo(-bx - nx, -by - ny);
    }
    ctx.stroke(); ctx.restore();
  }
  function frame(ts) {
    raf = requestAnimationFrame(frame);
    if (!visible) { last = ts; return; }
    if (!w || !h || w !== window.innerWidth || h !== window.innerHeight) { resize(); if (!w || !h) return; }
    var dt = Math.min((ts - (last || ts)) / 1000, 0.05); last = ts;
    ctx.clearRect(0, 0, w, h);
    for (var i = 0; i < flakes.length; i++) {
      var f = flakes[i];
      f.y += f.speed * dt; f.phase += f.sway * dt; f.x += Math.sin(f.phase) * f.drift * dt; f.rot += f.spin * dt;
      if (f.y > h + 12) { flakes[i] = makeFlake(false); flakes[i].x = Math.random() * w; continue; }
      if (f.x < -12) f.x = w + 12; else if (f.x > w + 12) f.x = -12;
      if (f.star) { drawStar(f); }
      else { ctx.fillStyle = 'rgba(255,255,255,' + f.alpha + ')'; ctx.beginPath(); ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2); ctx.fill(); }
    }
  }
  function onVisibility() { visible = !document.hidden; }

  function start() {
    if (layer) return;
    if (!document.getElementById('nyStyle')) {
      var st = document.createElement('style'); st.id = 'nyStyle'; st.textContent = css; document.head.appendChild(st);
    }
    layer = document.createElement('div'); layer.id = 'nyLayer'; layer.setAttribute('aria-hidden', 'true');
    canvas = document.createElement('canvas'); canvas.id = 'nySnow'; layer.appendChild(canvas);
    santa = document.createElement('div'); santa.id = 'nySanta'; santa.innerHTML = SANTA_SVG; layer.appendChild(santa);
    document.body.appendChild(layer);
    w = 0; h = 0;
    ctx = canvas.getContext('2d'); resize(); if (!(w && h)) flakes = [];
    setWalkSpeed();
    window.addEventListener('resize', resize); document.addEventListener('visibilitychange', onVisibility);
    visible = !document.hidden; last = 0; raf = requestAnimationFrame(frame);
  }
  function stop() {
    if (!layer) return;
    cancelAnimationFrame(raf); raf = 0;
    window.removeEventListener('resize', resize); document.removeEventListener('visibilitychange', onVisibility);
    layer.remove(); layer = canvas = ctx = santa = null; flakes = [];
  }

  function addToggle() {
    var right = document.querySelector('.topbar .right'), logout = document.getElementById('btnLogout');
    if (!right || document.getElementById('btnNewYear')) return;
    var btn = document.createElement('button');
    btn.className = 'btn secondary small'; btn.id = 'btnNewYear';
    function paint() { var on = !!layer; btn.textContent = on ? '🎅 Выключить' : '🎅 Включить'; btn.title = on ? 'Выключить снег и Деда Мороза' : 'Включить снег и Деда Мороза'; }
    btn.addEventListener('click', function () { if (layer) { stop(); setPref('off'); } else { start(); setPref('on'); } paint(); });
    right.insertBefore(btn, logout || null); paint();
  }

  // оформление работает только в новогодний период: с 1 декабря по 7 января включительно (по часам браузера),
  // потом само пропадает вместе с кнопкой в шапке и возвращается в декабре следующего года
  function inSeason() {
    var d = new Date(), m = d.getMonth() + 1, day = d.getDate();
    return m === 12 || (m === 1 && day <= 7);
  }
  function init() {
    if (!inSeason()) return;
    if (getPref() === 'on') start();
    addToggle();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
