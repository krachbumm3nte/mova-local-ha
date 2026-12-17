/*!
 * mova-card: a Home Assistant dashboard card for the mova-local add-on.
 * One file, no dependencies. MIT License (see the repository's LICENSE).
 *
 * How it stays cheap:
 *  - The DOM is built once. Home Assistant hands the card a new `hass` object on every state change in the whole
 *    house; the card compares the state objects of the entities it watches (HA replaces an entity's object only when
 *    that entity changed) and runs only the bindings of the entities that changed.
 *  - Every write goes through text()/attr()/cls()/css(), which skip values that are already on the node.
 *  - Lists (consumables, rooms, shortcuts, history) are rebuilt only when their membership changes, never for a
 *    value change.
 *
 * Layout: each panel is an independent widget (Header, Station, Side, Controls). The desktop arrangement lives in
 * one CSS grid at the end of STYLE, so a phone layout can rearrange the same widgets later.
 */
(() => {
  "use strict";

  const VERSION = "0.2.2";
  const TAG = "mova-card";
  const DEFAULT_PREFIX = "mova_v50_ultra";
  if (customElements.get(TAG)) return;

  // ---------------------------------------------------------------------------------------------------------------
  // Entity ids (docs/ENTITIES.md, station.py, discovery.py, tasks.py)

  function ids(p) {
    const s = (x) => `sensor.${p}_${x}`;
    return {
      vac: `vacuum.${p}`,
      state: s("state"), task: s("task_status"), battery: s("battery_level"),
      charging: `binary_sensor.${p}_charging_state`,
      progress: s("cleaning_progress"), time: s("cleaning_time"), area: s("cleaned_area"), room: s("current_room"),
      error: s("error"), problem: `binary_sensor.${p}_problem`, maintenance: `binary_sensor.${p}_maintenance`,
      clean: s("clean_water_tank_status"), dirty: s("dirty_water_tank_status"), dustBag: s("dust_bag_status"),
      detergent: s("detergent_status"), drainage: s("station_drainage_status"), hotWater: s("hot_water_status"),
      base: s("self_wash_base_status"), autoEmpty: s("auto_empty_status"), lowWater: s("low_water_warning"),
      dryProgress: s("drying_progress"), dryLeft: s("drying_left"), mopPad: s("mop_pad"),
      antiscalant: s("antiscalant"), detergentLeft: s("detergent_left"),
      bagDrying: s("dust_bag_drying_status"), bagDryLeft: s("dust_bag_drying_left"),
      count: s("cleaning_count"), totalArea: s("total_cleaned_area"), totalTime: s("total_cleaning_time"),
      history: s("cleaning_history"), shortcuts: s("shortcuts"), firmware: s("firmware_version"),
      detB: `select.${p}_detergent_b`, detC: `select.${p}_detergent_c`,
      genius: `select.${p}_cleangenius`, mode: `select.${p}_cleaning_mode`,
      suction: `select.${p}_suction_level`, humidity: `select.${p}_mop_pad_humidity`,
      btnWash: `button.${p}_self_clean`, btnDry: `button.${p}_manual_drying`,
      btnEmpty: `button.${p}_start_auto_empty`, btnBagDry: `button.${p}_manual_dust_bag_drying`,
      btnClear: `button.${p}_clear_warning`,
      map: `camera.${p}_map`,
    };
  }

  // part key, label, percent sensor suffix, hours sensor suffix, reset button suffix
  const PARTS = [
    ["main_brush", "Main brush", "main_brush_left", "main_brush_time_left"],
    ["side_brush", "Side brush", "side_brush_left", "side_brush_time_left"],
    ["filter", "Filter", "filter_left", "filter_time_left"],
    ["sensor", "Sensors", "sensor_dirty_left", "sensor_dirty_time_left"],
    ["wheel", "Wheel", "wheel_dirty_left", "wheel_dirty_time_left"],
    ["mop_pad", "Mop pads", "mop_pad_left", "mop_pad_time_left"],
    ["silver_ion", "Silver ion", "silver_ion_left", "silver_ion_time_left"],
    ["detergent", "Detergent", "detergent_left", "detergent_time_left"],
    ["scale_inhibitor", "Antiscalant", "antiscalant", null, "reset_antiscalant"],
    ["squeegee", "Squeegee", "squeegee_left", "squeegee_time_left"],
    ["tank_filter", "Tank filter", "tank_filter_left", "tank_filter_time_left"],
    ["deodorizer", "Deodorizer", "deodorizer_left", "deodorizer_time_left"],
    ["dirty_water_channel", "Dirty water channel", "dirty_water_channel_dirty_left", "dirty_water_channel_dirty_time_left"],
    ["onboard_dirty_water_tank", "Onboard dirty water tank", "onboard_dirty_water_tank_left", "onboard_dirty_water_tank_time_left"],
    ["fluffing_roller", "Fluffing roller", "fluffing_roller_dirty_left", "fluffing_roller_dirty_time_left"],
    ["roller_mop_filter", "Roller mop filter", "roller_mop_filter_dirty_left", "roller_mop_filter_dirty_time_left"],
    ["water_outlet_filter", "Water outlet filter", "water_outlet_filter_dirty_left", "water_outlet_filter_dirty_time_left"],
    ["track_cleaning", "Track", "track_cleaning_left", "track_cleaning_time_left"],
    ["washboard_cleaning", "Washboard", "washboard_cleaning_left", "washboard_cleaning_time_left"],
    ["filter_cleaning", "Filter cleaning", "filter_cleaning_left", "filter_cleaning_time_left"],
  ].map(([key, name, left, hours, reset]) => ({ key, name, left, hours, reset: reset || `reset_${key}` }));
  const PART_NAMES = Object.fromEntries(PARTS.map((p) => [p.key, p.name]));

  const MODES = [["sweeping", "Sweep"], ["mopping", "Mop"], ["sweeping_and_mopping", "Sweep and mop"],
    ["mopping_after_sweeping", "Mop after sweep"]];
  // Labels as the MOVA app and the add-on's map page name the levels 0..3; HA's option keys come from the Dreame
  // integration and differ: `strong` is the app's Turbo, `turbo` the app's Max.
  const SUCTION = [["quiet", "Quiet"], ["standard", "Standard"], ["strong", "Turbo"], ["turbo", "Max"]];
  const HUMIDITY = [["slightly_dry", "Dry"], ["moist", "Moist"], ["wet", "Wet"]];
  const GENIUS = [["off", "Off"], ["routine_cleaning", "Routine"], ["deep_cleaning", "Deep"]];
  const VSTATE = { cleaning: "Cleaning", docked: "Docked", returning: "Returning", paused: "Paused", idle: "Idle",
    error: "Error" };

  // state -> [word, tone] for the station windows (ENTITIES 5.2)
  const WIN = {
    clean: { installed: ["OK", "ok"], low_water: ["Low", "warn"], not_installed: ["Missing", "bad"] },
    dirty: { installed: ["OK", "ok"], not_installed_or_full: ["Check", "bad"] },
    dust: { installed: ["OK", "ok"], check: ["Check", "warn"], not_installed: ["Missing", "bad"] },
    det: { installed: ["OK", "ok"], low_detergent: ["Low", "warn"], disabled: ["Off", "off"] },
  };
  const WIN_HINT = {
    not_installed_or_full: "Full or removed", not_installed: "Not installed", check: "Check the bag",
    low_water: "Refill soon", low_detergent: "Refill soon", disabled: "Dosing off",
  };

  // ---------------------------------------------------------------------------------------------------------------
  // Small helpers

  const W = { writes: 0, rebuilds: 0, updates: 0 }; // counters, shown in demo mode
  const UNUSABLE = new Set(["unknown", "unavailable", ""]);

  function sv(h, id) { const s = h.states[id]; return s && !UNUSABLE.has(s.state) ? s.state : null; }
  function num(h, id) { const v = sv(h, id); const n = v == null ? NaN : Number(v); return Number.isFinite(n) ? n : null; }
  function at(h, id, k) { const s = h.states[id]; return s ? s.attributes[k] : undefined; }
  function avail(h, id) { const s = h.states[id]; return !!s && s.state !== "unavailable"; }
  function pretty(s) { if (s == null || s === "") return ""; s = String(s).replace(/_/g, " "); return s[0].toUpperCase() + s.slice(1); }
  function toKey(s) { return s == null ? null : String(s).trim().toLowerCase().replace(/[\s-]+/g, "_"); }
  function clamp(v, lo, hi) { return Math.min(hi, Math.max(lo, v)); }
  function fmtMin(m) {
    if (m == null) return "";
    m = Math.round(m);
    return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")} min`;
  }
  function labelOf(pairs, key) { const p = pairs.find(([k]) => k === key); return p ? p[1] : pretty(key); }

  function el(tag, props, ...kids) {
    const n = document.createElement(tag);
    if (props) {
      for (const [k, v] of Object.entries(props)) {
        if (v == null || v === false) continue;
        if (k === "class") n.className = v;
        else if (k === "text") n.textContent = v;
        else if (k === "onclick" || k === "oninput" || k === "onchange") n.addEventListener(k.slice(2), v);
        else n.setAttribute(k, v === true ? "" : v);
      }
    }
    for (const c of kids.flat()) if (c != null && c !== false) n.append(c);
    return n;
  }

  // Writes that skip values already on the node.
  function text(n, v) { v = v == null ? "" : String(v); if (n.__v !== v) { n.__v = v; n.textContent = v; W.writes++; } }
  function attr(n, k, v) {
    const key = "__a_" + k;
    if (typeof v === "boolean" && k.startsWith("aria-")) v = String(v); // aria states are "true"/"false"
    else if (v === false || v == null) v = null; else if (v === true) v = ""; else v = String(v);
    if (n[key] === v) return;
    n[key] = v; W.writes++;
    if (v === null) n.removeAttribute(k); else n.setAttribute(k, v);
  }
  function cls(n, c, on) { on = !!on; if (n.classList.contains(c) !== on) { n.classList.toggle(c, on); W.writes++; } }
  function css(n, prop, v) { const key = "__s_" + prop; if (n[key] !== v) { n[key] = v; n.style.setProperty(prop, v); W.writes++; } }
  function show(n, on) { attr(n, "hidden", !on); }

  const ICONS = {
    play: '<path d="M8 5.5v13l10.5-6.5z" fill="currentColor" stroke="none"/>',
    pause: '<rect x="6.5" y="5" width="4" height="14" rx="1" fill="currentColor" stroke="none"/><rect x="13.5" y="5" width="4" height="14" rx="1" fill="currentColor" stroke="none"/>',
    stop: '<rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor" stroke="none"/>',
    home: '<path d="M4 11.5 12 4.5l8 7"/><path d="M6 10v9.5h4.5V15h3v4.5H18V10"/>',
    locate: '<circle cx="12" cy="12" r="6.5"/><circle cx="12" cy="12" r="1.6" fill="currentColor"/><path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3"/>',
    drop: '<path d="M12 3.5c3.2 4.2 5.8 7.4 5.8 10.6a5.8 5.8 0 0 1-11.6 0c0-3.2 2.6-6.4 5.8-10.6z"/>',
    wind: '<path d="M3 8.5h10.5a2.75 2.75 0 1 0-2.75-2.75"/><path d="M3 12.5h15.5a2.75 2.75 0 1 1-2.75 2.75"/><path d="M3 16.5h7"/>',
    bin: '<path d="M4.5 7h15"/><path d="M9.5 7V4.5h5V7"/><path d="M6.5 7l1 13h9l1-13"/>',
    bolt: '<path d="M13 2.5 5 13.5h6l-1 8 8-11h-6z" fill="currentColor" stroke="none"/>',
    check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
    alert: '<path d="M12 4 21.5 20h-19z"/><path d="M12 10v4.5"/><path d="M12 17.3v.2"/>',
    wrench: '<path d="M14.5 4.5a4.5 4.5 0 0 0-4.3 5.8L4 16.5 7.5 20l6.2-6.2a4.5 4.5 0 0 0 5.8-4.3l-2.6 2.6-2.8-.6-.6-2.8z"/>',
    cog: '<circle cx="12" cy="12" r="3"/><path d="M10.3 3h3.4l.5 2.4 1.7 1 2.3-.8 1.7 2.9-1.8 1.6v2l1.8 1.6-1.7 2.9-2.3-.8-1.7 1-.5 2.4h-3.4l-.5-2.4-1.7-1-2.3.8-1.7-2.9 1.8-1.6v-2L3.9 8.5l1.7-2.9 2.3.8 1.7-1z"/>',
    map: '<path d="M3.5 6.5 9 4l6 2.5L20.5 4v13.5L15 20l-6-2.5-5.5 2.5z"/><path d="M9 4v13.5M15 6.5V20"/>',
  };
  function icon(name) {
    const s = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    s.setAttribute("viewBox", "0 0 24 24");
    s.setAttribute("fill", "none");
    s.setAttribute("stroke", "currentColor");
    s.setAttribute("stroke-width", "2");
    s.setAttribute("stroke-linecap", "round");
    s.setAttribute("stroke-linejoin", "round");
    s.setAttribute("aria-hidden", "true");
    s.innerHTML = ICONS[name] || "";
    return s;
  }

  // Links out of the card. The robot's device page comes from the entity registry; the map editor is the add-on's own
  // panel, which the add-on publishes as the device's configuration_url (homeassistant://app/<slug>: a fork has its
  // own slug). Without it, an add-on panel in the sidebar whose slug ends in mova_local is used.
  const PANEL_URL = /^homeassistant:\/\/(?:app|hassio\/ingress)\/([a-z0-9_]+)\/?$/;
  function devicePath(h, vac) {
    const e = h && h.entities && h.entities[vac];
    return e && e.device_id ? `/config/devices/device/${encodeURIComponent(e.device_id)}` : null;
  }
  function mapPath(h, vac) {
    if (!h) return null;
    const e = h.entities && h.entities[vac];
    const dev = e && e.device_id && h.devices ? h.devices[e.device_id] : null;
    const m = dev && typeof dev.configuration_url === "string" ? PANEL_URL.exec(dev.configuration_url) : null;
    let slug = m ? m[1] : null;
    if (!slug) {
      const p = Object.values(h.panels || {}).find((x) => x && x.config
        && /^(?:[a-z0-9]+_)?mova_local$/.test(String(x.config.addon || x.config.ingress || "")));
      slug = p ? String(p.config.addon || p.config.ingress) : null;
    }
    if (!slug) return null;
    // current Home Assistant: the app panel hands "/map" to the add-on's page, which opens the map editor
    const app = Object.values(h.panels || {}).some((x) => x && x.component_name === "app");
    return app ? `/app/${slug}/map` : `/hassio/ingress/${slug}`;
  }
  function navigate(path) {
    history.pushState(null, "", path);
    window.dispatchEvent(new CustomEvent("location-changed", { detail: { replace: false } }));
  }

  // Watches entity ids and runs only the bindings whose entities changed.
  class Binder {
    constructor() { this.watch = new Map(); this.last = new Map(); }
    on(list, fn) {
      for (const id of list) {
        if (!this.watch.has(id)) this.watch.set(id, new Set());
        this.watch.get(id).add(fn);
      }
    }
    update(h, force) {
      const run = new Set();
      for (const [id, fns] of this.watch) {
        const st = h.states[id];
        if (force || st !== this.last.get(id)) { this.last.set(id, st); for (const f of fns) run.add(f); }
      }
      for (const f of run) {
        try { f(h); } catch (e) { console.error(`${TAG}: binding failed`, e); }
      }
    }
  }

  function detectPrefix(h) {
    for (const id of Object.keys(h.states)) {
      if (!id.startsWith("vacuum.")) continue;
      const p = id.slice(7);
      if (h.states[`sensor.${p}_self_wash_base_status`] || h.states[`sensor.${p}_clean_water_tank_status`]) return p;
    }
    return null;
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Shared controls

  function iconButton(name, label, onclick) {
    return el("button", { class: "ibtn", title: label, "aria-label": label, onclick }, icon(name));
  }

  // Modal confirmation, one per card. It opens centred in the top layer, away from the button that was clicked.
  // Focus starts on Cancel, and the confirm button ignores clicks for GUARD_MS after opening, so the second click
  // of a double-click cannot confirm. Escape and a click on the backdrop cancel.
  const GUARD_MS = 600;
  function ConfirmDialog() {
    const title = el("h3", { class: "cf-t", id: "cf-t" }), body = el("p", { class: "cf-b" });
    const cancel = el("button", { class: "btn", type: "button", text: "Cancel" });
    const ok = el("button", { class: "btn danger", type: "button" });
    // the dialog has no padding of its own: a click whose target is the dialog itself is a click on the backdrop
    const dlg = el("dialog", { class: "confirm", "aria-labelledby": "cf-t" },
      el("div", { class: "cf-in" }, title, body, el("div", { class: "cf-a" }, cancel, ok)));
    let resolve = null, openedAt = 0;
    const finish = (yes) => {
      if (!resolve) return;
      const r = resolve; resolve = null;
      if (dlg.open) dlg.close();
      r(yes);
    };
    cancel.addEventListener("click", () => finish(false));
    ok.addEventListener("click", () => { if (performance.now() - openedAt >= GUARD_MS) finish(true); });
    dlg.addEventListener("cancel", (e) => { e.preventDefault(); finish(false); });
    dlg.addEventListener("click", (e) => { if (e.target === dlg) finish(false); });
    dlg.addEventListener("close", () => finish(false));
    return {
      el: dlg,
      ask({ title: t, body: b, okLabel }) {
        finish(false);
        title.textContent = t; body.textContent = b; ok.textContent = okLabel || "OK";
        openedAt = performance.now();
        dlg.showModal();
        cancel.focus();
        return new Promise((r) => { resolve = r; });
      },
    };
  }

  // Note under a select control that cannot be changed right now, saying why (ENTITIES 5.4 availability rules).
  function lockNote(h, E, id) {
    const s = h.states[id];
    if (!s || s.state !== "unavailable") return "";
    const g = sv(h, E.genius);
    if (id !== E.genius && g && g !== "off") return "Managed by CleanGenius";
    const vs = sv(h, E.vac), task = sv(h, E.task);
    if (vs === "cleaning" || vs === "paused" || vs === "returning" || (task && task !== "completed")) {
      return "Locked while a task is open. Stop the task to change it.";
    }
    const mode = selectValue(h, E, E.mode, "cleaning_mode");
    if (id === E.suction && mode === "mopping") return "Not used when mopping only";
    if (id === E.humidity && mode === "sweeping") return "Not used when sweeping only";
    if (id === E.genius) return "The robot has not reported this setting yet";
    return "Not available right now";
  }

  // Current option of a select; while the select is unavailable, the vacuum's read-only attribute (ENTITIES 5.1).
  function selectValue(h, E, id, vacAttr) {
    return sv(h, id) || toKey(at(h, E.vac, vacAttr));
  }

  function Segmented(ctx, id, pairs, vacAttr, title) {
    const { E } = ctx;
    const btns = pairs.map(([v, label]) => {
      const b = el("button", { class: "seg-b", "data-v": v, text: label });
      b.addEventListener("click", () => {
        if (b.disabled || b.getAttribute("aria-pressed") === "true") return;
        for (const o of btns) attr(o, "aria-pressed", o === b);
        ctx.call("select", "select_option", { entity_id: id, option: v }).then(() => ctx.recheck(id));
      });
      return b;
    });
    const group = el("div", { class: "seg", role: "group", "aria-label": title }, btns);
    const note = el("span", { class: "note" });
    const row = el("div", { class: "seg-row" }, el("span", { class: "seg-l", text: title }), group, note);
    ctx.bind([id, E.vac, E.genius, E.task, E.mode], (h) => {
      const cur = selectValue(h, E, id, vacAttr);
      const ok = avail(h, id) && !!h.states[id];
      for (const b of btns) { attr(b, "aria-pressed", b.dataset.v === cur); attr(b, "disabled", !ok); }
      show(row, !!h.states[id] || !!cur);
      text(note, lockNote(h, E, id));
    });
    return row;
  }

  function Stepper(ctx, id, pairs, vacAttr, title) {
    const { E } = ctx;
    const input = el("input", { type: "range", min: 0, max: pairs.length - 1, step: 1, "aria-label": title });
    const val = el("b");
    const note = el("span", { class: "note" });
    let dragging = false;
    input.addEventListener("pointerdown", () => { dragging = true; });
    input.addEventListener("input", () => { text(val, pairs[input.value][1]); });
    input.addEventListener("change", () => {
      dragging = false;
      ctx.call("select", "select_option", { entity_id: id, option: pairs[input.value][0] }).then(() => ctx.recheck(id));
    });
    const box = el("div", { class: "stepper" },
      el("div", { class: "sl-head" }, el("span", { text: title }), val),
      input,
      el("div", { class: "ticks" }, pairs.map(([, l]) => el("span", { text: l }))),
      note);
    ctx.bind([id, E.vac, E.genius, E.task, E.mode], (h) => {
      const cur = selectValue(h, E, id, vacAttr);
      const i = pairs.findIndex(([k]) => k === cur);
      if (!dragging && i >= 0 && input.value !== String(i)) { input.value = String(i); W.writes++; }
      if (!dragging) text(val, i >= 0 ? pairs[i][1] : "\u2013");
      attr(input, "disabled", !(avail(h, id) && h.states[id]));
      show(box, !!h.states[id] || i >= 0);
      text(note, lockNote(h, E, id));
    });
    return box;
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Widgets

  function Header(ctx) {
    const { E } = ctx;
    const model = el("span");
    const word = el("span", { class: "word" });
    const pct = el("span", { class: "pct" });
    const fill = el("span", { class: "bat-fill" });
    const bolt = icon("bolt"); bolt.classList.add("bolt");
    const bat = el("span", { class: "bat", "aria-hidden": "true" }, fill, bolt);
    const sub = el("div", { class: "sub" });
    const alertText = el("span", { class: "al-text" });
    const clear = el("button", { class: "btn small", text: "Clear warning", onclick: () => ctx.press(E.btnClear) });
    const alert = el("div", { class: "alert", role: "status" }, icon("alert"), alertText, clear);

    ctx.bind([E.vac], (h) => text(model, at(h, E.vac, "friendly_name") || "Robot vacuum"));

    // the two links: hrefs follow the registries (looked at when the vacuum's state changes, and on each click)
    function link(name, label, find, missing) {
      const a = el("a", { class: "ilink", href: "#", "aria-label": label, title: label }, icon(name));
      a.addEventListener("click", (ev) => {
        if (ev.button !== 0 || ev.ctrlKey || ev.metaKey || ev.shiftKey || ev.altKey) return;  // new tab: the browser's
        ev.preventDefault();
        const path = ctx.demo ? null : find(ctx.hass(), E.vac);
        if (path) navigate(path);
        else ctx.toast(ctx.demo ? `Demo mode: this opens ${label.toLowerCase()}.` : missing);
      });
      return a;
    }
    const cog = link("cog", "The robot's device page", devicePath,
      `${E.vac} has no device in Home Assistant's registry.`);
    const mapLink = link("map", "The map editor", mapPath,
      "The map editor's address is not known yet: update and restart the MOVA Local add-on.");
    ctx.bind([E.vac], (h) => {
      if (ctx.demo) return;
      attr(cog, "href", devicePath(h, E.vac) || "#");  // "#": still a link for the keyboard; the click says why
      attr(mapLink, "href", mapPath(h, E.vac) || "#");
    });

    ctx.bind([E.vac], (h) => {
      const s = h.states[E.vac];
      const vs = s ? s.state : null;
      text(word, !s || vs === "unavailable" ? "Offline" : VSTATE[vs] || pretty(vs));
      cls(word, "err", vs === "error" || !s || vs === "unavailable");
    });

    ctx.bind([E.battery, E.charging], (h) => {
      const b = num(h, E.battery);
      text(pct, b == null ? "\u2013" : b);
      css(fill, "width", `${b == null ? 0 : clamp(b, 0, 100)}%`);
      cls(bat, "low", b != null && b <= 20);
      show(bolt, sv(h, E.charging) === "on");
    });

    ctx.bind([E.vac, E.state, E.progress, E.area, E.time, E.room, E.error, E.suction], (h) => {
      const vs = sv(h, E.vac);
      const detail = sv(h, E.state);
      const out = [];
      if (vs === "error") {
        out.push(at(h, E.error, "description") || pretty(sv(h, E.error)) || "Error");
      } else if (vs === "cleaning" || vs === "paused") {
        if (detail) out.push(pretty(detail));
        const room = sv(h, E.room); if (room) out.push(room);
        const p = num(h, E.progress); if (p != null) out.push(`${p} %`);
        const a = num(h, E.area); if (a != null) out.push(`${a} m\u00b2`);
        const t = num(h, E.time); if (t != null) out.push(fmtMin(t));
      } else {
        if (detail) out.push(pretty(detail));
        const mode = selectValue(h, E, E.mode, "cleaning_mode");
        if (mode) out.push(labelOf(MODES, mode));
        const suction = selectValue(h, E, E.suction, "suction_level");
        if (suction) out.push(`${labelOf(SUCTION, suction)} suction`);
      }
      text(sub, out.join(" \u00b7 "));
    });

    ctx.bind([E.vac, E.problem, E.error, E.lowWater, E.btnClear], (h) => {
      let msg = "", tone = "warn";
      if (!h.states[E.vac]) {
        msg = `${E.vac} not found. Check the entity prefix in the card settings.`; tone = "bad";
      } else if (sv(h, E.problem) === "on") {
        const type = at(h, E.problem, "type"), code = at(h, E.problem, "code");
        if (type === "error" || type === "warning") msg = at(h, E.error, "description") || pretty(code);
        else if (type === "low_water") msg = pretty(sv(h, E.lowWater) || code);
        else msg = pretty(code) || "Check the station";
        tone = type === "error" ? "bad" : "warn";
      }
      text(alertText, msg);
      attr(alert, "data-tone", tone);
      show(alert, !!msg);
      show(clear, !!msg && avail(h, E.btnClear) && !!h.states[E.btnClear]);
    });

    return el("header", { class: "head" },
      el("div", { class: "model" }, model, ctx.demo ? el("span", { class: "badge", text: "Demo" }) : null,
        el("span", { class: "links" }, cog, mapLink)),
      el("div", { class: "title" }, word, el("span", { class: "pct-wrap" }, pct, el("small", { text: "%" })), bat),
      sub, alert);
  }

  function Station(ctx) {
    const { E } = ctx;
    function win(label, cls_) {
      const state = el("div", { class: "w-state" });
      const extra = el("div", { class: "w-extra" });
      const n = el("div", { class: `win ${cls_ || ""}` }, state, el("div", { class: "w-label", text: label }), extra);
      return { n, state, extra };
    }
    function bindWin(w, id, table, hint) {
      ctx.bind([id], (h) => {
        const v = sv(h, id);
        const [word, tone] = table[v] || (v ? [pretty(v), "warn"] : ["\u2013", "off"]);
        text(w.state, word);
        attr(w.n, "data-tone", tone);
        if (hint) text(w.extra, WIN_HINT[v] || "");
        show(w.n, !!h.states[id]);
      });
    }

    const dirty = win("Dirty water", "dirty");
    const clean = win("Clean water", "water");
    const det = win("Detergent", "det");
    const dust = win("Dust bag", "dust");
    const anti = win("Antiscalant", "anti");
    bindWin(dirty, E.dirty, WIN.dirty, true);
    // clean water: tank status plus the low-water warning (4.41), which is the more precise of the two
    bindWin(det, E.detergent, WIN.det, false); // extra: dosing chips
    bindWin(dust, E.dustBag, WIN.dust, false); // extra text: bag-drying binding below

    ctx.bind([E.clean, E.lowWater], (h) => {
      const v = sv(h, E.clean);
      const lw = sv(h, E.lowWater);
      const warn = !!lw && lw !== "no_warning";
      let [word, tone] = WIN.clean[v] || (v ? [pretty(v), "warn"] : ["\u2013", "off"]);
      if (warn && tone === "ok") { word = "Low"; tone = "warn"; }
      text(clean.state, word);
      attr(clean.n, "data-tone", tone);
      text(clean.extra, warn ? pretty(lw) : WIN_HINT[v] || "");
      show(clean.n, !!h.states[E.clean]);
    });

    // detergent: the two dosing settings, and the level when the robot reports one
    const chipB = el("span", { class: "chip" }), chipC = el("span", { class: "chip" });
    const detLevel = el("span", { class: "level" }, el("span"));
    det.extra.append(el("div", { class: "chips" }, chipB, chipC), detLevel);
    ctx.bind([E.detB, E.detC, E.detergentLeft, E.detergent], (h) => {
      for (const [chip, id, name] of [[chipB, E.detB, "Tank B"], [chipC, E.detC, "Fluid C"]]) {
        const v = sv(h, id);
        text(chip, `${name} \u00b7 ${v ? pretty(v) : "\u2013"}`);
        show(chip, !!h.states[id]);
        cls(chip, "on", !!v && v !== "off");
      }
      const left = num(h, E.detergentLeft);
      show(detLevel, left != null);
      if (left != null) css(detLevel.firstChild, "width", `${clamp(left, 0, 100)}%`);
    });

    // dust bag drying
    ctx.bind([E.dustBag, E.bagDrying, E.bagDryLeft], (h) => {
      const d = sv(h, E.bagDrying);
      if (d === "drying") {
        const left = num(h, E.bagDryLeft);
        text(dust.extra, `Drying${left != null ? ` \u00b7 ${left} min left` : ""}`);
      } else text(dust.extra, WIN_HINT[sv(h, E.dustBag)] || "");
    });

    // antiscalant: the one fluid the robot reports as a percentage
    const antiLevel = el("span", { class: "level" }, el("span"));
    anti.extra.append(antiLevel);
    ctx.bind([E.antiscalant], (h) => {
      const v = num(h, E.antiscalant);
      show(anti.n, !!h.states[E.antiscalant]);
      text(anti.state, v == null ? "\u2013" : `${v} %`);
      attr(anti.n, "data-tone", v == null ? "off" : v <= 10 ? "bad" : v <= 25 ? "warn" : "ok");
      css(antiLevel.firstChild, "width", `${v == null ? 0 : clamp(v, 0, 100)}%`);
    });

    // dock strip: where the robot is and what the base is doing
    const robot = el("span", { class: "robot" });
    robot.innerHTML = '<svg viewBox="0 0 40 40" aria-hidden="true"><circle cx="20" cy="20" r="16.5" fill="none" stroke="currentColor" stroke-width="2.5"/><circle cx="20" cy="13.5" r="4.5" fill="none" stroke="currentColor" stroke-width="2.5"/></svg>';
    const where = el("div", { class: "dock-t" }), whereSub = el("div", { class: "dock-s" });
    const act = el("div", { class: "dock-t" }), actSub = el("div", { class: "dock-s" });
    const actBar = el("span", { class: "level" }, el("span"));
    ctx.bind([E.vac, E.state, E.room, E.mopPad, E.charging, E.battery], (h) => {
      const vs = sv(h, E.vac);
      const onDock = vs === "docked";
      text(where, onDock ? "On dock" : !vs ? "Offline" : vs === "returning" ? "Returning" : "Away");
      const room = sv(h, E.room);
      const pads = sv(h, E.mopPad);
      const bits = [];
      if (onDock) bits.push(pretty(sv(h, E.state)) || "Docked");
      else if (room) bits.push(room);
      if (pads) bits.push(`Mop pads ${pretty(pads).toLowerCase()}`);
      text(whereSub, bits.join(" \u00b7 "));
      attr(robot, "data-tone", vs === "error" ? "bad" : sv(h, E.charging) === "on" ? "ok" : onDock ? "idle" : "away");
    });
    ctx.bind([E.base, E.dryProgress, E.dryLeft, E.autoEmpty, E.drainage, E.hotWater], (h) => {
      const base = sv(h, E.base);
      const empty = sv(h, E.autoEmpty);
      let t = "Station idle", s = "", p = null;
      if (empty === "active") t = "Emptying dust bin";
      else if (base === "washing" || base === "clean_add_water") { t = "Washing mop pads"; }
      else if (base === "paused") t = "Wash paused";
      else if (base === "drying") {
        t = "Drying mop pads";
        p = num(h, E.dryProgress);
        const left = num(h, E.dryLeft);
        s = [p != null ? `${p} %` : "", left != null ? `${fmtMin(left)} left` : ""].filter(Boolean).join(" \u00b7 ");
      } else if (base && base !== "idle") t = pretty(base);
      if (sv(h, E.drainage) === "draining") t = "Draining";
      if (!s && sv(h, E.hotWater)) s = `Hot water ${sv(h, E.hotWater)}`;
      text(act, t); text(actSub, s);
      show(actBar, p != null);
      if (p != null) css(actBar.firstChild, "width", `${clamp(p, 0, 100)}%`);
    });
    const dock = el("div", { class: "dock" }, robot,
      el("div", { class: "dock-col" }, where, whereSub),
      el("div", { class: "dock-col right" }, act, actSub, actBar));

    // station buttons; labels follow what the base is doing
    function action(id, ic, labelFn, watch) {
      const label = el("span");
      const b = el("button", { class: "btn", onclick: () => ctx.press(id) }, icon(ic), label);
      ctx.bind([id, ...watch], (h) => {
        show(b, !!h.states[id]);
        attr(b, "disabled", !avail(h, id));
        text(label, labelFn(h));
      });
      return b;
    }
    const actions = el("div", { class: "st-actions" },
      action(E.btnWash, "drop", (h) => ({ washing: "Pause wash", paused: "Resume wash" })[sv(h, E.base)] || "Wash mops", [E.base]),
      action(E.btnDry, "wind", (h) => (sv(h, E.base) === "drying" ? "Stop drying" : "Dry mops"), [E.base]),
      action(E.btnEmpty, "bin", (h) => (sv(h, E.autoEmpty) === "active" ? "Emptying\u2026" : "Empty bin"), [E.autoEmpty]),
      action(E.btnBagDry, "wind", (h) => (sv(h, E.bagDrying) === "drying" ? "Stop bag drying" : "Dry dust bag"), [E.bagDrying]));

    return el("section", { class: "station", "aria-label": "Station" },
      el("div", { class: "st-body" },
        el("div", { class: "st-row" }, dirty.n, clean.n),
        el("div", { class: "st-row" }, det.n, dust.n, anti.n),
        dock),
      actions);
  }

  function Care(ctx) {
    const { E, p } = ctx;
    const sumTitle = el("div", { class: "cs-t" }), sumText = el("div", { class: "cs-s" });
    const sumIcon = el("span", { class: "cs-i" });
    const summary = el("div", { class: "care-sum" }, sumIcon, el("div", {}, sumTitle, sumText));
    const okIcon = icon("check"), warnIcon = icon("wrench");
    sumIcon.append(okIcon, warnIcon);

    ctx.bind([E.maintenance], (h) => {
      const s = h.states[E.maintenance];
      const items = (s && Array.isArray(s.attributes.items)) ? s.attributes.items : [];
      const need = s && s.state === "on" && items.length > 0;
      text(sumTitle, !s ? "Maintenance" : need ? "Needs care" : "All parts fine");
      text(sumText, !s ? "No maintenance sensor yet" : need ? items.map((k) => PART_NAMES[k] || pretty(k)).join(", ")
        : "Nothing at or below 5 %");
      attr(summary, "data-tone", need ? "warn" : "ok");
      show(okIcon, !need); show(warnIcon, need);
    });

    // station checks: small tiles, each shown only when the robot has the entity
    const tiles = [
      ["Mop pads", E.mopPad], ["Low water", E.lowWater], ["Hot water", E.hotWater], ["Drainage", E.drainage],
      ["Dust bag drying", E.bagDrying], ["Auto empty", E.autoEmpty],
    ].map(([k, id]) => {
      const v = el("div", { class: "kv-v" });
      const n = el("div", { class: "kv-i" }, el("div", { class: "kv-k", text: k }), v);
      ctx.bind([id], (h) => {
        const s = sv(h, id);
        show(n, !!h.states[id]);
        text(v, s ? pretty(s) : "\u2013");
        const warn = (id === E.lowWater && s && s !== "no_warning") || (id === E.mopPad && s === "not_installed");
        attr(n, "data-tone", warn ? "warn" : null);
      });
      return n;
    });

    // consumables: the list holds the parts the robot reports; it is rebuilt only when that set changes
    const list = el("div", { class: "parts" });
    const watch = PARTS.flatMap((pt) => [
      `sensor.${p}_${pt.left}`, pt.hours ? `sensor.${p}_${pt.hours}` : null, `button.${p}_${pt.reset}`,
    ].filter(Boolean));
    let sig = null, rows = [];
    ctx.bind(watch, (h) => {
      const present = PARTS.filter((pt) => h.states[`sensor.${p}_${pt.left}`]);
      const s = present.map((pt) => pt.key + (h.states[`button.${p}_${pt.reset}`] ? "+" : "")).join(",");
      if (s !== sig) {
        sig = s; W.rebuilds++;
        rows = present.map((pt) => partRow(ctx, pt, !!h.states[`button.${p}_${pt.reset}`]));
        list.replaceChildren(...rows.map((r) => r.n));
        if (!rows.length) list.append(el("div", { class: "empty", text: "No consumable sensors found." }));
      }
      for (const r of rows) r.update(h);
    });

    const totals = el("div", { class: "totals" });
    ctx.bind([E.count, E.totalArea, E.totalTime, E.firmware], (h) => {
      const out = [];
      const c = num(h, E.count), a = num(h, E.totalArea), t = num(h, E.totalTime), f = sv(h, E.firmware);
      if (c != null) out.push(`${c} cleanings`);
      if (a != null) out.push(`${a.toLocaleString("en")} m\u00b2 in total`);
      if (t != null) out.push(`${Math.round(t / 60).toLocaleString("en")} h in total`);
      if (f) out.push(`Firmware ${f}`);
      text(totals, out.join(" \u00b7 "));
    });

    return el("div", { class: "care" }, summary,
      el("div", { class: "sec-t", text: "Station" }), el("div", { class: "kv" }, tiles),
      el("div", { class: "sec-t", text: "Consumables" }), list, totals);
  }

  function partRow(ctx, pt, hasReset) {
    const L = `sensor.${ctx.p}_${pt.left}`;
    const H = pt.hours ? `sensor.${ctx.p}_${pt.hours}` : null;
    const R = `button.${ctx.p}_${pt.reset}`;
    const pct = el("span", { class: "p-pct" }), hrs = el("span", { class: "p-hrs" });
    const fill = el("span", { class: "bar-fill" });
    const reset = hasReset ? el("button", { class: "btn small", type: "button", text: "Reset", onclick: () =>
      ctx.confirm({
        title: `Reset ${pt.name}?`,
        body: pt.key === "scale_inhibitor"
          ? "Sets the antiscalant level back to 100 %. Do this only after you refilled it."
          : "Sets the counter back to 100 %. Do this only after you replaced or cleaned the part.",
        okLabel: "Reset",
      }).then((yes) => { if (yes) ctx.press(R); }) }) : el("span");
    const n = el("div", { class: "part" }, el("span", { class: "p-name", text: pt.name }),
      el("span", { class: "bar" }, fill), pct, hrs, reset);
    return {
      n,
      update(h) {
        const v = num(h, L);
        text(pct, v == null ? "\u2013" : `${v} %`);
        css(fill, "width", `${v == null ? 0 : clamp(v, 0, 100)}%`);
        attr(n, "data-tone", v == null ? "off" : v <= 5 ? "bad" : v <= 20 ? "warn" : "ok");
        const hv = H ? num(h, H) : null;
        text(hrs, hv == null ? "" : `${hv} h left`);
        if (hasReset) attr(reset, "disabled", !avail(h, R));
      },
    };
  }

  // ---- floor plan (Rooms tab): drawn once per map, then only classes and the robot's transform change
  const SVG_NS = "http://www.w3.org/2000/svg";
  function sel(tag, a) {
    const n = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(a || {})) n.setAttribute(k, v);
    return n;
  }

  // One closed outline from a room's wall segments [[x0, y0, x1, y1], ...] (mm), ends matched within tol;
  // null when they do not close into one ring.
  function chainWalls(walls, tol) {
    if (!Array.isArray(walls) || walls.length < 3 || !walls.every((w) => Array.isArray(w) && w.length >= 4)) return null;
    const near = (a, b) => Math.abs(a[0] - b[0]) <= tol && Math.abs(a[1] - b[1]) <= tol;
    const segs = walls.map((w) => [[w[0], w[1]], [w[2], w[3]]]);
    const ring = [segs[0][0], segs[0][1]];
    const used = new Set([0]);
    while (used.size < segs.length) {
      const end = ring[ring.length - 1];
      let next = -1;
      for (let i = 0; i < segs.length && next < 0; i++) {
        if (used.has(i)) continue;
        if (near(segs[i][0], end)) { ring.push(segs[i][1]); next = i; }
        else if (near(segs[i][1], end)) { ring.push(segs[i][0]); next = i; }
      }
      if (next < 0) return null;
      used.add(next);
    }
    if (!near(ring[0], ring[ring.length - 1])) return null;
    ring.pop();
    return ring;
  }

  // Room ids from the hide_rooms option: a list, or text such as "6, 7".
  function idSet(v) {
    const list = Array.isArray(v) ? v : typeof v === "string" ? v.split(/[\s,;]+/) : v == null ? [] : [v];
    return new Set(list.map(Number).filter(Number.isInteger));
  }

  function planSig(fp) {
    if (!fp || typeof fp !== "object" || !fp.rooms) return "none";
    let n = 0, sum = 0;
    for (const [id, walls] of Object.entries(fp.rooms)) {
      n++; sum += Number(id) * 7;
      for (const w of walls || []) for (let i = 0; i < 4; i++) sum += (Number(w[i]) || 0) * (i + 1);
    }
    for (const d of fp.doors || []) for (let i = 0; i < 4; i++) sum += (Number(d[i]) || 0) * (i + 5);
    return `${n}:${sum}`;
  }

  function FloorPlan(ctx) {
    const { E } = ctx;
    const rot = [0, 90, 180, 270].includes(Number(ctx.config.map_rotation)) ? Number(ctx.config.map_rotation) : 0;
    const svg = sel("svg", { class: "plan", role: "group", "aria-label": "Floor plan: tap rooms to select them" });
    const roomsG = sel("g"), doorsG = sel("g"), labelsG = sel("g", { class: "labels" });
    const dock = sel("g", { class: "dock off" }), bot = sel("g", { class: "bot off" });
    const dockBody = sel("rect");
    const dockTitle = sel("title"); dockTitle.textContent = "Dock";
    dock.append(dockTitle, dockBody);
    const botTitle = sel("title"); botTitle.textContent = "Robot";
    const botBody = sel("circle"), botNose = sel("line", { x1: 0, y1: 0, y2: 0 });
    bot.append(botTitle, botBody, botNose);
    svg.append(roomsG, doorsG, labelsG, dock, bot);
    // mm -> drawing units: y flipped (the robot's y points up), then turned clockwise by map_rotation
    const P = (x, y) => {
      let X = x, Y = -y;
      for (let r = rot; r > 0; r -= 90) [X, Y] = [-Y, X];
      return [X, Y];
    };
    const shapes = new Map();
    let key = null, placed = false;

    function toggle(id) {
      if (ctx.selection.has(id)) ctx.selection.delete(id); else ctx.selection.add(id);
      ctx.selChanged();
    }

    function build(list, fp, charger) {
      shapes.clear();
      roomsG.replaceChildren(); doorsG.replaceChildren(); labelsG.replaceChildren();
      const drawn = [];
      for (const r of list) {
        const walls = fp && fp.rooms ? fp.rooms[String(r.room_id)] : null;
        let ring = walls ? chainWalls(walls, 60) : null;
        if (!ring && [r.x0, r.y0, r.x1, r.y1].every(Number.isFinite)) {
          ring = [[r.x0, r.y0], [r.x1, r.y0], [r.x1, r.y1], [r.x0, r.y1]];
        }
        if (ring) drawn.push([r, ring.map(([x, y]) => P(x, y))]);
      }
      if (!drawn.length) return;
      const pts = drawn.flatMap(([, ring]) => ring);
      const xs = pts.map((q) => q[0]), ys = pts.map((q) => q[1]);
      const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
      const span = Math.max(x1 - x0, y1 - y0, 1000), pad = span * 0.03;
      svg.setAttribute("viewBox", `${x0 - pad} ${y0 - pad} ${x1 - x0 + 2 * pad} ${y1 - y0 + 2 * pad}`);
      const fs = clamp(span / 26, 160, 600);
      // markers scale with the map, so they stay visible on a large plan (a real robot is 350 mm wide)
      const rb = Math.max(175, span / 40);
      botBody.setAttribute("r", Math.round(rb));
      botNose.setAttribute("x2", Math.round(rb * 0.85));
      for (const [k, v] of Object.entries({ x: -rb, y: -rb * 0.7, width: 2 * rb, height: 1.4 * rb, rx: rb * 0.3 })) {
        dockBody.setAttribute(k, Math.round(v));
      }
      for (const [r, ring] of drawn) {
        const id = r.room_id, name = r.name || `Room ${id}`;
        const g = sel("g", { class: "proom", role: "button", tabindex: "0", "aria-pressed": "false", "aria-label": name });
        g.append(sel("polygon", { points: ring.map((q) => `${Math.round(q[0])},${Math.round(q[1])}`).join(" ") }));
        g.addEventListener("click", () => toggle(id));
        g.addEventListener("keydown", (e) => {
          if (e.key === "Enter" || e.key === " ") { e.preventDefault(); toggle(id); }
        });
        roomsG.append(g);
        let [lx, ly] = Number.isFinite(r.x) && Number.isFinite(r.y) ? P(r.x, r.y)
          : [ring.reduce((a, q) => a + q[0], 0) / ring.length, ring.reduce((a, q) => a + q[1], 0) / ring.length];
        // the name shrinks to fit its room, down to half size
        const rw = Math.max(...ring.map((q) => q[0])) - Math.min(...ring.map((q) => q[0]));
        const rh = Math.max(...ring.map((q) => q[1])) - Math.min(...ring.map((q) => q[1]));
        const f = clamp(Math.min(fs, 0.9 * rw / (name.length * 0.6), rh * 0.4), fs * 0.5, fs);
        const t = sel("text", { x: Math.round(lx), y: Math.round(ly), "font-size": Math.round(f) });
        t.textContent = name;
        const mark = sel("text", { class: "mark", x: Math.round(lx), y: Math.round(ly + f * 1.15), "font-size": Math.round(f) });
        labelsG.append(t, mark);
        shapes.set(id, { g, mark });
      }
      for (const d of fp && Array.isArray(fp.doors) ? fp.doors : []) {
        if (!Array.isArray(d) || d.length < 4) continue;
        const [ax, ay] = P(d[0], d[1]), [bx, by] = P(d[2], d[3]);
        doorsG.append(sel("line", { class: "door", x1: Math.round(ax), y1: Math.round(ay), x2: Math.round(bx), y2: Math.round(by) }));
      }
      if (charger && Number.isFinite(charger.x) && Number.isFinite(charger.y)) {
        const [cx, cy] = P(charger.x, charger.y);
        dock.setAttribute("transform", `translate(${Math.round(cx)} ${Math.round(cy)}) rotate(${rot - (Number(charger.a) || 0)})`);
        dock.setAttribute("class", "dock");
      } else dock.setAttribute("class", "dock off");
      bot.__s_transform = undefined; placed = false;
      cls(bot, "anim", false);
    }

    return {
      node: svg,
      // Draws the plan when the map changed; false when there is nothing to draw (the room chips stay).
      update(h, list) {
        const fp = at(h, E.map, "floor_plan");
        const charger = at(h, E.map, "charger_position");
        const k = [at(h, E.map, "map_id"), planSig(fp), list.map((r) => `${r.room_id}:${r.name}:${r.x0},${r.y0},${r.x1},${r.y1}`).join("|"),
          charger ? `${charger.x},${charger.y},${charger.a}` : ""].join("#");
        if (k !== key) {
          key = k; W.rebuilds++;
          build(list, fp, charger);
          this.selection();
        }
        if (!shapes.size) return false;
        const vs = sv(h, E.vac);
        const running = vs === "cleaning" || vs === "paused";
        const cur = running ? at(h, E.vac, "current_segment") : null;
        const done = (running || vs === "returning") && Array.isArray(at(h, E.vac, "completed_segments"))
          ? at(h, E.vac, "completed_segments") : [];
        for (const [id, sh] of shapes) {
          cls(sh.g, "current", id === cur);
          cls(sh.g, "done", done.includes(id));
          text(sh.mark, done.includes(id) ? "\u2713" : "");
        }
        const pos = at(h, E.map, "vacuum_position");
        const away = vs !== "docked" && pos && Number.isFinite(pos.x) && Number.isFinite(pos.y);
        cls(bot, "off", !away);
        if (away) {
          const [X, Y] = P(pos.x, pos.y);
          css(bot, "transform", `translate(${Math.round(X)}px, ${Math.round(Y)}px) rotate(${Math.round(rot - (Number(pos.a) || 0))}deg)`);
          if (!placed) { placed = true; requestAnimationFrame(() => cls(bot, "anim", true)); }
        } else if (placed) { placed = false; cls(bot, "anim", false); }
        return true;
      },
      selection() {
        for (const [id, sh] of shapes) {
          cls(sh.g, "sel", ctx.selection.has(id));
          attr(sh.g, "aria-pressed", ctx.selection.has(id));
        }
      },
    };
  }

  function Rooms(ctx) {
    const { E } = ctx;
    const hidden = idSet(ctx.config.hide_rooms);
    const plan = FloorPlan(ctx);
    let planShown = false;
    const grid = el("div", { class: "rooms" });
    const empty = el("div", { class: "empty", text: `No rooms yet. They appear once ${E.map} has room data.` });
    const count = el("span");
    const foot = el("div", { class: "rooms-foot" }, count,
      el("span", { class: "row" },
        el("button", { class: "btn small", text: "All", onclick: () => setAll(true) }),
        el("button", { class: "btn small", text: "None", onclick: () => setAll(false) })));
    let sig = null;
    const chips = new Map();

    function setAll(on) {
      ctx.selection.clear();
      if (on) for (const id of chips.keys()) ctx.selection.add(id);
      for (const [id, b] of chips) attr(b, "aria-pressed", ctx.selection.has(id));
      ctx.selChanged();
    }
    ctx.onSelection(() => {
      const n = ctx.selection.size;
      for (const [id, b] of chips) attr(b, "aria-pressed", ctx.selection.has(id));
      plan.selection();
      text(count, n ? `${n} of ${chips.size} selected \u00b7 press Start`
        : planShown ? "Tap rooms on the plan to clean only those." : "Tap rooms to clean only those. A green dot marks the robot during a run.");
    });

    ctx.bind([E.map, E.vac], (h) => {
      const rooms = at(h, E.map, "rooms");
      const list = rooms && typeof rooms === "object"
        ? Object.values(rooms).filter((r) => r && Number.isInteger(r.room_id) && !hidden.has(r.room_id))
          .sort((a, b) => a.room_id - b.room_id)
        : [];
      const drawn = plan.update(h, list);
      if (drawn !== planShown) {
        planShown = drawn;
        show(plan.node, drawn); show(grid, !drawn);
        ctx.selChanged();
      }
      const s = list.map((r) => `${r.room_id}:${r.name}`).join("|");
      if (s !== sig) {
        sig = s; W.rebuilds++;
        chips.clear();
        grid.replaceChildren(...list.map((r) => {
          const b = el("button", { class: "room", "aria-pressed": "false" },
            el("span", { text: r.name || `Room ${r.room_id}` }),
            el("span", { class: "r-ic" }, el("span", { class: "here", title: "The robot is here" }), icon("check")));
          b.addEventListener("click", () => {
            if (ctx.selection.has(r.room_id)) ctx.selection.delete(r.room_id); else ctx.selection.add(r.room_id);
            ctx.selChanged();
          });
          chips.set(r.room_id, b);
          return b;
        }));
        for (const id of [...ctx.selection]) if (!chips.has(id)) ctx.selection.delete(id);
        ctx.roomCount = list.length;
        show(empty, !list.length); show(foot, list.length > 0);
        ctx.selChanged();
      }
      // while docked the robot "is" in the dock's room; mark rooms only during a run
      const vs = sv(h, E.vac);
      const running = vs === "cleaning" || vs === "paused";
      const cur = running ? at(h, E.vac, "current_segment") : null;
      const done = (running || vs === "returning") && Array.isArray(at(h, E.vac, "completed_segments"))
        ? at(h, E.vac, "completed_segments") : [];
      for (const [id, b] of chips) { cls(b, "current", id === cur); cls(b, "done", done.includes(id)); }
    });
    show(plan.node, false);
    return el("div", {}, plan.node, grid, empty, foot);
  }

  function Shortcuts(ctx) {
    const { E } = ctx;
    const list = el("div", { class: "list" });
    const empty = el("div", { class: "empty", text: "No shortcuts. Create them in the add-on or the vendor app." });
    let sig = null;
    const rows = new Map();
    ctx.bind([E.shortcuts], (h) => {
      const items = at(h, E.shortcuts, "shortcuts");
      const arr = Array.isArray(items) ? items.filter((i) => i && Number.isInteger(i.id)) : [];
      const s = arr.map((i) => `${i.id}:${i.name}`).join("|");
      if (s !== sig) {
        sig = s; W.rebuilds++; rows.clear();
        list.replaceChildren(...arr.map((i) => {
          const badge = el("span", { class: "pill", text: "Running" });
          const b = el("button", { class: "li", onclick: () =>
            ctx.call("vacuum", "send_command", { entity_id: E.vac, command: "start_shortcut", params: { id: i.id } }) },
          el("span", { class: "li-ic" }, icon("play")), el("span", { class: "li-t", text: i.name || `Shortcut ${i.id}` }), badge);
          rows.set(i.id, badge);
          return b;
        }));
        show(empty, !arr.length);
      }
      for (const i of arr) { const b = rows.get(i.id); if (b) show(b, !!i.running); }
    });
    return el("div", {}, list, empty);
  }

  // The record's status as a short task label ("Cleaning", "Room cleaning", "Shortcut", ...); anything that is not a
  // task type (idle, charging, unknown) reads "Cleaning".
  function taskLabel(status) {
    const s = typeof status === "string" ? status.trim() : "";
    return /cleaning$/i.test(s) || /^(shortcut|fast mapping)$/i.test(s) ? s : "Cleaning";
  }

  // ---- History: cleaning runs from the cleaning_history sensor, station steps and problems from HA's recorder ----

  const HISTORY_MAX = 80;
  const HISTORY_FILTERS = [["all", "All"], ["cleaning", "Cleaning"], ["station", "Station"], ["problem", "Problems"]];

  // recorder rows (compressed "s"/"a"/"lu" or full state objects) -> [{s, a, t}] sorted by time
  function series(raw) {
    return (Array.isArray(raw) ? raw : []).map((e) => ({
      s: e.s !== undefined ? e.s : e.state,
      a: (e.a !== undefined ? e.a : e.attributes) || {},
      t: typeof e.lu === "number" ? e.lu : Date.parse(e.last_updated || e.last_changed) / 1000,
    })).filter((x) => Number.isFinite(x.t)).sort((a, b) => a.t - b.t);
  }

  // periods in which keyOf(sample) is not null; a different key while one is open starts a new period
  function spans(list, keyOf) {
    const out = [];
    let cur = null;
    for (const x of list) {
      const k = keyOf(x);
      if (cur && k !== cur.key) { cur.end = x.t; out.push(cur); cur = null; }
      if (k != null && !cur) cur = { key: k, start: x.t, end: null };
    }
    if (cur) out.push(cur);
    return out;
  }

  // a button's state is the time of its last press
  function presses(list, from) {
    const seen = new Set(), out = [];
    for (const x of list) {
      const t = Date.parse(x.s) / 1000;
      if (!Number.isFinite(t) || t < from || seen.has(x.s)) continue;
      seen.add(x.s); out.push(t);
    }
    return out;
  }

  function durText(sec) {
    const m = Math.round(sec / 60);
    if (m < 1) return "< 1 min";
    if (m < 60) return `${m} min`;
    return m % 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m / 60} h`;
  }

  // The record's status as a short task label ("Cleaning", "Room cleaning", "Shortcut", ...); anything that is not a
  // task type (idle, charging, unknown) reads "Cleaning".
  function taskLabel(status) {
    const st = typeof status === "string" ? status.trim() : "";
    return /cleaning$/i.test(st) || /^(shortcut|fast mapping)$/i.test(st) ? st : "Cleaning";
  }

  function History(ctx) {
    const { E, p } = ctx;
    const days = Number(ctx.config.history_days) > 0 ? Number(ctx.config.history_days) : 7;
    const resetIds = PARTS.map((pt) => [pt, `button.${p}_${pt.reset}`]);
    const stationCleanId = `button.${p}_base_station_cleaning`;
    const plainIds = [E.base, E.autoEmpty, E.bagDrying, E.drainage, stationCleanId, ...resetIds.map(([, id]) => id)];

    let filter = "all", visible = false, timer = null, busy = false, again = false;
    let raw = {}, rawProblem = {}, from = 0, loaded = false, names = {}, namesSig = null;

    const chips = HISTORY_FILTERS.map(([k, label]) => {
      const b = el("button", { class: "seg-b", type: "button", text: label });
      b.addEventListener("click", () => { filter = k; for (const c of chips) attr(c, "aria-pressed", c === b); render(); });
      return b;
    });
    attr(chips[0], "aria-pressed", true);
    const note = el("span", { class: "note" });
    const list = el("div", { class: "hist" });
    const empty = el("div", { class: "empty" });

    function entries(h) {
      const out = [];
      const now = Date.now() / 1000;
      const name = (id) => names[id] || `Room ${id}`;
      // cleaning runs; mop washes during a run are counted into it instead of listed
      const hs = h.states[E.history];
      const runs = (hs ? Object.values(hs.attributes) : [])
        .filter((r) => r && typeof r === "object" && typeof r.timestamp === "number" && r.timestamp >= from)
        .map((r) => {
          const min = parseInt(r.cleaning_time, 10);
          return { r, start: r.timestamp, end: r.timestamp + (Number.isFinite(min) ? min * 60 : 0) + 120, washes: 0 };
        });
      for (const sp of spans(series(raw[E.base]), (x) => (
        ["washing", "paused", "clean_add_water"].includes(x.s) ? "wash" : x.s === "drying" ? "dry" : null))) {
        const c2 = sp.end ? durText(sp.end - sp.start) : "running";
        if (sp.key === "wash") {
          const run = runs.find((w) => sp.start >= w.start && sp.start <= w.end);
          if (run) { run.washes++; continue; }
          out.push({ t: sp.start, kind: "station", icon: "drop", label: "Mop washing", c2 });
        } else out.push({ t: sp.start, kind: "station", icon: "wind", label: "Mop drying", c2 });
      }
      for (const [id, on, ic, label] of [[E.autoEmpty, "active", "bin", "Dust bin emptied"],
        [E.bagDrying, "drying", "wind", "Dust bag drying"], [E.drainage, "draining", "drop", "Station water drained"]]) {
        for (const sp of spans(series(raw[id]), (x) => (x.s === on ? on : null))) {
          out.push({ t: sp.start, kind: "station", icon: ic, label, c2: sp.end ? durText(sp.end - sp.start) : "running" });
        }
      }
      for (const t of presses(series(raw[stationCleanId]), from)) {
        out.push({ t, kind: "station", icon: "drop", label: "Station self-cleaning" });
      }
      for (const [pt, id] of resetIds) {
        for (const t of presses(series(raw[id]), from)) out.push({ t, kind: "station", icon: "wrench", label: `${pt.name} reset` });
      }
      for (const sp of spans(series(rawProblem[E.problem]), (x) => (x.s === "on" ? `${x.a.type || ""}|${x.a.code || ""}` : null))) {
        const [type, code] = sp.key.split("|");
        const what = pretty(code) || "Problem";
        out.push({ t: sp.start, kind: "problem", icon: "alert", tone: type === "error" ? "bad" : "warn",
          label: type === "error" ? `Error: ${what}` : type === "warning" ? `Warning: ${what}` : what,
          c2: sp.end ? `for ${durText(sp.end - sp.start)}` : "ongoing" });
      }
      for (const w of runs) {
        const r = w.r;
        const blocked = r.blocked_rooms && typeof r.blocked_rooms === "object" ? Object.entries(r.blocked_rooms) : [];
        out.push({ t: w.start, kind: "cleaning", icon: r.completed === false ? "alert" : "check",
          tone: r.completed === false ? "warn" : "ok",
          label: [taskLabel(r.status), blocked.length ? `${blocked.map(([id]) => name(id)).join(", ")} skipped` : "",
            w.washes ? `${w.washes} mop wash${w.washes > 1 ? "es" : ""}` : ""].filter(Boolean).join(" \u00b7 "),
          title: [r.completed === false ? "Not completed" : "", ...blocked.map(([id, why]) => `${name(id)}: ${why}`)].filter(Boolean).join("\n"),
          c1: r.cleaned_area || "", c2: r.cleaning_time || "" });
      }
      return out.filter((e) => e.t <= now + 60);
    }

    function render() {
      const h = ctx.hass();
      if (!h) return;
      const fmt = new Intl.DateTimeFormat(ctx.locale(), { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
      const rows = entries(h).filter((e) => filter === "all" || e.kind === filter)
        .sort((a, b) => b.t - a.t).slice(0, HISTORY_MAX);
      W.rebuilds++;
      list.replaceChildren(...rows.map((e) => el("div", { class: "h-row", "data-tone": e.tone || "info" },
        el("span", { class: "h-ic" }, icon(e.icon)),
        el("span", { class: "h-d", text: fmt.format(new Date(e.t * 1000)) }),
        el("span", { class: "h-m", text: e.label, title: e.title || null }),
        el("span", { class: "h-n", text: e.c1 || "" }),
        el("span", { class: "h-n", text: e.c2 || "" }))));
      text(empty, loaded ? `Nothing in the last ${days} days.` : "Loading\u2026");
      show(empty, !rows.length);
    }

    // one recorder query per opening of the tab, and again shortly after a watched entity changes while it is open
    async function load() {
      const h = ctx.hass();
      if (!h) return;
      if (busy) { again = true; return; }
      busy = true;
      const end = new Date();
      from = end.getTime() / 1000 - days * 86400;
      let err = "";
      try {
        if (typeof h.callWS !== "function") throw new Error("no recorder access");
        const q = { type: "history/history_during_period", start_time: new Date(from * 1000).toISOString(),
          end_time: end.toISOString(), include_start_time_state: true, significant_changes_only: false };
        const ids = plainIds.filter((id) => h.states[id]);
        const [a, b] = await Promise.all([
          ids.length ? h.callWS({ ...q, entity_ids: ids, minimal_response: true, no_attributes: true }) : {},
          h.states[E.problem] ? h.callWS({ ...q, entity_ids: [E.problem], minimal_response: false, no_attributes: false }) : {},
        ]);
        raw = a || {}; rawProblem = b || {};
      } catch (e) {
        raw = {}; rawProblem = {};
        err = (e && e.message) || "error";
      }
      loaded = true;
      text(note, err ? `Station history unavailable (${err}); showing cleanings only` : `Last ${days} days`);
      render();
      busy = false;
      if (again) { again = false; load(); }
    }
    function schedule(ms) { clearTimeout(timer); timer = setTimeout(load, ms); }

    ctx.onTab((k) => { visible = k === "history"; if (visible) schedule(0); });
    ctx.bind([E.history, E.problem, ...plainIds], () => { if (visible && loaded) schedule(2000); });
    ctx.bind([E.map], (h) => {
      const rooms = at(h, E.map, "rooms");
      const next = {};
      if (rooms && typeof rooms === "object") {
        for (const r of Object.values(rooms)) if (r && Number.isInteger(r.room_id)) next[r.room_id] = r.name || `Room ${r.room_id}`;
      }
      const sig = Object.entries(next).map(([k, v]) => `${k}:${v}`).join("|");
      if (sig === namesSig) return; // the camera also changes with every robot position update
      namesSig = sig; names = next;
      if (loaded) render();
    });
    return el("div", {}, el("div", { class: "h-top" }, el("div", { class: "seg" }, chips), note), list, empty);
  }

  function Side(ctx) {
    const { E } = ctx;
    const defs = [["care", "Care", Care], ["rooms", "Rooms", Rooms], ["shortcuts", "Shortcuts", Shortcuts],
      ["history", "History", History]];
    const tabs = el("div", { class: "tabs", role: "tablist" });
    const body = el("div", { class: "tab-body" });
    const panes = new Map();
    for (const [k, label, fn] of defs) {
      const dot = el("span", { class: "dot", hidden: true });
      const b = el("button", { class: "tab", role: "tab", onclick: () => select(k) }, label, dot);
      const pane = el("div", { class: "pane", role: "tabpanel", "aria-label": label }, fn(ctx));
      panes.set(k, { b, pane, dot });
      tabs.append(b); body.append(pane);
    }
    function select(k) {
      if (!panes.has(k)) k = "care";
      for (const [kk, { b, pane }] of panes) { attr(b, "aria-selected", kk === k); show(pane, kk === k); }
      ctx.tabChanged(k);
    }
    select(ctx.config.default_tab || "care");
    ctx.bind([E.maintenance], (h) => show(panes.get("care").dot, sv(h, E.maintenance) === "on"));
    return el("section", { class: "side" }, tabs, body);
  }

  function Controls(ctx) {
    const { E } = ctx;
    const label = el("span", { class: "s-label" }), sub = el("span", { class: "s-sub" });
    const play = icon("play"), pause = icon("pause");
    const start = el("button", { class: "start" }, el("span", { class: "s-icon" }, play, pause),
      el("span", { class: "s-text" }, label, sub));
    const stop = iconButton("stop", "Stop", () => ctx.call("vacuum", "stop", { entity_id: E.vac }));
    const home = iconButton("home", "Return to dock", () => ctx.call("vacuum", "return_to_base", { entity_id: E.vac }));
    const locate = iconButton("locate", "Locate", () => ctx.call("vacuum", "locate", { entity_id: E.vac }));
    let mode = "start";

    start.addEventListener("click", () => {
      if (mode === "pause") return ctx.call("vacuum", "pause", { entity_id: E.vac });
      if (mode === "resume") return ctx.call("vacuum", "start", { entity_id: E.vac });
      const rooms = [...ctx.selection];
      if (rooms.length) {
        ctx.call("vacuum", "send_command", { entity_id: E.vac, command: "clean_segment", params: { segments: rooms } });
        ctx.selection.clear(); ctx.selChanged();
      } else ctx.call("vacuum", "start", { entity_id: E.vac });
    });

    const refresh = (h) => {
      if (!h) return;
      const vs = sv(h, E.vac);
      mode = vs === "cleaning" || vs === "returning" ? "pause" : vs === "paused" ? "resume" : "start";
      text(label, { pause: "Pause", resume: "Resume", start: "Start" }[mode]);
      const n = ctx.selection.size;
      let s;
      if (vs === "cleaning" || vs === "paused") {
        const p = num(h, E.progress);
        s = [pretty(sv(h, E.state)) || "Cleaning", p != null ? `${p} %` : ""].filter(Boolean).join(" \u00b7 ");
      } else if (vs === "returning") s = "Heading to the dock";
      else if (n) s = `${n} room${n > 1 ? "s" : ""} selected`;
      else s = ctx.roomCount ? `Whole house \u00b7 ${ctx.roomCount} rooms` : "Whole house";
      text(sub, s);
      show(play, mode !== "pause"); show(pause, mode === "pause");
      cls(start, "busy", mode === "pause");
      attr(start, "disabled", !vs);
      attr(stop, "disabled", !vs || vs === "docked" || vs === "idle");
      attr(home, "disabled", !vs || vs === "docked" || vs === "returning");
      attr(locate, "disabled", !vs);
    };
    ctx.bind([E.vac, E.progress, E.state], refresh);
    ctx.onSelection(() => refresh(ctx.hass()));

    return el("section", { class: "controls", "aria-label": "Cleaning controls" },
      el("div", { class: "c-actions" }, start, stop, home, locate),
      el("div", { class: "c-modes" },
        Segmented(ctx, E.mode, MODES, "cleaning_mode", "Mode"),
        ctx.config.show_cleangenius === false ? null : Segmented(ctx, E.genius, GENIUS, "cleangenius", "CleanGenius")),
      el("div", { class: "c-sliders" },
        Stepper(ctx, E.suction, SUCTION, "suction_level", "Suction"),
        Stepper(ctx, E.humidity, HUMIDITY, "mop_pad_humidity", "Mop humidity")));
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Demo: a simulated robot that produces hass-shaped objects, so every part of the card can be tried offline.

  const DEMO_ROOMS = ["Living room", "Kitchen", "Dining", "Hallway", "Bedroom", "Kids room", "Office", "Bathroom", "Laundry"];
  // A made-up flat for the demo's floor plan (mm, y up): outlines in DEMO_ROOMS order, doors, the dock.
  const DEMO_RINGS = [
    [[0, 0], [5500, 0], [5500, 4000], [1600, 4000], [1600, 3000], [0, 3000]],
    [[5500, 0], [8500, 0], [8500, 4000], [5500, 4000]],
    [[8500, 0], [12000, 0], [12000, 4000], [8500, 4000]],
    [[0, 3000], [1600, 3000], [1600, 4000], [12000, 4000], [12000, 5500], [0, 5500]],
    [[0, 5500], [4000, 5500], [4000, 9000], [0, 9000]],
    [[4000, 5500], [7000, 5500], [7000, 9000], [4000, 9000]],
    [[7000, 5500], [9500, 5500], [9500, 9000], [7000, 9000]],
    [[9500, 7000], [12000, 7000], [12000, 9000], [9500, 9000]],
    [[9500, 5500], [12000, 5500], [12000, 7000], [9500, 7000]],
  ];
  const DEMO_DOORS = [[2600, 4000, 3400, 4000], [6400, 4000, 7200, 4000], [9800, 4000, 10600, 4000],
    [5500, 1200, 5500, 2800], [1600, 5500, 2400, 5500], [5000, 5500, 5800, 5500], [7800, 5500, 8600, 5500],
    [10300, 5500, 11100, 5500], [10300, 7000, 11100, 7000]];
  const DEMO_DOCK = { x: 600, y: 500, a: 90 };
  function demoBox(i) {
    const xs = DEMO_RINGS[i].map((q) => q[0]), ys = DEMO_RINGS[i].map((q) => q[1]);
    return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  }
  function demoMapAttrs(mode) {
    const rooms = {};
    DEMO_ROOMS.forEach((name, i) => {
      const b = i === 0 ? [0, 0, 5500, 3000] : i === 3 ? [1600, 4000, 12000, 5500] : demoBox(i); // label box
      rooms[String(i + 1)] = { room_id: i + 1, name, type: 0, index: 0, color_index: i % 4,
        ...(mode === "none" ? {} : { x0: demoBox(i)[0], y0: demoBox(i)[1], x1: demoBox(i)[2], y1: demoBox(i)[3],
          x: Math.round((b[0] + b[2]) / 2), y: Math.round((b[1] + b[3]) / 2) }) };
    });
    const walls = (ring) => ring.map((q, i) => [...q, ...ring[(i + 1) % ring.length]]);
    const floor_plan = mode === "outline" ? { rooms: Object.fromEntries(DEMO_RINGS.map((r, i) => [String(i + 1), walls(r)])),
      doors: DEMO_DOORS } : null;
    return { rooms, floor_plan, map_id: 1, charger_position: { ...DEMO_DOCK } };
  }
  const DEMO_PARTS = { main_brush: [82, 246], side_brush: [61, 123], filter: [47, 70], sensor: [18, 5], wheel: [90, 27],
    mop_pad: [70, 56], silver_ion: [4, 13] };
  const PART_HOURS = { main_brush: 300, side_brush: 200, filter: 150, sensor: 30, wheel: 30, mop_pad: 80, silver_ion: 365 };

  function sameAttrs(a, b) {
    const ka = Object.keys(a), kb = Object.keys(b);
    if (ka.length !== kb.length) return false;
    for (const k of ka) if (a[k] !== b[k]) return false;
    return true;
  }

  class Demo {
    constructor(prefix, push) {
      this.p = prefix; this.E = ids(prefix); this.push = push;
      this.s = {}; this.pushes = 0; this.timer = null; this.churnTimer = null;
      this.sel = { mode: "sweeping_and_mopping", suction: "standard", humidity: "moist" };
      this.error = "no_error"; this.docked = true; this.phase = null; this.paused = false; this.task = null;
      this.base = null; this.emptyN = 0; this.bagN = 0; this.returnN = 0;
      // a small recorder for the entities the History tab asks for
      this.log = [];
      this.logged = new Set([this.E.base, this.E.autoEmpty, this.E.bagDrying, this.E.drainage, this.E.problem,
        `button.${prefix}_base_station_cleaning`, ...PARTS.map((pt) => `button.${prefix}_${pt.reset}`)]);
      this.seed();
      this.dirty = false;
      this.hass = { states: { ...this.s }, callService: (d, s, data) => this.service(d, s, data || {}),
        callWS: (msg) => this.callWS(msg),
        language: "en", locale: { language: "en" }, user: { name: "Demo" } };
    }

    put(id, state, attrs) {
      const prev = this.s[id];
      const a = { ...(prev ? prev.attributes : {}), ...(attrs || {}) };
      const st = String(state);
      if (prev && prev.state === st && sameAttrs(prev.attributes, a)) return;
      const now = new Date().toISOString();
      this.s[id] = { entity_id: id, state: st, attributes: a, context: { id: "" },
        last_changed: prev && prev.state === st ? prev.last_changed : now, last_updated: now };
      this.dirty = true;
      if (this.logged.has(id)) {
        this.log.push({ id, s: st, a, t: Date.now() / 1000 });
        if (this.log.length > 4000) this.log.splice(0, 1000);
      }
    }
    val(id) { const s = this.s[id]; return s ? s.state : null; }
    flush() {
      this.derive();
      if (!this.dirty) return;
      this.dirty = false;
      this.hass = { ...this.hass, states: { ...this.s } };
      this.pushes++;
      this.push(this.hass);
    }
    set(id, state, attrs) { this.put(id, state, attrs); this.flush(); }

    seed() {
      const E = this.E, p = this.p;
      const fn = (n) => ({ friendly_name: `Demo vacuum ${n}` });
      this.put(E.vac, "docked", { friendly_name: "Demo vacuum", fan_speed: "standard",
        fan_speed_list: ["silent", "standard", "strong", "turbo"], cleangenius: "Off",
        cleaning_mode: "Sweeping and mopping", suction_level: "Standard", mop_pad_humidity: "Moist",
        cleaning_route: "Standard", completed_segments: null, current_segment: null, vacuum_state: "charging_completed" });
      this.put(E.battery, 100, { ...fn("Battery Level"), unit_of_measurement: "%", device_class: "battery" });
      for (const [id, v] of [[E.clean, "installed"], [E.dirty, "installed"], [E.dustBag, "installed"],
        [E.detergent, "installed"], [E.drainage, "idle"], [E.hotWater, "enabled"], [E.autoEmpty, "idle"],
        [E.lowWater, "no_warning"], [E.mopPad, "installed"], [E.bagDrying, "idle"], [E.firmware, "4.3.9"]]) this.put(id, v);
      this.put(E.antiscalant, 64, { unit_of_measurement: "%" });
      this.put(E.error, "no_error", { value: 0, faults: [], description: "No error" });
      this.put(E.problem, "off", { type: null, code: null });
      for (const [k, [pct, hrs]] of Object.entries(DEMO_PARTS)) {
        const pt = PARTS.find((x) => x.key === k);
        this.put(`sensor.${p}_${pt.left}`, pct, { unit_of_measurement: "%" });
        this.put(`sensor.${p}_${pt.hours}`, hrs, { unit_of_measurement: "h" });
        this.put(`button.${p}_${pt.reset}`, "unknown");
      }
      this.put(`button.${p}_reset_antiscalant`, "unknown");
      this.put(E.count, 214); this.put(E.totalArea, 9483); this.put(E.totalTime, 11520);
      const opts = (pairs) => ({ options: pairs.map(([k]) => k) });
      this.put(E.genius, "off", opts(GENIUS));
      this.put(E.mode, this.sel.mode, opts(MODES));
      this.put(E.suction, this.sel.suction, opts(SUCTION));
      this.put(E.humidity, this.sel.humidity, opts(HUMIDITY));
      this.put(E.detB, "standard", { options: ["off", "standard", "high"] });
      this.put(E.detC, "off", { options: ["off", "standard", "high"] });
      for (const id of [E.btnWash, E.btnDry, E.btnEmpty, E.btnBagDry, E.btnClear]) this.put(id, "unknown");
      this.put(E.map, "idle", { friendly_name: "Demo vacuum Current Map", ...demoMapAttrs("outline"),
        vacuum_position: { ...DEMO_DOCK } });
      this.put(E.shortcuts, 3, { shortcuts: [{ id: 32, name: "After dinner", running: false },
        { id: 33, name: "Kitchen deep clean", running: false }, { id: 34, name: "Quick hallway", running: false }] });
      const hist = {};
      const now = Date.now() / 1000;
      const kinds = ["Cleaning", "Room cleaning", "Cleaning", "Cleaning", "Shortcut", "Room cleaning", "Zone cleaning",
        "Cleaning", "Room cleaning"];
      for (let i = 0; i < 9; i++) {
        const ts = Math.floor(now - (i + 1) * 86400 * 0.9 - 3600 * (i % 5));
        const d = new Date(ts * 1000);
        const key = `${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
        hist[key] = { timestamp: ts, cleaning_time: `${22 + (i * 7) % 30} min`, cleaned_area: `${31 + (i * 13) % 40} m\u00b2`,
          status: kinds[i], completed: i !== 3, cleanup_method: i % 3 === 1 ? "Cleangenius" : "Default mode",
          blocked_rooms: i === 3 ? { 4: "Blocked by door" } : {}, multiple_cleaning_time: 1, pet: false };
      }
      this.put(E.history, new Date(Math.max(...Object.values(hist).map((r) => r.timestamp)) * 1000).toISOString(), hist);
      // past station steps and problems, in line with the records above
      const L = (id, st, t, a) => this.log.push({ id, s: String(st), a: a || {}, t });
      Object.values(hist).forEach((r, i) => {
        const runEnd = r.timestamp + parseInt(r.cleaning_time, 10) * 60;
        if (i === 0) { L(E.base, "washing", r.timestamp + 600); L(E.base, "idle", r.timestamp + 840); } // wash during the run
        L(E.autoEmpty, "active", runEnd + 60); L(E.autoEmpty, "idle", runEnd + 150);
        L(E.base, "washing", runEnd + 200); L(E.base, "drying", runEnd + 740); L(E.base, "idle", runEnd + 740 + 7200);
      });
      const day = 86400, off = { type: null, code: null };
      L(E.problem, "on", now - 3.2 * day, { type: "error", code: "main_brush" }); L(E.problem, "off", now - 3.2 * day + 1200, off);
      L(E.problem, "on", now - 2.4 * day, { type: "dock", code: "dust_bag_check" }); L(E.problem, "off", now - 2.4 * day + 5 * 3600, off);
      L(E.problem, "on", now - 1.3 * day, { type: "low_water", code: "low_water" }); L(E.problem, "off", now - 1.3 * day + 7200, off);
      L(E.bagDrying, "drying", now - 4 * day); L(E.bagDrying, "idle", now - 4 * day + 3600);
      L(`button.${p}_reset_filter`, new Date((now - 5 * day) * 1000).toISOString(), now - 5 * day);
      this.derive();
    }

    // Derived entities, recomputed from the model and the other entities after every change.
    derive() {
      const E = this.E, p = this.p;
      const battery = Number(this.val(E.battery));
      const cleaning = this.phase === "cleaning";
      let detail, vs;
      if (this.error !== "no_error") { detail = "error"; vs = "error"; }
      else if (cleaning && !this.paused) { detail = { mopping: "mopping", sweeping: "sweeping" }[this.sel.mode] || "sweeping_and_mopping"; vs = "cleaning"; }
      else if (this.paused) { detail = "paused"; vs = "paused"; }
      else if (this.phase === "returning") { detail = "returning"; vs = "returning"; }
      else if (this.docked) {
        vs = "docked";
        detail = this.base ? (this.base.kind === "drying" ? "drying" : this.base.paused ? "washing_paused" : "washing")
          : battery < 100 ? "charging" : "charging_completed";
      } else { detail = "idle"; vs = "idle"; }
      const t = this.task;
      const done = t ? t.rooms.slice(0, Math.min(t.rooms.length, Math.floor(t.progress / 100 * t.rooms.length))) : null;
      const cur = t && cleaning && !this.paused ? t.rooms[Math.min(t.rooms.length - 1, done.length)] : null;
      this.put(E.vac, vs, { vacuum_state: detail, current_segment: cur, completed_segments: done });
      this.put(E.state, detail);
      this.put(E.task, cleaning ? (this.paused ? "room_cleaning_paused" : "room_cleaning") : "completed");
      this.put(E.charging, this.docked && battery < 100 ? "on" : "off");
      this.put(E.progress, t ? Math.min(100, Math.round(t.progress)) : "unavailable");
      this.put(E.area, t ? Math.round(t.area) : 0);
      this.put(E.time, t ? Math.round(t.time) : 0);
      this.put(E.room, cur ? DEMO_ROOMS[cur - 1] : "unavailable", { room_id: cur });
      const b = this.base;
      this.put(E.base, !b ? "idle" : b.kind === "drying" ? "drying" : b.paused ? "paused" : "washing");
      this.put(E.dryProgress, b && b.kind === "drying" ? b.progress : "unavailable");
      this.put(E.dryLeft, b && b.kind === "drying" ? Math.round(120 * (1 - b.progress / 100)) : "unavailable");
      this.put(E.error, this.error, { description: this.error === "no_error" ? "No error" : pretty(this.error) });

      // problem: first match, as ENTITIES 5.3
      let type = null, code = null;
      const lw = this.val(E.lowWater);
      if (this.error !== "no_error") { type = "error"; code = this.error; }
      else if (lw && lw !== "no_warning") { type = "low_water"; code = lw; }
      else {
        for (const [id, pre, bad] of [[E.clean, "clean_water_tank_", ["not_installed", "low_water"]],
          [E.dirty, "dirty_water_tank_", ["not_installed_or_full"]], [E.detergent, "detergent_", ["low_detergent"]],
          [E.dustBag, "dust_bag_", ["not_installed", "check"]]]) {
          if (bad.includes(this.val(id))) { type = "dock"; code = pre + this.val(id); break; }
        }
      }
      this.put(E.problem, type ? "on" : "off", { type, code });

      const items = PARTS.filter((pt) => { const v = Number(this.val(`sensor.${p}_${pt.left}`)); return this.s[`sensor.${p}_${pt.left}`] && v <= 5; }).map((pt) => pt.key);
      this.put(E.maintenance, items.length ? "on" : "off", { items });
    }

    // history/history_during_period in HA's compressed format
    callWS(msg) {
      if (!msg || msg.type !== "history/history_during_period") return Promise.reject(new Error("Demo: not simulated"));
      const start = Date.parse(msg.start_time) / 1000;
      const end = msg.end_time ? Date.parse(msg.end_time) / 1000 : Infinity;
      const out = {};
      for (const id of msg.entity_ids || []) {
        const rows = this.log.filter((e) => e.id === id).sort((a, b) => a.t - b.t);
        const before = rows.filter((e) => e.t < start).pop();
        const list = [...(msg.include_start_time_state && before ? [{ ...before, t: start }] : []),
          ...rows.filter((e) => e.t >= start && e.t <= end)];
        if (list.length) {
          out[id] = list.map((e, i) => (msg.no_attributes || (msg.minimal_response && i > 0)
            ? { s: e.s, lu: e.t } : { s: e.s, a: e.a, lu: e.t }));
        }
      }
      return Promise.resolve(out);
    }

    start() {
      if (!this.timer) this.timer = setInterval(() => this.tick(), 1000);
      this.push(this.hass);
    }
    stop() {
      clearInterval(this.timer); this.timer = null;
      clearInterval(this.churnTimer); this.churnTimer = null;
    }

    tick() {
      const E = this.E;
      const t = this.task;
      if (this.phase === "cleaning" && !this.paused && this.error === "no_error") {
        t.progress += 100 / (t.rooms.length * 6);
        t.area += 0.8; t.time += 1;
        const b = Number(this.val(E.battery));
        if (t.time % 2 === 0 && b > 5) this.put(E.battery, b - 1);
        if (t.progress >= 100) this.finish();
      } else if (this.phase === "returning" && !this.paused && --this.returnN <= 0) {
        this.phase = null; this.docked = true; this.task = null;
        if (this.washAfter) { this.base = { kind: "washing", n: 4 }; this.washAfter = false; }
      }
      if (this.base && !this.base.paused) {
        if (this.base.kind === "washing" && --this.base.n <= 0) this.base = { kind: "drying", progress: 0 };
        else if (this.base.kind === "drying" && (this.base.progress += 10) >= 100) this.base = null;
      }
      if (this.emptyN > 0 && --this.emptyN === 0) this.put(E.autoEmpty, "idle");
      if (this.bagN > 0) {
        this.bagN--;
        this.put(E.bagDryLeft, this.bagN ? this.bagN * 10 : "unavailable");
        if (!this.bagN) this.put(E.bagDrying, "idle");
      }
      const b = Number(this.val(E.battery));
      if (this.docked && b < 100) this.put(E.battery, b + 1);
      this.move();
      this.flush();
    }

    // The robot's pose: lanes across the room being cleaned, a straight way back, the dock when docked.
    move() {
      const t = this.task;
      let pos = null;
      if (this.docked) pos = { ...DEMO_DOCK };
      else if (this.phase === "cleaning" && t) {
        const k = Math.min(t.rooms.length - 1, Math.floor(t.progress / 100 * t.rooms.length));
        const f = clamp(t.progress / 100 * t.rooms.length - k, 0, 0.999);
        const [x0, y0, x1, y1] = demoBox(t.rooms[k] - 1), m = 350, lanes = 4;
        const lane = Math.floor(f * lanes), along = f * lanes - lane, fwd = lane % 2 === 0;
        pos = { x: Math.round(x0 + m + (fwd ? along : 1 - along) * (x1 - x0 - 2 * m)),
          y: Math.round(y0 + m + lane / (lanes - 1) * (y1 - y0 - 2 * m)), a: fwd ? 0 : 180 };
      } else if (this.phase === "returning") {
        const from = this.pose || DEMO_DOCK, k = 1 / Math.max(1, this.returnN);
        const x = Math.round(from.x + (DEMO_DOCK.x - from.x) * k), y = Math.round(from.y + (DEMO_DOCK.y - from.y) * k);
        pos = { x, y, a: Math.round(Math.atan2(DEMO_DOCK.y - from.y, DEMO_DOCK.x - from.x) * 180 / Math.PI) };
      }
      if (pos) { this.pose = pos; this.put(this.E.map, "idle", { vacuum_position: pos }); }
    }
    setPlan(mode) {
      this.put(this.E.map, "idle", demoMapAttrs(mode));
      this.flush();
    }

    finish() {
      const E = this.E, t = this.task;
      t.progress = 100;
      const hist = { ...this.s[E.history].attributes };
      const d = new Date();
      const key = `${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
      hist[key] = { timestamp: Math.floor(t.started / 1000), cleaning_time: `${Math.round(t.time)} min`,
        cleaned_area: `${Math.round(t.area)} m\u00b2`, completed: true,
        status: t.shortcut ? "Shortcut" : t.partial ? "Room cleaning" : "Cleaning",
        cleanup_method: this.val(E.genius) !== "off" ? "Cleangenius" : "Default mode",
        blocked_rooms: {}, multiple_cleaning_time: 1, pet: false };
      this.put(E.history, d.toISOString(), hist);
      this.put(E.count, Number(this.val(E.count)) + 1);
      this.put(E.totalArea, Number(this.val(E.totalArea)) + Math.round(t.area));
      this.put(E.totalTime, Number(this.val(E.totalTime)) + Math.round(t.time));
      for (const k of Object.keys(DEMO_PARTS)) {
        const id = `sensor.${this.p}_${PARTS.find((x) => x.key === k).left}`;
        this.put(id, Math.max(0, Number(this.val(id)) - 1));
      }
      this.setShortcutRunning(null);
      this.washAfter = this.sel.mode !== "sweeping";
      this.phase = "returning"; this.returnN = 3; this.paused = false;
    }

    startClean(rooms, shortcut) {
      if (this.error !== "no_error") return Promise.reject(new Error("Clear the error first (demo controls)"));
      if (this.phase && this.paused) { this.paused = false; this.flush(); return Promise.resolve(); }
      const all = DEMO_ROOMS.map((_, i) => i + 1);
      this.task = { rooms: rooms && rooms.length ? [...rooms].sort((a, b) => a - b) : all, progress: 0, area: 0, time: 0,
        started: Date.now(), shortcut: shortcut || null, partial: !shortcut && !!(rooms && rooms.length) };
      this.phase = "cleaning"; this.paused = false; this.docked = false; this.base = null;
      this.setShortcutRunning(shortcut || null);
      this.move();
      this.flush();
      return Promise.resolve();
    }

    setShortcutRunning(id) {
      const E = this.E;
      const list = this.s[E.shortcuts].attributes.shortcuts.map((i) => ({ ...i, running: i.id === id }));
      this.put(E.shortcuts, list.length, { shortcuts: list });
    }

    service(domain, service, data) {
      const E = this.E;
      const id = data.entity_id;
      switch (`${domain}.${service}`) {
        case "vacuum.start": return this.startClean(null);
        case "vacuum.pause":
          if (this.phase) this.paused = true;
          break;
        case "vacuum.stop":
          this.phase = null; this.paused = false; this.task = null; this.setShortcutRunning(null);
          break;
        case "vacuum.return_to_base":
          if (this.error !== "no_error") return Promise.reject(new Error("Clear the error first (demo controls)"));
          if (!this.docked) { this.phase = "returning"; this.returnN = 3; this.paused = false; this.task = null; }
          break;
        case "vacuum.locate":
          return Promise.resolve();
        case "vacuum.send_command": {
          const params = data.params || {};
          if (data.command === "clean_segment") return this.startClean(params.segments);
          if (data.command === "start_shortcut") {
            const rooms = { 32: [2, 3, 1], 33: [2], 34: [4] }[params.id];
            return this.startClean(rooms, params.id);
          }
          return Promise.reject(new Error(`Demo: ${data.command} is not simulated`));
        }
        case "select.select_option": return this.select(id, data.option);
        case "button.press": this.press(id); break;
        default:
          return Promise.reject(new Error(`Demo: ${domain}.${service} is not simulated`));
      }
      this.flush();
      return Promise.resolve();
    }

    select(id, option) {
      const E = this.E;
      if (this.val(id) === "unavailable") return Promise.reject(new Error("Not available right now"));
      const pairs = { [E.mode]: ["mode", "cleaning_mode", MODES], [E.suction]: ["suction", "suction_level", SUCTION],
        [E.humidity]: ["humidity", "mop_pad_humidity", HUMIDITY] }[id];
      if (pairs) {
        const [k, attrName, list] = pairs;
        this.sel[k] = option;
        this.put(id, option);
        if (list.some(([k]) => k === option)) this.put(E.vac, this.val(E.vac), { [attrName]: pretty(option) });
      } else if (id === E.genius) {
        this.put(id, option);
        this.put(E.vac, this.val(E.vac), { cleangenius: pretty(option) });
        const lock = option !== "off";
        this.put(E.mode, lock ? "unavailable" : this.sel.mode);
        this.put(E.suction, lock ? "unavailable" : this.sel.suction);
        this.put(E.humidity, lock ? "unavailable" : this.sel.humidity);
      } else this.put(id, option);
      this.flush();
      return Promise.resolve();
    }

    press(id) {
      const E = this.E, p = this.p;
      if (this.s[id]) this.put(id, new Date().toISOString()); // a button's state is the time of its last press
      if (id === E.btnWash) {
        if (this.base && this.base.kind === "washing") this.base = { ...this.base, paused: !this.base.paused };
        else if (this.docked) this.base = { kind: "washing", n: 4 };
      } else if (id === E.btnDry) {
        this.base = this.base && this.base.kind === "drying" ? null : this.docked ? { kind: "drying", progress: 0 } : this.base;
      } else if (id === E.btnEmpty) {
        this.put(E.autoEmpty, "active"); this.emptyN = 3;
      } else if (id === E.btnBagDry) {
        const on = this.val(E.bagDrying) === "drying";
        this.put(E.bagDrying, on ? "idle" : "drying"); this.bagN = on ? 0 : 6;
        this.put(E.bagDryLeft, on ? "unavailable" : 60);
      } else if (id === E.btnClear) {
        this.put(E.lowWater, "no_warning");
      } else if (id === `button.${p}_reset_antiscalant`) {
        this.put(E.antiscalant, 100);
      } else {
        const pt = PARTS.find((x) => id === `button.${p}_${x.reset}`);
        if (pt) {
          this.put(`sensor.${p}_${pt.left}`, 100);
          if (pt.hours) this.put(`sensor.${p}_${pt.hours}`, PART_HOURS[pt.key] || 100);
        }
      }
    }

    // ---- demo panel hooks ----
    scenario(v) {
      this.error = "no_error"; this.paused = false; this.base = null;
      if (v === "docked") { this.phase = null; this.task = null; this.docked = true; }
      else if (v === "cleaning" || v === "paused") {
        this.startClean(null); this.task.progress = 35; this.task.area = 18; this.task.time = 21;
        this.paused = v === "paused";
      } else if (v === "returning") { this.docked = false; this.task = null; this.phase = "returning"; this.returnN = 5; }
      else if (v === "idle") { this.phase = null; this.task = null; this.docked = false; }
      else if (v === "washing") { this.phase = null; this.task = null; this.docked = true; this.base = { kind: "washing", n: 6 }; }
      else if (v === "drying") { this.phase = null; this.task = null; this.docked = true; this.base = { kind: "drying", progress: 30 }; }
      this.setShortcutRunning(null);
      this.move();
      this.flush();
    }
    setError(code) {
      this.error = code;
      if (this.phase === "cleaning") this.paused = true; // an error stops the run; clearing it leaves it paused
      this.flush();
    }
    setPart(pt, pct) {
      this.put(`sensor.${this.p}_${pt.left}`, pct);
      if (pt.hours) this.put(`sensor.${this.p}_${pt.hours}`, Math.round((PART_HOURS[pt.key] || 100) * pct / 100));
      this.flush();
    }
    setChurn(on, ms) {
      clearInterval(this.churnTimer); this.churnTimer = null;
      if (!on) return;
      const E = this.E, p = this.p;
      const partIds = Object.keys(DEMO_PARTS).map((k) => `sensor.${p}_${PARTS.find((x) => x.key === k).left}`);
      let n = 0;
      this.churnTimer = setInterval(() => {
        n++;
        switch (n % 4) {
          case 0: this.put(E.map, "idle", { vacuum_position: { x: Math.round(Math.random() * 5000), y: Math.round(Math.random() * 5000), a: n % 360 } }); break;
          case 1: { const id = partIds[n % partIds.length]; const v = Number(this.val(id)); this.put(id, v >= 99 ? v - 1 : v <= 6 ? v + 1 : v + (Math.random() < 0.5 ? -1 : 1)); break; }
          case 2: this.put(E.totalTime, Number(this.val(E.totalTime)) + 1); break;
          default: { const b = Number(this.val(E.battery)); this.put(E.battery, b >= 100 ? 99 : b <= 30 ? 31 : b + (Math.random() < 0.5 ? -1 : 1)); }
        }
        this.flush();
      }, ms || 100);
    }
  }

  function DemoPanel(ctx, demo) {
    const { E, p } = ctx;
    const field = (label, control) => el("label", { class: "df" }, el("span", { text: label }), control);
    const selectFor = (options, current, onchange) => {
      const s = el("select", {}, options.map((o) => {
        const [v, l] = Array.isArray(o) ? o : [o, pretty(o)];
        return el("option", { value: v, text: l });
      }));
      if (current != null) s.value = current;
      s.addEventListener("change", () => onchange(s.value, s));
      return s;
    };
    const entitySelect = (label, id, options) => {
      const s = selectFor(options, demo.val(id), (v) => demo.set(id, v));
      ctx.bind([id], (h) => { const v = sv(h, id); if (v && options.includes(v) && s.value !== v) s.value = v; });
      return field(label, s);
    };
    const range = (label, id, oninput) => {
      const r = el("input", { type: "range", min: 0, max: 100, step: 1 });
      const out = el("output");
      const sync = (v) => { r.value = String(v); out.textContent = `${v} %`; };
      sync(Number(demo.val(id)) || 0);
      r.addEventListener("input", () => { out.textContent = `${r.value} %`; oninput(Number(r.value)); });
      ctx.bind([id], (h) => { const v = num(h, id); if (v != null && document.activeElement !== r && r.value !== String(v)) sync(v); });
      return el("label", { class: "df" }, el("span", {}, `${label} \u00b7 `, out), r);
    };

    const scenario = selectFor([["", "Choose\u2026"], "docked", "cleaning", "paused", "returning", "idle", "washing", "drying"], "",
      (v, s) => { if (v) demo.scenario(v); s.value = ""; });
    const robot = el("fieldset", {}, el("legend", { text: "Robot" }),
      field("Scenario", scenario),
      field("Error", selectFor(["no_error", "main_brush", "side_brush", "wheel", "bumper", "cliff", "lidar"], "no_error", (v) => demo.setError(v))),
      range("Battery", E.battery, (v) => demo.set(E.battery, v)),
      entitySelect("Mop pads", E.mopPad, ["installed", "in_station", "not_installed"]),
      field("Floor plan", selectFor([["outline", "Outlines and doors"], ["boxes", "Room boxes only (older add-on)"],
        ["none", "No geometry (room buttons)"]], "outline", (v) => demo.setPlan(v))));
    const station = el("fieldset", {}, el("legend", { text: "Station" }),
      entitySelect("Clean water", E.clean, ["installed", "low_water", "not_installed"]),
      entitySelect("Dirty water", E.dirty, ["installed", "not_installed_or_full"]),
      entitySelect("Dust bag", E.dustBag, ["installed", "check", "not_installed"]),
      entitySelect("Detergent", E.detergent, ["installed", "low_detergent", "disabled"]),
      entitySelect("Tank B", E.detB, ["off", "standard", "high"]),
      entitySelect("Fluid C", E.detC, ["off", "standard", "high"]),
      entitySelect("Low water warning", E.lowWater, ["no_warning", "low_water", "no_water_left", "tank_not_installed"]),
      entitySelect("Drainage", E.drainage, ["idle", "draining"]),
      range("Antiscalant", E.antiscalant, (v) => demo.set(E.antiscalant, v)));
    const parts = el("fieldset", {}, el("legend", { text: "Consumables" }),
      PARTS.filter((pt) => demo.s[`sensor.${p}_${pt.left}`] && pt.key !== "scale_inhibitor")
        .map((pt) => range(pt.name, `sensor.${p}_${pt.left}`, (v) => demo.setPart(pt, v))));
    const stats = el("div", { class: "stats" });
    const churn = el("input", { type: "checkbox" });
    churn.addEventListener("change", () => demo.setChurn(churn.checked, 100));
    const stress = el("fieldset", {}, el("legend", { text: "Update load" }),
      el("label", { class: "df row" }, churn, el("span", { text: "Change a sensor 10 times a second" })),
      el("p", { class: "hint", text: "Values change in place; the list rebuild counter should not move." }),
      stats);
    const details = el("details", { class: "demo" },
      el("summary", { text: "Demo controls" }),
      el("div", { class: "demo-grid" }, robot, station, parts, stress));
    ctx.every(500, () => {
      if (!details.open) return;
      stats.textContent = `Updates received ${W.updates} \u00b7 DOM writes ${W.writes} \u00b7 list rebuilds ${W.rebuilds}`;
    });
    return details;
  }

  // ---------------------------------------------------------------------------------------------------------------
  // The card

  class MovaCard extends HTMLElement {
    static get stats() { return W; }

    static getConfigForm() {
      return {
        schema: [
          { name: "entity_prefix", selector: { text: {} } },
          { name: "default_tab", selector: { select: { mode: "dropdown", options: [
            { value: "care", label: "Care" }, { value: "rooms", label: "Rooms" },
            { value: "shortcuts", label: "Shortcuts" }, { value: "history", label: "History" }] } } },
          { name: "history_days", selector: { number: { min: 1, max: 30, mode: "box" } } },
          { name: "show_cleangenius", selector: { boolean: {} } },
          { name: "map_rotation", selector: { select: { mode: "dropdown", options: [
            { value: "0", label: "0\u00b0" }, { value: "90", label: "90\u00b0" },
            { value: "180", label: "180\u00b0" }, { value: "270", label: "270\u00b0" }] } } },
          { name: "hide_rooms", selector: { text: {} } },
          { name: "demo", selector: { boolean: {} } },
        ],
        computeLabel: (s) => ({ entity_prefix: "Entity prefix", default_tab: "Tab shown first",
          history_days: "History: days to show (default 7)", show_cleangenius: "Show the CleanGenius control",
          map_rotation: "Rooms tab: turn the floor plan clockwise", hide_rooms: "Rooms tab: room ids to leave out",
          demo: "Demo mode (simulated robot, no commands reach the real one)" })[s.name],
        computeHelper: (s) => ({
          entity_prefix: "The part after 'vacuum.', for example mova_v50_ultra. Leave empty to detect it.",
          hide_rooms: "For example 6, 7. The ids are in the map editor and in the map camera's rooms attribute.",
        })[s.name],
      };
    }

    static getStubConfig(hass) {
      const p = hass ? detectPrefix(hass) : null;
      return p ? { entity_prefix: p } : { demo: true };
    }

    setConfig(config) {
      if (!config || typeof config !== "object") throw new Error("Invalid configuration");
      const c = { ...config };
      if (c.entity_prefix != null && c.entity_prefix !== "" && !/^[a-z0-9_]+$/.test(c.entity_prefix)) {
        throw new Error("entity_prefix: lower-case letters, digits and _ only, for example mova_v50_ultra");
      }
      const key = JSON.stringify([c.entity_prefix || "", !!c.demo, c.default_tab || "", c.history_days || 0,
        c.show_cleangenius !== false, String(c.map_rotation || 0), String(c.hide_rooms || "")]);
      this._config = c;
      if (key === this._key) return;
      this._key = key;
      this._teardown();
      if (c.demo || this._realHass) this._build();
    }

    set hass(h) {
      this._realHass = h;
      if (!this._config || this._config.demo) return;
      if (!this._built) this._build();
      else this._apply(h, false);
    }

    connectedCallback() { if (this._demo) this._demo.start(); this._startTimers(); }
    disconnectedCallback() { if (this._demo) this._demo.stop(); this._stopTimers(); }

    getCardSize() { return 12; }
    getGridOptions() { return { columns: "full", min_columns: 12 }; }

    _teardown() {
      if (this._demo) this._demo.stop();
      this._stopTimers();
      this._demo = null; this._built = false; this._binder = null; this._timers = [];
      if (this.shadowRoot) this.shadowRoot.replaceChildren();
    }

    _startTimers() {
      this._stopTimers();
      this._intervals = (this._timers || []).map(([ms, fn]) => setInterval(fn, ms));
    }
    _stopTimers() { for (const t of this._intervals || []) clearInterval(t); this._intervals = []; }

    _apply(h, force) {
      this._hass = h;
      W.updates++;
      this._binder.update(h, force);
    }

    _call(domain, service, data) {
      const h = this._config.demo ? this._demo && this._demo.hass : this._hass;
      if (!h) return Promise.resolve();
      let r;
      try { r = h.callService(domain, service, data); } catch (e) { r = Promise.reject(e); }
      return Promise.resolve(r).catch((e) => {
        this._toast((e && e.message) || `${domain}.${service} failed`);
      });
    }

    _toast(msg) {
      if (!this._toastEl) return;
      text(this._toastEl, msg);
      cls(this._toastEl, "show", true);
      clearTimeout(this._toastTimer);
      this._toastTimer = setTimeout(() => cls(this._toastEl, "show", false), 3500);
    }

    _build() {
      const c = this._config;
      const prefix = c.entity_prefix || (!c.demo && this._realHass && detectPrefix(this._realHass)) || DEFAULT_PREFIX;
      const root = this.shadowRoot || this.attachShadow({ mode: "open" });
      this._binder = new Binder();
      this._timers = [];
      this._built = true;
      W.rebuilds++;
      const listeners = [], tabListeners = [];
      const ctx = {
        p: prefix, E: ids(prefix), config: c, demo: !!c.demo,
        bind: (list, fn) => this._binder.on(list, fn),
        call: (d, s, data) => this._call(d, s, data),
        press: (id) => this._call("button", "press", { entity_id: id }),
        hass: () => this._hass,
        // an optimistic control shows the user's choice at once; this puts HA's state back if the robot refused it
        recheck: (id) => setTimeout(() => {
          if (!this._binder || !this._hass) return;
          this._binder.last.delete(id);
          this._binder.update(this._hass, false);
        }, 4000),
        locale: () => (this._hass && this._hass.locale && this._hass.locale.language) || undefined,
        every: (ms, fn) => this._timers.push([ms, fn]),
        selection: new Set(),
        roomCount: 0,
        onSelection: (fn) => listeners.push(fn),
        selChanged: () => { for (const fn of listeners) fn(); },
        confirm: (opts) => this._dialog.ask(opts),
        toast: (msg) => this._toast(msg),
        onTab: (fn) => tabListeners.push(fn),
        tabChanged: (k) => { for (const fn of tabListeners) fn(k); },
      };
      this._dialog = ConfirmDialog();
      this._toastEl = el("div", { class: "toast", role: "status" });
      if (c.demo) this._demo = new Demo(prefix, (h) => this._apply(h, false));
      const card = el("div", { class: "card" },
        Header(ctx), Station(ctx), Side(ctx), Controls(ctx),
        c.demo ? DemoPanel(ctx, this._demo) : null,
        this._toastEl, this._dialog.el);
      root.replaceChildren(el("style", { text: STYLE }), card);
      const h = c.demo ? this._demo.hass : this._realHass;
      this._apply(h, true);
      if (this.isConnected) { if (this._demo) this._demo.start(); this._startTimers(); }
    }
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Style: flat surfaces, Home Assistant theme colours with fallbacks.

  // Touch sizes: buttons at least 36px tall, sliders grabbed anywhere on a 32px strip. Used for narrow cards
  // (phones) and for any coarse pointer (tablets).
  const TOUCH = `
  .btn.small { min-height: 36px; padding: 6px 14px; }
  .ilink { width: 40px; height: 40px; }
  .seg-b, .tab { min-height: 36px; }
  input[type="range"] { height: 32px; margin: 0; background: transparent; }
  input[type="range"]::-webkit-slider-runnable-track { height: 6px; border-radius: 3px; background: var(--mc-surface2); }
  input[type="range"]::-webkit-slider-thumb { margin-top: -8px; width: 22px; height: 22px; }
  input[type="range"]::-moz-range-track { height: 6px; border-radius: 3px; background: var(--mc-surface2); }`;

  const STYLE = `
:host {
  display: block;
  container-type: inline-size;
  --mc-bg: var(--ha-card-background, var(--card-background-color, #fff));
  --mc-fg: var(--primary-text-color, #1d1d1f);
  --mc-fg2: var(--secondary-text-color, #6e6e73);
  --mc-line: var(--divider-color, rgba(0, 0, 0, .12));
  --mc-accent: var(--primary-color, #2f6fde);
  --mc-on-accent: var(--text-primary-color, #fff);
  --mc-ok: var(--success-color, #2e9d5b);
  --mc-warn: var(--warning-color, #e08a00);
  --mc-bad: var(--error-color, #d64541);
  --mc-surface: color-mix(in srgb, var(--mc-fg) 3.5%, var(--mc-bg));
  --mc-surface2: color-mix(in srgb, var(--mc-fg) 8%, var(--mc-bg));
}
* { box-sizing: border-box; }
[hidden] { display: none !important; }
button, input, select { font: inherit; color: inherit; }
button { -webkit-tap-highlight-color: transparent; }
:focus-visible { outline: 2px solid var(--mc-accent); outline-offset: 2px; }

.card {
  position: relative;
  display: grid;
  gap: 16px 20px;
  grid-template-columns: minmax(300px, 5fr) minmax(360px, 7fr);
  grid-template-areas: "head side" "station side" "controls controls" "demo demo";
  grid-template-rows: auto 1fr auto auto;
  align-items: start;
  padding: 20px;
  background: var(--mc-bg);
  color: var(--mc-fg);
  border: var(--ha-card-border-width, 1px) solid var(--ha-card-border-color, var(--mc-line));
  border-radius: var(--ha-card-border-radius, 16px);
}
.head { grid-area: head; }
.station { grid-area: station; }
.side { grid-area: side; align-self: stretch; }
.controls { grid-area: controls; }
.demo { grid-area: demo; }
@container (max-width: 820px) {
  .card { grid-template-columns: minmax(0, 1fr); grid-template-rows: none; grid-template-areas: "head" "station" "controls" "side" "demo"; }
}

/* header */
.model { display: flex; align-items: center; gap: 8px; font-size: 12px; font-weight: 600; letter-spacing: .08em;
  text-transform: uppercase; color: var(--mc-fg2); }
.badge { padding: 2px 8px; border-radius: 999px; background: var(--mc-accent); color: var(--mc-on-accent);
  letter-spacing: .04em; font-size: 11px; }
.links { margin-left: auto; display: flex; gap: 4px; }
.ilink { display: inline-flex; align-items: center; justify-content: center; width: 32px; height: 32px;
  border-radius: 8px; color: var(--mc-fg2); cursor: pointer; }
.ilink:hover { background: var(--mc-surface2); color: var(--mc-fg); }
.ilink:focus-visible { outline: 2px solid var(--mc-accent); outline-offset: 1px; }
.ilink svg { width: 20px; height: 20px; }
.title { display: flex; align-items: baseline; gap: 14px; flex-wrap: wrap; margin-top: 4px; }
.word { font-size: 40px; font-weight: 700; letter-spacing: -.02em; line-height: 1.1; }
.word.err { color: var(--mc-bad); }
.pct-wrap { font-size: 32px; font-weight: 300; font-variant-numeric: tabular-nums; }
.pct-wrap small { font-size: 18px; margin-left: 2px; color: var(--mc-fg2); }
.bat { position: relative; align-self: center; width: 34px; height: 17px; border: 2px solid var(--mc-fg2);
  border-radius: 5px; }
.bat::after { content: ""; position: absolute; right: -5px; top: 4px; width: 3px; height: 5px;
  background: var(--mc-fg2); border-radius: 0 2px 2px 0; }
.bat-fill { position: absolute; left: 1.5px; top: 1.5px; bottom: 1.5px; max-width: calc(100% - 3px);
  background: var(--mc-ok); border-radius: 2px; }
.bat.low .bat-fill { background: var(--mc-bad); }
.bolt { position: absolute; inset: 0; margin: auto; width: 13px; height: 13px; color: var(--mc-fg); }
.sub { margin-top: 6px; color: var(--mc-fg2); font-size: 14px; min-height: 1.4em; }
.alert { display: flex; align-items: center; gap: 10px; margin-top: 12px; padding: 10px 12px; border-radius: 12px;
  font-size: 14px; background: color-mix(in srgb, var(--mc-warn) 14%, var(--mc-bg)); }
.alert[data-tone="bad"] { background: color-mix(in srgb, var(--mc-bad) 14%, var(--mc-bg)); }
.alert > svg { width: 20px; height: 20px; flex: none; color: var(--mc-warn); }
.alert[data-tone="bad"] > svg { color: var(--mc-bad); }
.al-text { flex: 1; }

/* buttons */
.btn { display: inline-flex; align-items: center; gap: 7px; padding: 8px 14px; border-radius: 999px;
  border: 1px solid var(--mc-line); background: var(--mc-bg); cursor: pointer; font-size: 14px; white-space: nowrap; }
.btn:hover:not(:disabled) { background: var(--mc-surface2); }
.btn:disabled, .ibtn:disabled, .start:disabled { opacity: .45; cursor: default; }
.btn svg { width: 17px; height: 17px; }
.btn.small { padding: 4px 11px; font-size: 12px; }
.btn.danger { background: var(--mc-bad); border-color: transparent; color: #fff; }
.btn.danger:hover:not(:disabled) { background: color-mix(in srgb, var(--mc-bad) 85%, #000); }
.ibtn { display: grid; place-items: center; width: 48px; height: 48px; border-radius: 50%; cursor: pointer;
  border: 1px solid var(--mc-line); background: var(--mc-bg); }
.ibtn:hover:not(:disabled) { background: var(--mc-surface2); }
.ibtn svg { width: 20px; height: 20px; }
.row { display: inline-flex; gap: 6px; align-items: center; }

/* station */
.station { display: flex; flex-direction: column; gap: 12px; }
.st-body { display: flex; flex-direction: column; gap: 10px; padding: 14px; border-radius: 20px;
  background: var(--mc-surface); border: 1px solid var(--mc-line); }
.st-row { display: grid; grid-auto-flow: column; grid-auto-columns: 1fr; gap: 10px; }
.win { --tone: var(--mc-fg2); position: relative; display: flex; flex-direction: column; gap: 2px; min-height: 92px;
  padding: 10px 12px 10px 16px; border-radius: 12px; background: var(--mc-bg); border: 1px solid var(--mc-line);
  overflow: hidden; }
.win::before { content: ""; position: absolute; left: 0; top: 0; bottom: 0; width: 4px; background: var(--tone); }
.win[data-tone="ok"] { --tone: var(--mc-ok); }
.win[data-tone="warn"] { --tone: var(--mc-warn); }
.win[data-tone="bad"] { --tone: var(--mc-bad); }
.win[data-tone="off"] { --tone: var(--mc-line); }
.win.water { background: color-mix(in srgb, #3d8fd6 9%, var(--mc-bg)); }
.win.dirty { background: color-mix(in srgb, #8c7a5b 9%, var(--mc-bg)); }
.w-state { font-size: 20px; font-weight: 700; font-variant-numeric: tabular-nums; }
.win[data-tone="warn"] .w-state { color: var(--mc-warn); }
.win[data-tone="bad"] .w-state { color: var(--mc-bad); }
.w-label { font-size: 11px; font-weight: 600; letter-spacing: .08em; text-transform: uppercase; color: var(--mc-fg2); }
.w-extra { display: flex; flex-direction: column; gap: 6px; margin-top: auto; padding-top: 4px; font-size: 12px;
  color: var(--mc-fg2); }
.chips { display: flex; flex-wrap: wrap; gap: 4px; }
.chip { padding: 2px 8px; border-radius: 999px; background: var(--mc-surface2); font-size: 11px; }
.chip.on { background: color-mix(in srgb, var(--mc-accent) 16%, var(--mc-bg)); color: var(--mc-fg); }
.level { display: block; height: 5px; border-radius: 3px; background: var(--mc-surface2); overflow: hidden; }
.level > span { display: block; height: 100%; width: 0; background: var(--tone, var(--mc-accent)); border-radius: 3px; }
.dock { display: flex; align-items: center; gap: 12px; padding: 10px 12px; border-radius: 12px;
  background: var(--mc-bg); border: 1px solid var(--mc-line); }
.robot { flex: none; width: 40px; height: 40px; color: var(--mc-fg2); }
.robot[data-tone="ok"] { color: var(--mc-ok); }
.robot[data-tone="bad"] { color: var(--mc-bad); }
.robot[data-tone="away"] { color: var(--mc-accent); }
.robot svg { width: 100%; height: 100%; display: block; }
.dock-col { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.dock-col.right { margin-left: auto; text-align: right; align-items: flex-end; }
.dock-col.right .level { width: 120px; margin-top: 4px; --tone: var(--mc-accent); }
.dock-t { font-weight: 600; font-size: 14px; }
.dock-s { font-size: 12px; color: var(--mc-fg2); }
.st-actions { display: flex; flex-wrap: wrap; gap: 8px; }

/* side panel */
.side { display: flex; flex-direction: column; min-height: 440px; padding: 12px; border-radius: 20px;
  background: var(--mc-surface); border: 1px solid var(--mc-line); }
.tabs { display: inline-flex; align-self: flex-start; gap: 2px; padding: 4px; border-radius: 12px; background: var(--mc-surface2); }
.tab { position: relative; padding: 6px 14px; border: none; border-radius: 9px; background: none; cursor: pointer;
  font-size: 14px; color: var(--mc-fg2); }
.tab[aria-selected="true"] { background: var(--mc-bg); color: var(--mc-fg); font-weight: 600;
  box-shadow: 0 1px 2px rgba(0, 0, 0, .08); }
.dot { position: absolute; top: 5px; right: 5px; width: 7px; height: 7px; border-radius: 50%; background: var(--mc-warn); }
.tab-body { flex: 1; margin-top: 12px; max-height: 620px; overflow: auto; padding: 0 2px; }
.empty { padding: 28px 8px; text-align: center; color: var(--mc-fg2); font-size: 14px; }
.sec-t { margin: 16px 2px 8px; font-size: 11px; font-weight: 600; letter-spacing: .08em; text-transform: uppercase;
  color: var(--mc-fg2); }

/* care */
.care-sum { display: flex; align-items: center; gap: 12px; padding: 12px; border-radius: 12px;
  background: var(--mc-bg); border: 1px solid var(--mc-line); }
.cs-i { display: grid; place-items: center; width: 36px; height: 36px; border-radius: 50%; flex: none;
  background: color-mix(in srgb, var(--mc-ok) 15%, var(--mc-bg)); color: var(--mc-ok); }
.care-sum[data-tone="warn"] .cs-i { background: color-mix(in srgb, var(--mc-warn) 15%, var(--mc-bg)); color: var(--mc-warn); }
.cs-i svg { width: 20px; height: 20px; }
.cs-t { font-weight: 600; }
.cs-s { font-size: 13px; color: var(--mc-fg2); }
.kv { display: grid; grid-template-columns: repeat(auto-fill, minmax(140px, 1fr)); gap: 8px; }
.kv-i { padding: 8px 10px; border-radius: 10px; background: var(--mc-bg); border: 1px solid var(--mc-line); }
.kv-k { font-size: 11px; color: var(--mc-fg2); }
.kv-v { font-size: 14px; font-weight: 600; }
.kv-i[data-tone="warn"] .kv-v { color: var(--mc-warn); }
.parts { display: flex; flex-direction: column; }
.part { display: grid; grid-template-columns: minmax(100px, 1.3fr) minmax(80px, 2fr) 52px 74px 70px; gap: 10px;
  align-items: center; padding: 7px 4px; font-size: 14px; border-bottom: 1px solid var(--mc-line); }
.part:last-child { border-bottom: none; }
.bar { height: 6px; border-radius: 3px; background: var(--mc-surface2); overflow: hidden; }
.bar-fill { display: block; height: 100%; width: 0; border-radius: 3px; background: var(--mc-ok); }
.part[data-tone="warn"] .bar-fill { background: var(--mc-warn); }
.part[data-tone="bad"] .bar-fill { background: var(--mc-bad); }
.part[data-tone="bad"] .p-pct { color: var(--mc-bad); }
.p-pct { text-align: right; font-weight: 600; font-variant-numeric: tabular-nums; }
.p-hrs { text-align: right; font-size: 12px; color: var(--mc-fg2); font-variant-numeric: tabular-nums; }
.part .btn { justify-self: end; }
.totals { margin-top: 14px; font-size: 12px; color: var(--mc-fg2); }

/* rooms */
.rooms { display: grid; grid-template-columns: repeat(auto-fill, minmax(130px, 1fr)); gap: 8px; }
.room { display: flex; align-items: center; justify-content: space-between; gap: 6px; min-height: 52px;
  padding: 10px 12px; border-radius: 12px; border: 1px solid var(--mc-line); background: var(--mc-bg);
  cursor: pointer; text-align: left; font-size: 14px; }
.room:hover { background: var(--mc-surface2); }
.room[aria-pressed="true"] { border-color: var(--mc-accent);
  background: color-mix(in srgb, var(--mc-accent) 12%, var(--mc-bg)); font-weight: 600; }
.r-ic { display: inline-flex; align-items: center; gap: 6px; flex: none; }
.here { display: none; width: 9px; height: 9px; border-radius: 50%; background: var(--mc-ok);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--mc-ok) 25%, transparent); }
.room.current .here { display: inline-block; }
.room svg { width: 16px; height: 16px; color: var(--mc-ok); display: none; }
.room.done svg { display: block; }
.rooms-foot { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-top: 12px;
  font-size: 13px; color: var(--mc-fg2); }

/* floor plan */
.plan { display: block; width: 100%; height: auto; max-height: 380px; user-select: none; }
.plan .proom { cursor: pointer; outline: none; }
.plan .proom polygon { fill: var(--mc-surface2); stroke: var(--mc-fg2); stroke-width: 1.5px; stroke-linejoin: round;
  vector-effect: non-scaling-stroke; transition: fill .15s; }
.plan .proom:hover polygon { fill: color-mix(in srgb, var(--mc-accent) 10%, var(--mc-surface2)); }
.plan .proom.done polygon { fill: color-mix(in srgb, var(--mc-ok) 16%, var(--mc-bg)); }
.plan .proom.sel polygon { fill: color-mix(in srgb, var(--mc-accent) 28%, var(--mc-bg)); stroke: var(--mc-accent); stroke-width: 2.5px; }
.plan .proom.current polygon { stroke: var(--mc-ok); stroke-width: 3px; }
.plan .proom:focus-visible polygon { stroke: var(--mc-accent); stroke-width: 3.5px; stroke-dasharray: 6 3; }
.plan .labels text { fill: var(--mc-fg); font-weight: 600; text-anchor: middle; dominant-baseline: middle; pointer-events: none;
  paint-order: stroke; stroke: var(--mc-bg); stroke-width: 3px; stroke-linejoin: round; vector-effect: non-scaling-stroke; }
.plan .labels .mark { fill: var(--mc-ok); }
.plan .door { stroke: var(--mc-bg); stroke-width: 5px; stroke-linecap: butt; vector-effect: non-scaling-stroke; pointer-events: none; }
.plan .dock rect { fill: var(--mc-fg2); stroke: var(--mc-bg); stroke-width: 2px; vector-effect: non-scaling-stroke; }
.plan .bot { pointer-events: none; }
.plan .bot circle { fill: var(--mc-ok); stroke: var(--mc-bg); stroke-width: 2.5px; vector-effect: non-scaling-stroke; }
.plan .bot line { stroke: var(--mc-bg); stroke-width: 3px; stroke-linecap: round; vector-effect: non-scaling-stroke; }
.plan .bot.anim { transition: transform .9s linear; }
.plan .off { display: none; }
@media (prefers-reduced-motion: reduce) { .plan .bot.anim { transition: none; } }

/* shortcuts */
.list { display: flex; flex-direction: column; gap: 8px; }
.li { display: flex; align-items: center; gap: 12px; padding: 10px 12px; border-radius: 12px; cursor: pointer;
  border: 1px solid var(--mc-line); background: var(--mc-bg); text-align: left; font-size: 14px; }
.li:hover { background: var(--mc-surface2); }
.li-ic { display: grid; place-items: center; width: 32px; height: 32px; border-radius: 50%; flex: none;
  background: color-mix(in srgb, var(--mc-accent) 14%, var(--mc-bg)); color: var(--mc-accent); }
.li-ic svg { width: 16px; height: 16px; }
.li-t { flex: 1; font-weight: 600; }
.pill { padding: 2px 8px; border-radius: 999px; font-size: 11px; background: var(--mc-accent); color: var(--mc-on-accent); }

/* history */
.hist { display: flex; flex-direction: column; }
.h-row { display: grid; grid-template-columns: 22px minmax(120px, 1.2fr) 2fr 60px 104px; gap: 10px; align-items: center;
  padding: 8px 4px; font-size: 13px; border-bottom: 1px solid var(--mc-line); }
.h-row:last-child { border-bottom: none; }
.h-top { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; margin-bottom: 6px; }
.h-ic svg { width: 16px; height: 16px; display: block; color: var(--mc-ok); }
.h-row[data-tone="info"] .h-ic svg { color: var(--mc-fg2); }
.h-row[data-tone="warn"] .h-ic svg { color: var(--mc-warn); }
.h-row[data-tone="bad"] .h-ic svg { color: var(--mc-bad); }
.h-row[data-tone="bad"] .h-m { color: var(--mc-bad); }
.h-d { font-weight: 600; }
.h-m { color: var(--mc-fg); }
.h-n { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }

/* controls */
.controls { display: grid; grid-template-columns: auto minmax(0, 1fr) minmax(240px, 320px); gap: 16px 24px;
  align-items: center; padding: 14px 18px; border-radius: 20px; background: var(--mc-surface); border: 1px solid var(--mc-line); }
@container (max-width: 1180px) {
  .controls { grid-template-columns: auto minmax(0, 1fr); }
  .c-sliders { grid-column: 1 / -1; grid-template-columns: 1fr 1fr; }
}
@container (max-width: 820px) {  /* one column of sections: the modes get a row of their own */
  .controls { grid-template-columns: minmax(0, 1fr); }
}
.c-actions { display: flex; align-items: center; gap: 10px; }
.start { display: flex; align-items: center; gap: 12px; min-width: 230px; padding: 10px 22px 10px 12px; border: none;
  border-radius: 16px; background: var(--mc-accent); color: var(--mc-on-accent); cursor: pointer; text-align: left; }
.start.busy { background: color-mix(in srgb, var(--mc-accent) 78%, #000); }
.s-icon { display: grid; place-items: center; width: 38px; height: 38px; border-radius: 50%; flex: none;
  background: rgba(255, 255, 255, .2); }
.s-icon svg { width: 18px; height: 18px; }
.s-label { display: block; font-size: 17px; font-weight: 600; }
.s-sub { display: block; font-size: 12px; opacity: .85; }
.c-modes { display: flex; flex-direction: column; gap: 8px; min-width: 0; }
.seg-row { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.seg-l { min-width: 86px; font-size: 12px; color: var(--mc-fg2); }
.seg { display: inline-flex; flex-wrap: wrap; gap: 2px; padding: 4px; border-radius: 12px; background: var(--mc-surface2); }
.seg-b { padding: 6px 12px; border: none; border-radius: 9px; background: none; cursor: pointer; font-size: 14px;
  color: var(--mc-fg2); white-space: nowrap; }
.seg-b[aria-pressed="true"] { background: var(--mc-bg); color: var(--mc-fg); font-weight: 600;
  box-shadow: 0 1px 2px rgba(0, 0, 0, .08); }
.seg-b:disabled { cursor: default; }
.seg-b:disabled:not([aria-pressed="true"]) { opacity: .5; }
.note { font-size: 12px; color: var(--mc-fg2); }
.c-sliders { display: grid; gap: 10px 28px; }
.stepper { display: grid; gap: 2px; }
.sl-head { display: flex; justify-content: space-between; font-size: 13px; color: var(--mc-fg2); }
.sl-head b { color: var(--mc-fg); font-weight: 600; }
.ticks { display: flex; justify-content: space-between; font-size: 11px; color: var(--mc-fg2); }
input[type="range"] { -webkit-appearance: none; appearance: none; width: 100%; height: 6px; margin: 8px 0;
  border-radius: 3px; background: var(--mc-surface2); cursor: pointer; }
input[type="range"]::-webkit-slider-thumb { -webkit-appearance: none; width: 20px; height: 20px; border-radius: 50%;
  background: var(--mc-bg); border: 2px solid var(--mc-accent); }
input[type="range"]::-moz-range-thumb { width: 16px; height: 16px; border-radius: 50%; background: var(--mc-bg);
  border: 2px solid var(--mc-accent); }
input[type="range"]:disabled { opacity: .5; cursor: default; }

/* confirmation dialog */
.confirm { width: min(380px, calc(100vw - 32px)); padding: 0; border: 1px solid var(--mc-line); border-radius: 14px;
  background: var(--mc-bg); color: var(--mc-fg); box-shadow: 0 12px 32px rgba(0, 0, 0, .22); }
.confirm::backdrop { background: rgba(0, 0, 0, .4); }
.cf-in { padding: 20px; }
.cf-t { margin: 0 0 8px; font-size: 17px; font-weight: 600; }
.cf-b { margin: 0 0 18px; font-size: 14px; line-height: 1.45; color: var(--mc-fg2); }
.cf-a { display: flex; justify-content: flex-end; gap: 8px; }

/* toast */
.toast { position: absolute; left: 50%; bottom: 18px; transform: translateX(-50%); max-width: 80%; padding: 9px 16px;
  border-radius: 10px; background: var(--mc-fg); color: var(--mc-bg); font-size: 13px; opacity: 0;
  pointer-events: none; transition: opacity .2s; }
.toast.show { opacity: 1; }

/* demo controls */
.demo { border-top: 1px dashed var(--mc-line); padding-top: 12px; }
.demo summary { cursor: pointer; font-weight: 600; font-size: 14px; color: var(--mc-fg2); }
.demo-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(230px, 1fr)); gap: 12px; margin-top: 12px; }
.demo fieldset { margin: 0; padding: 10px 12px; border: 1px solid var(--mc-line); border-radius: 12px;
  display: flex; flex-direction: column; gap: 8px; }
.demo legend { padding: 0 4px; font-size: 12px; font-weight: 600; color: var(--mc-fg2); }
.df { display: flex; flex-direction: column; gap: 3px; font-size: 12px; color: var(--mc-fg2); }
.df.row { flex-direction: row; align-items: center; gap: 8px; }
.df select { padding: 5px 6px; border-radius: 8px; border: 1px solid var(--mc-line); background: var(--mc-bg); }
.df input[type="range"] { margin: 4px 0; }
.hint { margin: 0; font-size: 12px; color: var(--mc-fg2); }
.stats { font-size: 12px; font-variant-numeric: tabular-nums; }

/* phones in portrait (the card 600px wide or less): one column everywhere, rows that wrap instead of widening.
   Last in the sheet so it wins over the rules above. */
@container (max-width: 600px) {
  .card { padding: 14px; gap: 14px; }
  .word { font-size: 32px; }
  .pct-wrap { font-size: 26px; }
  .pct-wrap small { font-size: 15px; }
  .st-body { padding: 10px; border-radius: 16px; }
  .st-row { grid-auto-flow: row; grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .st-row > .win:last-child:nth-child(odd) { grid-column: 1 / -1; }
  .win { min-height: 0; }
  .dock { flex-wrap: wrap; row-gap: 6px; }
  .dock-col { flex: 1 1 0; }
  .dock-col.right { flex: 1 1 100%; margin-left: 52px; text-align: left; align-items: flex-start; }
  .st-actions { display: grid; grid-template-columns: repeat(auto-fit, minmax(132px, 1fr)); }
  .st-actions .btn { justify-content: center; }
  .side { min-height: 0; padding: 10px; }
  .tabs { display: flex; align-self: stretch; }
  .tab { flex: 1 1 0; min-width: 0; padding: 8px 4px; }
  .tab-body { max-height: none; overflow: visible; }
  .controls { grid-template-columns: minmax(0, 1fr); gap: 14px; padding: 12px; }
  .c-actions { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; }
  .start { grid-column: 1 / -1; min-width: 0; padding: 10px 14px 10px 10px; }
  .ibtn { width: auto; height: 44px; border-radius: 14px; }
  .c-sliders { grid-column: auto; grid-template-columns: minmax(0, 1fr); }
  .seg-row { flex-direction: column; align-items: stretch; gap: 4px; }
  .seg { display: flex; }
  .seg-b { flex: 1 1 auto; padding: 7px 8px; }
  .h-top .seg { flex: 1 1 auto; }
  .part { grid-template-columns: minmax(0, 1fr) auto auto; grid-template-areas: "name pct btn" "bar hrs btn"; gap: 4px 10px; }
  .p-name { grid-area: name; }
  .part .bar { grid-area: bar; }
  .p-pct { grid-area: pct; }
  .p-hrs { grid-area: hrs; }
  .part > :last-child { grid-area: btn; }
  .h-row { grid-template-columns: 22px minmax(0, 1fr) auto; grid-template-areas: "ic d n1" "ic m n2"; gap: 2px 10px; }
  .h-row > .h-ic { grid-area: ic; }
  .h-row > .h-d { grid-area: d; }
  .h-row > .h-m { grid-area: m; }
  .h-row > :nth-child(4) { grid-area: n1; }
  .h-row > :nth-child(5) { grid-area: n2; }
  .demo-grid { grid-template-columns: minmax(0, 1fr); }
${TOUCH}
}
/* tablets and other touch screens wider than a phone */
@media (pointer: coarse) {
${TOUCH}
}
@container (max-width: 340px) {
  .tabs { display: grid; grid-template-columns: 1fr 1fr; }
  .dock-col.right { margin-left: 0; }
  .seg-b { font-size: 13px; padding: 6px 6px; }
}
`;

  customElements.define(TAG, MovaCard);
  window.customCards = window.customCards || [];
  window.customCards.push({ type: TAG, name: "MOVA local", description: "Status, station, care and cleaning controls for the mova-local add-on.", preview: false });
  console.info(`%c${TAG} ${VERSION}`, "color:#2f6fde;font-weight:600");
})();
