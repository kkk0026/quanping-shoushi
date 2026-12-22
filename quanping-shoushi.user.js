// ==UserScript==
// @name         全屏手势（双指双击 · 可拖动小圆点）
// @namespace    local.fullscreen.gesture
// @version      1.1.5
// @description  双指双击切换网页全屏；半透明可拖动小圆点；可选白名单模式（默认关闭，关闭时全站可用）
// @author       local
// @match        *://*/*
// @run-at       document-start
// @noframes
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @homepageURL  https://github.com/kkk0026/quanping-shoushi
// @updateURL    https://raw.githubusercontent.com/kkk0026/quanping-shoushi/main/quanping-shoushi.user.js
// @downloadURL  https://raw.githubusercontent.com/kkk0026/quanping-shoushi/main/quanping-shoushi.user.js
// ==/UserScript==

(function () {
    'use strict';

    /* =========================================================
       配置
       ---------------------------------------------------------
       whitelistMode  false = 全站可用双指双击全屏（默认）
                      true  = 只有白名单里的网址可用
       whitelist      一行一条，支持：
                        example.com          （含子域名）
                        *.example.com        （只匹配子域名）
                        example.com/chat     （仅该路径前缀）
       dot            是否显示小圆点（半透明、可拖动）
       dotOpacity     小圆点透明度 0.1 ~ 0.9
       dotSize        小圆点直径 36 ~ 96（默认 56）
       dotPos         小圆点位置（拖动后自动记住）
       ========================================================= */

    var DEFAULTS = {
        whitelistMode: false,
        whitelist: [],
        dot: true,
        dotOpacity: 0.55,
        dotSize: 56,
        dotPos: null,
        cfgVer: 2
    };

    var STORE_KEY = 'fsg_config_v1';
    var configExisted = false;
    var cfg = loadConfig();
    var gestureEnabled = false;
    var panelOpen = false;

    /* ---------------- 配置读写 ---------------- */

    function loadConfig() {
        var raw = '';
        try {
            raw = typeof GM_getValue === 'function'
                ? GM_getValue(STORE_KEY, '')
                : (localStorage.getItem(STORE_KEY) || '');
        } catch (e) { raw = ''; }
        configExisted = !!raw;
        var obj = {};
        try { obj = raw ? JSON.parse(raw) : {}; } catch (e) { obj = {}; }
        var out = {};
        for (var k in DEFAULTS) {
            out[k] = (obj[k] === undefined) ? DEFAULTS[k] : obj[k];
        }
        if (!Array.isArray(out.whitelist)) out.whitelist = [];
        out.dotSize = Math.min(96, Math.max(36, Number(out.dotSize) || 56));
        // 旧版本（1.0.0）默认圆点透明度 0.35 太淡，升级时自动调亮一次
        if (Number(obj.cfgVer || 1) < 2) {
            out.dotOpacity = DEFAULTS.dotOpacity;
            out.cfgVer = 2;
        }
        return out;
    }

    function saveConfig() {
        var raw = JSON.stringify(cfg);
        try {
            if (typeof GM_setValue === 'function') GM_setValue(STORE_KEY, raw);
            else localStorage.setItem(STORE_KEY, raw);
        } catch (e) { /* 忽略存储失败 */ }
    }

    /* ---------------- 白名单匹配 ---------------- */

    function normalizeEntry(entry) {
        return String(entry || '').trim()
            .replace(/^https?:\/\//i, '')
            .replace(/\/+$/, '');
    }

    function ruleMatch(rule) {
        rule = normalizeEntry(rule).toLowerCase();
        if (!rule) return false;
        var host = location.hostname.toLowerCase();
        var path = (location.pathname + location.search).toLowerCase();
        var slash = rule.indexOf('/');
        var ruleHost = slash > -1 ? rule.slice(0, slash) : rule;
        var rulePath = slash > -1 ? rule.slice(slash) : '';
        var hostOk;
        if (ruleHost.slice(0, 2) === '*.') {
            hostOk = host === ruleHost.slice(2) || host.slice(-(ruleHost.length - 1)) === ruleHost.slice(1);
        } else {
            hostOk = host === ruleHost || host.slice(-(ruleHost.length + 1)) === '.' + ruleHost;
        }
        if (!hostOk) return false;
        if (!rulePath) return true;
        return path.indexOf(rulePath) === 0;
    }

    function siteAllowed() {
        if (!cfg.whitelistMode) return true;
        for (var i = 0; i < cfg.whitelist.length; i++) {
            if (ruleMatch(cfg.whitelist[i])) return true;
        }
        return false;
    }

    function siteInWhitelist() {
        for (var i = 0; i < cfg.whitelist.length; i++) {
            if (ruleMatch(cfg.whitelist[i])) return true;
        }
        return false;
    }

    /* ---------------- 全屏控制 ---------------- */

    function fullscreenElement() {
        return document.fullscreenElement || document.webkitFullscreenElement ||
            document.mozFullScreenElement || document.msFullscreenElement || null;
    }

    function requestFullscreen() {
        var el = document.documentElement;
        var fn = el.requestFullscreen || el.webkitRequestFullscreen ||
            el.mozRequestFullScreen || el.msRequestFullscreen;
        if (!fn) { toast('当前浏览器不支持网页全屏'); return; }
        var ret;
        try {
            ret = fn.call(el, { navigationUI: 'hide' });
        } catch (e) {
            try { ret = fn.call(el); } catch (e2) { toast('全屏被浏览器拒绝'); return; }
        }
        if (ret && typeof ret.catch === 'function') {
            ret.catch(function () { /* 用户手势不足时会被拒绝，静默处理 */ });
        }
    }

    function exitFullscreen() {
        var fn = document.exitFullscreen || document.webkitExitFullscreen ||
            document.mozCancelFullScreen || document.msExitFullscreen;
        if (!fn) return;
        try {
            var ret = fn.call(document);
            if (ret && typeof ret.catch === 'function') ret.catch(function () { });
        } catch (e) { /* 忽略 */ }
    }

    function toggleFullscreen() {
        if (fullscreenElement()) exitFullscreen();
        else requestFullscreen();
        setTimeout(refreshDotLook, 120);
    }

    /* ---------------- 双指双击手势 ---------------- */

    var firstFingerAt = 0;   // 第一根手指落下的时间
    var pairDown = null;     // 双指按下时的信息
    var lastTap = null;      // 上一次双指轻点
    var cooldownUntil = 0;   // 触发后的冷却时间
    var lastTapTimer = 0;

    var MAX_ARRIVE_GAP = 260;   // 两根手指落下的最大间隔（双拇指很难完全同时）
    var MAX_MOVE = 26;          // 允许的手指位移（超过视为缩放/拖动）
    var MAX_TAP_MS = 650;       // 单次轻点最长持续时间
    var MAX_TAP_GAP = 700;      // 上一次抬手到下一次落手的最大间隔
    var MAX_TAP_DIST = 110;     // 两次轻点落点的最大距离（双拇指落点会漂）
    var COOLDOWN_MS = 400;

    function now() { return Date.now(); }

    function onTouchStart(e) {
        if (panelOpen) return; // 设置面板打开时不响应全屏手势
        if (e.touches.length > 2) { pairDown = null; lastTap = null; return; }
        if (e.touches.length === 1) {
            firstFingerAt = now();
            return;
        }
        // 两根手指都在
        var simultaneous = e.changedTouches && e.changedTouches.length >= 2;
        if (!simultaneous && now() - firstFingerAt > MAX_ARRIVE_GAP) {
            pairDown = null;
            return;
        }
        var a = e.touches[0];
        var b = e.touches[1];
        pairDown = {
            t: now(),
            start: (!simultaneous && firstFingerAt) ? firstFingerAt : now(),
            x: (a.clientX + b.clientX) / 2,
            y: (a.clientY + b.clientY) / 2,
            a0: { x: a.clientX, y: a.clientY },
            b0: { x: b.clientX, y: b.clientY },
            dist0: Math.sqrt(Math.pow(a.clientX - b.clientX, 2) + Math.pow(a.clientY - b.clientY, 2)),
            failed: false
        };
    }

    function onTouchMove(e) {
        if (!pairDown) return;
        if (e.touches.length !== 2) return; // 一根手指已抬起，忽略剩余位移
        var a = e.touches[0];
        var b = e.touches[1];
        var cx = (a.clientX + b.clientX) / 2;
        var cy = (a.clientY + b.clientY) / 2;
        var dist = Math.sqrt(Math.pow(a.clientX - b.clientX, 2) + Math.pow(a.clientY - b.clientY, 2));
        // 任一手指位移过大、或两指间距变化（缩放），都不算轻点
        if (Math.abs(cx - pairDown.x) > MAX_MOVE || Math.abs(cy - pairDown.y) > MAX_MOVE ||
            Math.abs(a.clientX - pairDown.a0.x) > MAX_MOVE || Math.abs(a.clientY - pairDown.a0.y) > MAX_MOVE ||
            Math.abs(b.clientX - pairDown.b0.x) > MAX_MOVE || Math.abs(b.clientY - pairDown.b0.y) > MAX_MOVE ||
            Math.abs(dist - pairDown.dist0) > MAX_MOVE) {
            pairDown.failed = true;
        }
    }

    // 结算一次双指轻点（任意一根手指先抬起时调用一次）
    function finalizePairTap() {
        var cur = pairDown;
        pairDown = null;
        if (!cur) return;
        lastTapTimer && clearTimeout(lastTapTimer);

        if (cur.failed || now() - cur.start > MAX_TAP_MS) {
            lastTap = null;
            return;
        }

        var d = lastTap
            ? Math.sqrt(Math.pow(cur.x - lastTap.x, 2) + Math.pow(cur.y - lastTap.y, 2))
            : Infinity;

        // 上一次抬手 -> 这一次落手 的间隔（不含本次按住时长）
        if (lastTap && cur.start - lastTap.t < MAX_TAP_GAP && d < MAX_TAP_DIST) {
            lastTap = null;
            if (!gestureEnabled) { toast('当前网站不在白名单内'); return; }
            if (now() < cooldownUntil) return;
            cooldownUntil = now() + COOLDOWN_MS;
            toggleFullscreen();
            return;
        }

        lastTap = { t: now(), x: cur.x, y: cur.y };
        lastTapTimer = setTimeout(function () { lastTap = null; }, MAX_TAP_GAP + 120);
    }

    function onTouchEnd(e) {
        if (!pairDown) return;
        if (e.touches.length === 2) return; // 还有两根手指没抬起
        // 两根手指中任意一根抬起就结算，避免双拇指先后抬起造成漏判
        finalizePairTap();
    }

    function bindGesture() {
        document.addEventListener('touchstart', onTouchStart, { capture: true, passive: true });
        document.addEventListener('touchmove', onTouchMove, { capture: true, passive: true });
        document.addEventListener('touchend', onTouchEnd, { capture: true, passive: true });
        document.addEventListener('touchcancel', function () { pairDown = null; lastTap = null; }, { capture: true, passive: true });
    }

    /* ---------------- 界面（Shadow DOM，避免被美化样式影响） ---------------- */

    var host = null;
    var shadow = null;
    var dot = null;
    var panel = null;
    var toastEl = null;
    var toastTimer = 0;

    var ICON_EXPAND = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M8 3H5a2 2 0 0 0-2 2v3"/><path d="M16 3h3a2 2 0 0 1 2 2v3"/><path d="M8 21H5a2 2 0 0 1-2-2v-3"/><path d="M16 21h3a2 2 0 0 0 2-2v-3"/></svg>';
    var ICON_COMPRESS = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M8 3v3a2 2 0 0 1-2 2H3"/><path d="M16 3v3a2 2 0 0 0 2 2h3"/><path d="M8 21v-3a2 2 0 0 0-2-2H3"/><path d="M16 21v-3a2 2 0 0 1 2-2h3"/></svg>';

    function ensureHost() {
        if (host) return true;
        if (!document.documentElement) return false;
        host = document.createElement('div');
        host.id = 'fsg-host';
        // 注意：SillyTavern 给 html 加了 -webkit-transform/-webkit-perspective，
        // 这会让 fixed 元素的定位基准从「视口」变成「html 盒子」（高度可能为 0）。
        // 所以宿主自己用视口单位撑满屏幕，圆点/提示条在宿主内用 absolute 定位。
        host.style.cssText =
            'all:initial;position:fixed !important;left:0 !important;top:0 !important;' +
            'width:100vw !important;height:100vh !important;height:100dvh !important;' +
            'pointer-events:none !important;z-index:2147483647 !important;';
        shadow = host.attachShadow({ mode: 'open' });
        var style = document.createElement('style');
        style.textContent = [
            ':host{all:initial}',
            '*{box-sizing:border-box;font-family:-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;}',
            '.dot{position:absolute;left:auto;top:auto;margin:0;padding:0;overflow:visible;pointer-events:auto;width:56px;height:56px;border-radius:50%;display:flex;align-items:center;justify-content:center;',
            'background:rgba(28,32,40,.55);border:2px solid rgba(255,255,255,.8);backdrop-filter:blur(3px);',
            '-webkit-backdrop-filter:blur(3px);color:#fff;touch-action:none;cursor:pointer;',
            'box-shadow:0 2px 10px rgba(0,0,0,.32),0 0 0 2px rgba(129,157,197,.35);transition:background .15s,transform .12s;user-select:none;}',
            '[popover].dot:not(:popover-open){display:none;}',
            '.dot:popover-open{position:fixed;}',
            '.dot svg{width:28px;height:28px;display:block;}',
            '.dot.on{background:rgba(28,32,40,.72);}',
            '.dot.off{background:rgba(28,32,40,.3);}',
            '.dot.dragging{transform:scale(1.06);}',
            '.toast{position:absolute;left:50%;bottom:14%;top:auto;right:auto;margin:0;border:none;overflow:visible;transform:translateX(-50%);max-width:78vw;',
            'background:rgba(20,20,24,.82);color:#fff;font-size:13px;line-height:1.4;padding:8px 14px;border-radius:10px;',
            'text-align:center;pointer-events:none;opacity:0;transition:opacity .2s;}',
            '[popover].toast:not(:popover-open){display:none;}',
            '.toast:popover-open{position:fixed;}',
            '.toast.show{opacity:1;}',
            '.ver{font-weight:normal;font-size:12px;color:#7a8794;margin-left:6px;}',
            '.fsg-dialog{position:fixed;inset:0;margin:auto;padding:0;border:none;background:transparent;pointer-events:auto;',
            'width:calc(100% - 32px);max-width:360px;max-height:82vh;overflow:visible;color:#222;font-size:14px;}',
            '.fsg-dialog::backdrop{background:rgba(0,0,0,.45);}',
            '.fsg-dialog .card{width:100%;max-height:82vh;overflow:auto;background:#fff;color:#222;border-radius:14px;',
            'padding:18px 16px;box-shadow:0 12px 40px rgba(0,0,0,.3);font-size:14px;margin:0;}',
            '.card h3{margin:0 0 12px;font-size:16px;color:#222;}',
            '.row{display:flex;align-items:center;justify-content:space-between;gap:10px;margin:12px 0;min-height:34px;}',
            '.row label{color:#333;line-height:1.4;}',
            '.card input[type=checkbox]{width:20px;height:20px;margin:0;accent-color:#819DC5;}',
            '.card input[type=range]{width:150px;height:34px;margin:0;display:block;vertical-align:middle;accent-color:#819DC5;}',
            '.card textarea{width:100%;min-height:110px;border:1px solid #ccd6e0;border-radius:8px;padding:8px;',
            'font-size:13px;line-height:1.5;color:#222;background:#f7fafc;resize:vertical;}',
            '.hint{color:#7a8794;font-size:12px;line-height:1.5;margin:6px 0 0;}',
            '.btns{display:flex;gap:8px;margin-top:14px;}',
            '.btn{flex:1;padding:10px;border-radius:10px;border:1px solid #ccd6e0;background:#f2f6fa;color:#33414f;',
            'font-size:14px;cursor:pointer;}',
            '.btn.primary{background:#819DC5;border-color:#819DC5;color:#fff;}',
            '.preview{position:relative;height:104px;border-radius:10px;background:linear-gradient(135deg,#e8f0f9,#c3d5ea 55%,#8fa3bb);',
            'display:flex;align-items:center;justify-content:center;margin:6px 0 2px;overflow:hidden;}',
            '.pdot{display:flex;align-items:center;justify-content:center;border-radius:50%;background:rgba(28,32,40,.55);',
            'border:2px solid rgba(255,255,255,.8);color:#fff;box-shadow:0 2px 10px rgba(0,0,0,.32),0 0 0 2px rgba(129,157,197,.35);}',
            '.pdot svg{display:block;}',
            '.poff{position:absolute;color:#33414f;font-size:13px;background:rgba(255,255,255,.78);padding:4px 10px;border-radius:8px;display:none;}',
            '.preview.disabled .pdot{display:none;}',
            '.preview.disabled .poff{display:block;}'
        ].join('');
        shadow.appendChild(style);

        dot = document.createElement('div');
        dot.className = 'dot';
        dot.setAttribute('popover', 'manual');
        dot.innerHTML = ICON_EXPAND;
        if (cfg.dotPos) {
            dot.style.left = cfg.dotPos.x + 'px';
            dot.style.top = cfg.dotPos.y + 'px';
        } else {
            dot.style.right = '10px';
            dot.style.bottom = '22%';
        }
        shadow.appendChild(dot);

        toastEl = document.createElement('div');
        toastEl.className = 'toast';
        toastEl.setAttribute('popover', 'manual');
        shadow.appendChild(toastEl);

        panel = buildPanel();
        shadow.appendChild(panel);

        bindDotEvents();
        document.documentElement.appendChild(host);
        refreshDotLook();
        if (cfg.dot) showDot(); else hideDot();
        return true;
    }

    function buildPanel() {
        // 用原生 <dialog> + showModal()，进入浏览器顶层弹层，不会被页面内容遮挡或裁切
        var dlg = document.createElement('dialog');
        dlg.className = 'fsg-dialog';
        dlg.innerHTML = [
            '<div class="card">',
            '<h3>全屏手势设置<small class="ver" data-f="ver"></small></h3>',
            '<div class="hint" data-f="status"></div>',
            '<div class="row"><label>显示小圆点</label><input type="checkbox" data-f="dot"></div>',
            '<div class="row"><label>圆点透明度</label><input type="range" min="10" max="90" step="5" data-f="alpha"></div>',
            '<div class="row"><label>圆点大小</label><input type="range" min="36" max="96" step="2" data-f="size"></div>',
            '<div class="preview" data-f="preview"><div class="pdot" data-f="pdot">' + ICON_EXPAND + '</div>',
            '<span class="poff">小圆点已关闭</span></div>',
            '<div class="hint">上方为预览：拖动透明度 / 大小滑块可实时看效果，点「保存」后生效。</div>',
            '<div class="btns"><button class="btn" data-act="resetpos">重置圆点位置</button></div>',
            '<div class="row"><label>白名单模式</label><input type="checkbox" data-f="mode"></div>',
            '<div class="hint">开启后：只有下面名单里的网址才能双指双击全屏；关闭时全站都能用。</div>',
            '<textarea data-f="list" placeholder="example.com&#10;*.example.com&#10;example.com/chat"></textarea>',
            '<div class="hint">一行一条：<br>example.com → 该域名及子域名<br>*.example.com → 仅子域名<br>example.com/chat → 只对该路径前缀生效</div>',
            '<div class="btns"><button class="btn" data-act="close">关闭</button><button class="btn primary" data-act="save">保存</button></div>',
            '</div>'
        ].join('');
        dlg.addEventListener('click', function (e) {
            if (e.target === dlg) closePanel();
        });
        dlg.addEventListener('close', function () { panelOpen = false; });
        dlg.addEventListener('cancel', function () { panelOpen = false; });
        dlg.querySelector('[data-act="close"]').addEventListener('click', closePanel);
        dlg.querySelector('[data-act="resetpos"]').addEventListener('click', function () {
            cfg.dotPos = null;
            saveConfig();
            if (dot) {
                dot.style.left = '';
                dot.style.top = '';
                dot.style.right = '10px';
                dot.style.bottom = '22%';
            }
            fillStatus(dlg);
            toast('已重置小圆点到右下角');
        });
        dlg.querySelector('[data-act="save"]').addEventListener('click', function () {
            var modeEl = dlg.querySelector('[data-f="mode"]');
            var dotEl = dlg.querySelector('[data-f="dot"]');
            var alphaEl = dlg.querySelector('[data-f="alpha"]');
            var sizeEl = dlg.querySelector('[data-f="size"]');
            var listEl = dlg.querySelector('[data-f="list"]');
            cfg.whitelistMode = !!modeEl.checked;
            cfg.dot = !!dotEl.checked;
            cfg.dotOpacity = Math.min(0.9, Math.max(0.1, Number(alphaEl.value) / 100));
            cfg.dotSize = Math.min(96, Math.max(36, Number(sizeEl.value) || 56));
            cfg.whitelist = listEl.value.split('\n').map(normalizeEntry).filter(Boolean);
            saveConfig();
            applyConfig();
            closePanel();
            toast('设置已保存');
        });
        ['dot', 'alpha', 'size'].forEach(function (f) {
            dlg.querySelector('[data-f="' + f + '"]').addEventListener('input', function () {
                updatePreview(dlg);
            });
        });
        return dlg;
    }

    function updatePreview(dlg) {
        var wrap = dlg.querySelector('[data-f="preview"]');
        var pd = dlg.querySelector('[data-f="pdot"]');
        if (!wrap || !pd) return;
        var dotOn = !!dlg.querySelector('[data-f="dot"]').checked;
        var alpha = Math.min(0.9, Math.max(0.1, Number(dlg.querySelector('[data-f="alpha"]').value) / 100));
        var size = Math.min(96, Math.max(36, Number(dlg.querySelector('[data-f="size"]').value) || 56));
        wrap.classList.toggle('disabled', !dotOn);
        pd.style.width = size + 'px';
        pd.style.height = size + 'px';
        pd.style.opacity = String(alpha);
        var svg = pd.querySelector('svg');
        if (svg) {
            var ic = Math.round(size * 0.5);
            svg.style.width = ic + 'px';
            svg.style.height = ic + 'px';
        }
    }

    var SCRIPT_VERSION = '1.1.5';

    function fillStatus(dlg) {
        var verEl = dlg.querySelector('[data-f="ver"]');
        if (verEl) verEl.textContent = 'v' + SCRIPT_VERSION;
        var st = dlg.querySelector('[data-f="status"]');
        if (!st) return;
        var pos = cfg.dotPos ? ('自定义(' + cfg.dotPos.x + ',' + cfg.dotPos.y + ')') : '默认右下角';
        var dotState = cfg.dot ? ('显示中 · ' + cfg.dotSize + 'px · ' + pos) : '已关闭';
        var gesture = gestureEnabled ? '可用' : '不可用（白名单模式且本站不在名单）';
        st.textContent = '圆点：' + dotState + ' ｜ 双指手势：' + gesture + ' ｜ 顶层弹层：' + (popoverSupported ? '支持' : '不支持');
    }

    function openPanel() {
        if (!ensureHost()) return;
        var dlg = panel;
        dlg.querySelector('[data-f="mode"]').checked = !!cfg.whitelistMode;
        dlg.querySelector('[data-f="dot"]').checked = !!cfg.dot;
        dlg.querySelector('[data-f="alpha"]').value = String(Math.round(cfg.dotOpacity * 100));
        dlg.querySelector('[data-f="size"]').value = String(cfg.dotSize);
        dlg.querySelector('[data-f="list"]').value = cfg.whitelist.join('\n');
        fillStatus(dlg);
        updatePreview(dlg);
        if (typeof dlg.showModal === 'function') {
            if (!dlg.open) {
                try { dlg.showModal(); } catch (e) { dlg.setAttribute('open', ''); }
            }
        } else {
            dlg.setAttribute('open', '');
        }
        panelOpen = true;
    }

    function closePanel() {
        if (!panel) return;
        if (typeof panel.close === 'function' && panel.open) panel.close();
        else panel.removeAttribute('open');
        panelOpen = false;
    }

    var popoverSupported = (typeof HTMLElement !== 'undefined' &&
        typeof HTMLElement.prototype.showPopover === 'function');

    function showDot() {
        if (!dot) return;
        if (popoverSupported) {
            try {
                if (!dot.matches(':popover-open')) dot.showPopover();
            } catch (e) { dot.style.display = 'flex'; }
        } else {
            dot.style.display = 'flex';
        }
    }

    function hideDot() {
        if (!dot) return;
        if (popoverSupported) {
            try {
                if (dot.matches(':popover-open')) dot.hidePopover();
            } catch (e) { /* 忽略 */ }
        } else {
            dot.style.display = 'none';
        }
    }

    function toast(msg) {
        if (!ensureHost() || !toastEl) return;
        toastEl.textContent = msg;
        if (popoverSupported) {
            try {
                if (!toastEl.matches(':popover-open')) toastEl.showPopover();
            } catch (e) { /* 忽略 */ }
        }
        toastEl.classList.add('show');
        clearTimeout(toastTimer);
        toastTimer = setTimeout(function () {
            toastEl.classList.remove('show');
            if (popoverSupported) {
                setTimeout(function () {
                    try { if (toastEl.matches(':popover-open')) toastEl.hidePopover(); } catch (e) { }
                }, 220);
            }
        }, 1600);
    }

    function refreshDotLook() {
        if (!dot) return;
        var on = !!fullscreenElement();
        dot.innerHTML = on ? ICON_COMPRESS : ICON_EXPAND;
        dot.classList.toggle('on', on);
        dot.classList.toggle('off', !gestureEnabled);
        dot.style.opacity = String(cfg.dotOpacity);
        var size = Math.min(96, Math.max(36, Number(cfg.dotSize) || 56));
        dot.style.width = size + 'px';
        dot.style.height = size + 'px';
        var svg = dot.querySelector('svg');
        if (svg) {
            var ic = Math.round(size * 0.5);
            svg.style.width = ic + 'px';
            svg.style.height = ic + 'px';
        }
    }

    /* ---------------- 小圆点：拖动 / 点击 / 长按 ---------------- */

    function bindDotEvents() {
        var dragging = false;
        var moved = false;
        var startX = 0;
        var startY = 0;
        var originLeft = 0;
        var originTop = 0;
        var longTimer = 0;

        dot.addEventListener('pointerdown', function (e) {
            e.preventDefault();
            e.stopPropagation();
            dragging = true;
            moved = false;
            startX = e.clientX;
            startY = e.clientY;
            var rect = dot.getBoundingClientRect();
            originLeft = rect.left;
            originTop = rect.top;
            try { dot.setPointerCapture(e.pointerId); } catch (err) { }
            longTimer = setTimeout(function () {
                if (dragging && !moved) {
                    toggleWhitelistForSite();
                    dragging = false;
                }
            }, 650);
        }, { passive: false });

        dot.addEventListener('pointermove', function (e) {
            if (!dragging) return;
            var dx = e.clientX - startX;
            var dy = e.clientY - startY;
            if (!moved && Math.abs(dx) + Math.abs(dy) > 6) {
                moved = true;
                dot.classList.add('dragging');
                clearTimeout(longTimer);
            }
            if (!moved) return;
            e.preventDefault();
            var size = dot.offsetWidth || cfg.dotSize || 56;
            var left = Math.min(Math.max(0, originLeft + dx), window.innerWidth - size);
            var top = Math.min(Math.max(0, originTop + dy), window.innerHeight - size);
            dot.style.left = left + 'px';
            dot.style.top = top + 'px';
            dot.style.right = 'auto';
            dot.style.bottom = 'auto';
        }, { passive: false });

        dot.addEventListener('pointerup', function (e) {
            if (!dragging) return;
            dragging = false;
            clearTimeout(longTimer);
            dot.classList.remove('dragging');
            if (moved) {
                var rect = dot.getBoundingClientRect();
                cfg.dotPos = { x: Math.round(rect.left), y: Math.round(rect.top) };
                saveConfig();
            } else if (!gestureEnabled) {
                toast('当前网站不在白名单内，长按圆点可加入白名单');
            } else {
                toggleFullscreen();
            }
        }, { passive: true });

        dot.addEventListener('pointercancel', function () {
            dragging = false;
            clearTimeout(longTimer);
            dot.classList.remove('dragging');
        }, { passive: true });

        window.addEventListener('resize', function () {
            if (!dot || !dot.style.left) return;
            var size = dot.offsetWidth || 56;
            var left = Math.min(parseFloat(dot.style.left) || 0, window.innerWidth - size);
            var top = Math.min(parseFloat(dot.style.top) || 0, window.innerHeight - size);
            dot.style.left = Math.max(0, left) + 'px';
            dot.style.top = Math.max(0, top) + 'px';
        });
    }

    function toggleWhitelistForSite() {
        var site = location.hostname;
        var exist = cfg.whitelist.findIndex(function (x) {
            return normalizeEntry(x).toLowerCase() === site.toLowerCase();
        });
        if (exist > -1) {
            cfg.whitelist.splice(exist, 1);
            saveConfig();
            applyConfig();
            toast('已移出白名单：' + site);
        } else {
            cfg.whitelist.push(site);
            saveConfig();
            applyConfig();
            toast('已加入白名单：' + site);
        }
    }

    /* ---------------- 应用配置 ---------------- */

    function applyConfig() {
        gestureEnabled = siteAllowed();
        if (cfg.dot) {
            if (ensureHost()) {
                showDot();
                refreshDotLook();
            }
        } else {
            hideDot();
        }
    }

    /* ---------------- 菜单命令 ---------------- */

    function registerMenu() {
        if (typeof GM_registerMenuCommand !== 'function') return;
        GM_registerMenuCommand('进入/退出全屏', function () { toggleFullscreen(); });
        GM_registerMenuCommand('切换白名单模式（当前：' + (cfg.whitelistMode ? '开启' : '关闭') + '）', function () {
            cfg.whitelistMode = !cfg.whitelistMode;
            saveConfig();
            applyConfig();
            toast(cfg.whitelistMode ? '白名单模式已开启（仅名单内可用）' : '白名单模式已关闭（全站可用）');
        });
        GM_registerMenuCommand('把当前网站加入白名单', function () {
            var site = location.hostname;
            if (!siteInWhitelist()) cfg.whitelist.push(site);
            saveConfig();
            applyConfig();
            toast('已加入白名单：' + site);
        });
        GM_registerMenuCommand('把当前网站移出白名单', function () {
            var site = location.hostname.toLowerCase();
            cfg.whitelist = cfg.whitelist.filter(function (x) {
                return normalizeEntry(x).toLowerCase() !== site;
            });
            saveConfig();
            applyConfig();
            toast('已移出白名单：' + site);
        });
        GM_registerMenuCommand('打开全屏手势设置', openPanel);
    }

    /* ---------------- 启动 ---------------- */

    function boot() {
        if (!configExisted) saveConfig(); // 首次运行写入默认配置，方便日后再改
        bindGesture();
        document.addEventListener('fullscreenchange', refreshDotLook);
        document.addEventListener('webkitfullscreenchange', refreshDotLook);
        applyConfig();
        if (cfg.dot) ensureHost();
    }

    registerMenu();
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', boot, { once: true });
    } else {
        boot();
    }
})();
