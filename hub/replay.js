// TradeX: bar replay (TradingView style). Vela engine only.
// Vela already runs the replay (workspace.replay: every chart in the grid on one shared clock); this file is the UI:
//   - a "Bar replay" button on Vela's top bar opens the replay strip under the charts and arms "Select bar";
//   - right-click a bar (or the time axis) > "Replay from this bar";
//   - strip: Select bar | step back | play/pause | step forward | speed | where the replay stands | Jump to real-time | close.
// Keys while the strip is open: Shift+Right step forward, Shift+Left step back, Shift+Down play/pause, Esc stop selecting.
// Speed is kept in localStorage. Stepping back = seek to just before the newest bar on screen (Vela has no reverse step).
(function () {
  const SPEED_KEY = "tradexReplaySpeed";
  const SPEEDS = [10, 7, 5, 3, 1, 0.5, 0.3, 0.1];      // updates per second; 1x = one bar a second
  const load = (k, d) => { try { const v = JSON.parse(localStorage.getItem(k)); return v == null ? d : v; } catch (_) { return d; } };
  const keep = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (_) {} };

  const css = document.createElement("style");
  css.textContent = `
  .tx-replay{display:flex;align-items:center;gap:4px;height:38px;padding:0 8px;box-sizing:border-box;
    background:var(--panel,#1b1a17);border-top:1px solid var(--line,#2f2c27);color:var(--text,#e6dfd2);
    font:12px var(--font,system-ui,Segoe UI,sans-serif);user-select:none;position:relative;z-index:28}
  .tx-replay.tx-float{position:absolute;left:50%;bottom:34px;transform:translateX(-50%);border:1px solid var(--line,#2f2c27);
    border-radius:8px;box-shadow:0 4px 14px rgba(0,0,0,.28)}
  .tx-replay .tx-rp-title{display:flex;align-items:center;gap:6px;font-weight:600;margin-right:6px;color:var(--accent,#e3a33a)}
  .tx-replay .tx-rp-sep{width:1px;height:20px;background:var(--line,#2f2c27);margin:0 4px}
  .tx-replay button{height:28px;min-width:28px;border:0;border-radius:6px;background:transparent;color:inherit;cursor:pointer;
    display:flex;align-items:center;justify-content:center;gap:6px;padding:0 6px;font:inherit}
  .tx-replay button:hover:not(:disabled){background:var(--raised,#24221e)}
  .tx-replay button:disabled{opacity:.35;cursor:default}
  .tx-replay button.on{background:var(--accent,#e3a33a);color:var(--accentInk,#1a1407)}
  .tx-replay svg{width:18px;height:18px;display:block;flex:none}
  .tx-replay select{height:26px;background:var(--raised,#24221e);color:inherit;border:1px solid var(--line,#2f2c27);border-radius:6px;
    font:inherit;padding:0 4px;cursor:pointer}
  .tx-replay .tx-rp-info{margin-left:6px;color:var(--dim,#93a2af);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
  .tx-replay .tx-rp-grow{flex:1}
  .tx-rp-cut{position:fixed;z-index:31;pointer-events:none;border-left:2px dashed var(--accent,#e3a33a);background:rgba(0,0,0,.5)}
  .tx-rp-picking canvas{cursor:crosshair!important}`;
  document.head.appendChild(css);

  const svg = (d) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
  const ICON = {
    replay: svg('<path d="M20 5v14l-8-7z" fill="currentColor" stroke="none"/><path d="M11 5v14l-8-7z" fill="currentColor" stroke="none"/>'),
    select: svg('<path d="M12 3v18" stroke-dasharray="2 2.5"/><path d="M5 9l-3 3 3 3M19 9l3 3-3 3"/>'),
    back: svg('<path d="M6 5v14"/><path d="M19 5L9 12l10 7z" fill="currentColor"/>'),
    fwd: svg('<path d="M18 5v14"/><path d="M5 5l10 7-10 7z" fill="currentColor"/>'),
    play: svg('<path d="M7 4.5v15l12-7.5z" fill="currentColor"/>'),
    pause: svg('<path d="M8 5v14M16 5v14" stroke-width="3"/>'),
    live: svg('<path d="M4 6l7 6-7 6zM13 6l7 6-7 6z" fill="currentColor" stroke="none"/>'),
    close: svg('<path d="M6 6l12 12M18 6L6 18"/>'),
  };

  let ws = null, host = null, strip = null, undock = null, subs = [], picking = null, toastFn = null;
  let speed = load(SPEED_KEY, 1);
  if (!SPEEDS.includes(speed)) speed = 1;

  const R = () => (ws && ws.replay) || null;
  const state = () => { try { return R() ? R().state : null; } catch (_) { return null; } };
  const cells = () => { try { return ws.cells ? ws.cells() : [ws.active]; } catch (_) { return [ws && ws.active]; } };
  const say = (m, kind) => { try { if (toastFn) toastFn(m, kind); } catch (_) {} };

  function fmtTime(ms) {
    if (ms == null) return "";
    let tz;
    try { const c = ws.chart.renderer.getConfig(); tz = c && (c.timezone || (c.timeScale && c.timeScale.timezone)); } catch (_) {}
    const o = { weekday: "short", year: "numeric", month: "short", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false };
    try { return new Date(ms).toLocaleString(undefined, tz && tz !== "exchange" ? { ...o, timeZone: tz } : o); }
    catch (_) { return new Date(ms).toLocaleString(undefined, o); }
  }

  // ---------- the strip ----------
  function btn(cls, icon, title, onclick, text) {
    const b = document.createElement("button");
    b.type = "button"; b.className = cls; b.title = title; b.setAttribute("aria-label", title);
    b.innerHTML = icon + (text ? `<span>${text}</span>` : "");
    b.onclick = (e) => { e.preventDefault(); onclick(); try { ws.chart.renderer.focus(); } catch (_) {} };
    return b;
  }
  function makeStrip() {
    const el = document.createElement("div");
    el.className = "tx-replay"; el.setAttribute("role", "toolbar"); el.setAttribute("aria-label", "Bar replay");
    const title = document.createElement("span"); title.className = "tx-rp-title"; title.innerHTML = ICON.replay + "<span>Replay</span>";
    const sep = () => { const s = document.createElement("span"); s.className = "tx-rp-sep"; return s; };
    const sel = btn("tx-rp-select", ICON.select, "Select bar: click a bar to start the replay there", () => (picking ? stopPicking() : startPicking()), "Select bar");
    const back = btn("tx-rp-back", ICON.back, "Step back (Shift+Left)", stepBack);
    const play = btn("tx-rp-play", ICON.play, "Play (Shift+Down)", togglePlay);
    const fwd = btn("tx-rp-fwd", ICON.fwd, "Step forward (Shift+Right)", stepFwd);
    const spd = document.createElement("select"); spd.className = "tx-rp-speed"; spd.title = "Replay speed (updates per second)";
    spd.innerHTML = SPEEDS.map((s) => `<option value="${s}">${s}x</option>`).join("");
    spd.value = String(speed);
    spd.onchange = () => { speed = Number(spd.value); keep(SPEED_KEY, speed); const st = state(); if (st && st.playing) R().play(1000 / speed); };
    const info = document.createElement("span"); info.className = "tx-rp-info";
    const grow = document.createElement("span"); grow.className = "tx-rp-grow";
    const live = btn("tx-rp-live", ICON.live, "Jump to real-time: leave the replay, live candles come back", () => { try { R().stop(); } catch (_) {} }, "Jump to real-time");
    const close = btn("tx-rp-close", ICON.close, "Close bar replay", closeStrip);
    el.append(title, sel, sep(), back, play, fwd, spd, info, grow, live, sep(), close);
    return el;
  }
  function render() {
    if (!strip) return;
    const st = state() || { active: false, playing: false, remaining: 0, cursorTime: null };
    const q = (c) => strip.querySelector(c);
    q(".tx-rp-select").classList.toggle("on", !!picking);
    q(".tx-rp-back").disabled = !st.active || st.cursorTime == null;
    q(".tx-rp-fwd").disabled = !st.active || !st.remaining;
    const play = q(".tx-rp-play");
    play.disabled = !st.active || (!st.remaining && !st.playing);
    play.innerHTML = st.playing ? ICON.pause : ICON.play;
    play.title = (st.playing ? "Pause" : "Play") + " (Shift+Down)"; play.setAttribute("aria-label", play.title);
    q(".tx-rp-live").disabled = !st.active;
    q(".tx-rp-info").textContent = picking ? "Click a bar on the chart to start from it (Esc to cancel)"
      : st.active ? (st.cursorTime != null ? `${fmtTime(st.cursorTime)}  ·  ${st.remaining} bar${st.remaining === 1 ? "" : "s"} left` : "Loading bars...")
      : "Select a bar to start the replay";
  }
  function openStrip(ctx) {
    if (ctx && ctx.toast) toastFn = ctx.toast.bind(ctx);
    if (strip) return;
    strip = makeStrip();
    if (ctx && typeof ctx.dockStrip === "function") {
      try { undock = ctx.dockStrip(strip); } catch (e) { console.warn("replay strip dock", e); undock = null; }
    }
    if (!undock) {   // no dock seam: float the strip over the bottom of the chart
      strip.classList.add("tx-float"); host.appendChild(strip);
      undock = () => strip && strip.remove();
    }
    render();
  }
  function closeStrip() {
    stopPicking();
    try { if (state() && state().active) R().stop(); } catch (_) {}
    try { if (undock) undock(); } catch (_) {}
    strip = null; undock = null;
  }

  // ---------- actions ----------
  async function startAt(time, ctx) {
    if (time == null || !R()) return;
    openStrip(ctx);
    stopPicking();
    try { await R().start({ from: time }); } catch (e) { console.warn("replay start", e); say("Replay could not start: " + (e.message || e), "error"); }
    render();
  }
  function stepFwd() { const st = state(); if (!st || !st.active) return; try { if (st.playing) R().pause(); R().step(); } catch (e) { console.warn("replay step", e); } render(); }
  async function stepBack() {
    const st = state(); if (!st || !st.active || st.cursorTime == null) return;
    try { if (st.playing) R().pause(); await R().start({ from: st.cursorTime - 1 }); } catch (e) { console.warn("replay back", e); }
    render();
  }
  function togglePlay() {
    const st = state(); if (!st || !st.active) return;
    try { if (st.playing) R().pause(); else if (st.remaining) R().play(1000 / speed); } catch (e) { console.warn("replay play", e); }
    render();
  }

  // ---------- Select bar: the next click on any chart picks the bar ----------
  function plotOf(el) {
    for (let d = el; d && d !== document.body; d = d.parentElement) if (d.querySelectorAll && d.querySelectorAll(":scope > canvas").length >= 4) return d;
    return null;
  }
  function startPicking() {
    if (picking || !ws) return;
    const offs = [];
    cells().forEach((c) => { try { if (c && c.chart) offs.push(c.chart.renderer.onClick((e) => { if (e && e.time != null) startAt(e.time); })); } catch (e) { console.warn("replay pick", e); } });
    const cut = document.createElement("div"); cut.className = "tx-rp-cut"; cut.hidden = true; document.body.appendChild(cut);
    const move = (e) => {   // preview: dashed line at the pointer, the bars that would be hidden shaded
      const p = plotOf(e.target);
      if (!p) { cut.hidden = true; return; }
      const r = p.getBoundingClientRect();
      cut.hidden = false;
      Object.assign(cut.style, { left: e.clientX + "px", top: r.top + "px", width: Math.max(0, r.right - e.clientX) + "px", height: r.height + "px" });
    };
    document.addEventListener("pointermove", move, true);
    host.classList.add("tx-rp-picking");
    picking = () => { offs.forEach((f) => { try { f(); } catch (_) {} }); document.removeEventListener("pointermove", move, true); cut.remove(); host.classList.remove("tx-rp-picking"); };
    render();
  }
  function stopPicking() { if (picking) { const p = picking; picking = null; p(); render(); } }

  // ---------- keys ----------
  document.addEventListener("keydown", (e) => {
    if (!strip) return;
    if (/INPUT|TEXTAREA|SELECT/.test((document.activeElement || {}).tagName || "") || (document.activeElement && document.activeElement.isContentEditable)) return;
    if (e.key === "Escape" && picking) { stopPicking(); e.stopPropagation(); return; }
    if (!e.shiftKey || e.ctrlKey || e.altKey || e.metaKey) return;
    const act = { ArrowRight: stepFwd, ArrowLeft: stepBack, ArrowDown: togglePlay }[e.key];
    if (act) { e.preventDefault(); e.stopPropagation(); act(); }
  }, true);

  // ---------- Vela contributions ----------
  if (window.VelaLab && VelaLab.registerWidgetAction) {
    try {
      VelaLab.registerWidgetAction({ id: "tradex-replay", target: "topbar", align: "right", iconOnly: true, icon: "replay", label: "Bar replay", order: -10,
        run: (ctx) => { if (strip) closeStrip(); else { openStrip(ctx); startPicking(); } } });
      const here = (ctx) => !!(ctx && ctx.pointer && ctx.pointer.time != null);
      VelaLab.registerWidgetAction({ id: "tradex-replay-here", target: "context:body", order: -90, label: "Replay from this bar", icon: "replay",
        when: here, run: (ctx) => startAt(ctx.pointer.time, ctx) });
      VelaLab.registerWidgetAction({ id: "tradex-replay-axis", target: "context:time-axis", order: -90, label: "Replay from this bar", icon: "replay",
        when: here, run: (ctx) => startAt(ctx.pointer.time, ctx) });
    } catch (e) { console.warn("replay actions", e); }
  }

  // vela.html calls mount() for every workspace it builds (a layout rebuild makes a new one).
  window.TradeXReplay = {
    mount(workspace, hostEl) {
      subs.forEach((f) => { try { f(); } catch (_) {} }); subs = [];
      stopPicking();
      if (strip) { try { undock && undock(); } catch (_) {} strip = null; undock = null; }
      ws = workspace; host = hostEl;
      if (!R()) return;
      const on = (ev, fn) => { try { subs.push(R().on(ev, fn)); } catch (_) {} };
      ["replay:start", "replay:step", "replay:play", "replay:pause"].forEach((ev) => on(ev, render));
      on("replay:end", ({ reason } = {}) => {
        render();
        if (reason === "finished") say("Replay reached the newest bar", "info");
        else if (reason === "market") say("Replay ended: the symbol changed", "info");
      });
    },
    // For the hub and for tests.
    open: () => openStrip(null), close: closeStrip, startAt: (t) => startAt(t), stepForward: stepFwd, stepBack, togglePlay,
    selectBar: startPicking, state: () => state(),
  };
})();
