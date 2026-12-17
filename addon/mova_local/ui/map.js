"use strict";
// mova-local map page (PHASE2 slice F8). Relative URLs only: ingress prefixes the path.
// Loading the page only reads. Every change is a button press. Destructive edits send the name the user typed.

// ---------------------------------------------------------------- pure functions (no DOM; run by the tests in node)

// Robot millimetres to image pixels. Image rows are flipped: robot y grows upwards, image y downwards.
function toPx(g, x, y) {
  return {x: (x - g.left) / g.grid * g.scale, y: (g.top + g.height * g.grid - y) / g.grid * g.scale};
}

// Image pixels to robot millimetres, whole numbers (the add-on accepts ints only).
function toMm(g, p) {
  return {x: Math.round(g.left + p.x / g.scale * g.grid),
          y: Math.round(g.top + g.height * g.grid - p.y / g.scale * g.grid)};
}

// Rectangle between two image points: [x0, y0, x1, y1] in millimetres, x0 <= x1 and y0 <= y1.
function boxMm(g, a, b) {
  const p = toMm(g, a), q = toMm(g, b);
  return [Math.min(p.x, q.x), Math.min(p.y, q.y), Math.max(p.x, q.x), Math.max(p.y, q.y)];
}

function lineMm(g, a, b) {
  const p = toMm(g, a), q = toMm(g, b);
  return [p.x, p.y, q.x, q.y];
}

// A low-lying area is an 8-value quad, corners in the app's order (map.md EditSneakAreaPage).
function quad(b) {
  return [b[0], b[1], b[2], b[1], b[2], b[3], b[0], b[3]];
}

// A carpet ellipse is cx, cy, rx, ry (radii at least 1 mm) from the box it is drawn in.
function ellipse(b) {
  return [Math.round((b[0] + b[2]) / 2), Math.round((b[1] + b[3]) / 2),
          Math.max(1, Math.round((b[2] - b[0]) / 2)), Math.max(1, Math.round((b[3] - b[1]) / 2))];
}

// kind: [label, short label, css class, geometry, group (one route), key of the list in that route's body]
const KINDS = {
  no_go: ["No-go", "NG", "no-go", "rect", "zones", "no_go"],
  no_mop: ["No-mop", "NM", "no-mop", "rect", "zones", "no_mop"],
  walls: ["Virtual wall", "W", "wall", "line", "zones", "walls"],
  passable: ["Threshold", "T", "sill", "line", "thresholds", "passable"],
  impassable: ["Impassable threshold", "IT", "sill-no", "line", "thresholds", "impassable"],
  ramps: ["Ramp", "R", "ramp", "rect", "thresholds", "ramps"],
  curtains: ["Curtain", "C", "curtain", "line", "curtains", "lines"],
  low_lying: ["Low-lying area", "L", "low", "rect", "low_lying", "areas"],
};
const GROUPS = {zones: "zone-list", thresholds: "threshold-list", curtains: "curtain-list", low_lying: "low-list"};

function kindsOf(group) { return Object.keys(KINDS).filter(k => KINDS[k][4] === group); }

// An item kept from the map goes back exactly as the robot holds it (raw); a new one is its box (a quad for an area).
function itemOut(kind, item) {
  if (item.raw !== null && item.raw !== undefined) return item.raw;
  return kind === "low_lying" ? quad(item.box) : item.box.slice();
}

// The body of one group's full-list route: only the lists changed here, or null when none is.
function listBody(group, mapId, lists, changed) {
  const body = {map_id: mapId};
  for (const kind of kindsOf(group)) {
    if (changed.has(kind) && lists[kind]) body[KINDS[kind][5]] = lists[kind].map(i => itemOut(kind, i));
  }
  return Object.keys(body).length > 1 ? body : null;
}

function carpetBody(mapId, add, remove) {
  const body = {map_id: mapId};
  if (add.length) body.add = add.map(c => ({shape: c.shape, coords: c.coords, type: c.type, tassels: c.tassels,
                                             tassel_length: c.tassel_length}));
  if (remove.length) body.remove = remove.slice();
  return body.add || body.remove ? body : null;
}

// Catalogue of the app (Common.FURNITURE_TYPE): [type, name, width mm, depth mm]. Sizes only draw a new item here;
// the add-on sends none for an added item, so the robot's defaults apply (the depth of type 25 is not known).
const FURNITURE = [
  [1, "Single bed", 1000, 2000], [2, "Double bed", 1500, 2000], [3, "Armchair", 800, 700],
  [4, "Two-seat sofa", 1400, 600], [5, "Three-seat sofa", 2300, 700], [6, "Dining table and chairs", 1200, 800],
  [7, "Nightstand", 500, 400], [8, "Coffee table (round)", 1000, 1000], [9, "Toilet", 400, 600],
  [10, "Open litter box", 300, 500], [11, "Pet bed", 500, 400], [12, "Food bowl", 400, 200],
  [13, "Pee pad", 400, 600], [14, "Refrigerator", 600, 600], [15, "Washing machine", 600, 600],
  [16, "Enclosed litter box", 300, 500], [17, "Air conditioner", 400, 400], [18, "TV cabinet", 1600, 300],
  [19, "Bookshelf", 800, 300], [20, "Shoe cabinet", 800, 400], [21, "Wardrobe", 2000, 600], [22, "Plants", 300, 300],
  [23, "Floor mirror", 800, 400], [24, "L-shaped sofa", 2800, 1700], [25, "Coffee table (square)", 800, 800],
];
const MAX_FURNITURE = 30;

// The model's items (slice F): rows already deleted (edit type 3) are left out; types the app does not show (no
// name) are drawn but cannot be edited.
function furnItems(model) {
  return model.filter(f => f.edit_type !== 3).map(f => ({
    id: f.id, type: f.type, name: f.name || "Furniture type " + f.type, fixed: !f.name, x: f.x, y: f.y, w: f.w,
    h: f.h, angle: f.angle || 0, box: [f.x0, f.y0, f.x1, f.y1], op: null}));
}

function furnBox(f) {
  if (Array.isArray(f.box) && f.box.length === 4) return f.box;
  return [f.x - f.w / 2, f.y - f.h / 2, f.x + f.w / 2, f.y + f.h / 2];
}

// Move by whole millimetres: the box moves with the centre.
function furnMove(f, dx, dy) {
  const b = furnBox(f);
  return {...f, x: f.x + dx, y: f.y + dy, box: [b[0] + dx, b[1] + dy, b[2] + dx, b[3] + dy],
          op: f.op || "move"};
}

// The app's rotate button: the angle steps by -90 and width and depth swap (furniture.md).
function furnRotate(f) {
  const w = f.h, h = f.w;
  return {...f, w, h, angle: (f.angle + 270) % 360, box: [f.x - w / 2, f.y - h / 2, f.x + w / 2, f.y + h / 2],
          op: f.op || "move"};
}

// read: the funiture_info rows the ids index (the model's raw rows when S.furn was built); the add-on refuses a move
// or remove when /9 changed since. A type the app does not show is only ever removed, and only when the page let it
// (op "remove" is set on such an item only with "Allow removing robot-detected items" ticked): allow_unknown then.
function furnitureBody(mapId, items, read) {
  const body = {map_id: mapId};
  const unknown = items.some(f => f.fixed && f.op === "remove" && f.id !== null);
  items = items.filter(f => !f.fixed || f.op === "remove");
  const add = items.filter(f => f.op === "add").map(f => ({type: f.type, x: f.x, y: f.y}));
  // no w, h: the add-on swaps them itself on a quarter turn (slice F), so sending them swapped would swap twice
  const move = items.filter(f => f.op === "move" && f.id !== null)
    .map(f => ({id: f.id, x: f.x, y: f.y, angle: f.angle}));
  const remove = items.filter(f => f.op === "remove" && f.id !== null).map(f => f.id);
  if (add.length) body.add = add;
  if (move.length) body.move = move;
  if (remove.length) body.remove = remove;
  if (move.length || remove.length) body.read = read;
  if (unknown) body.allow_unknown = true;
  return Object.keys(body).length > 1 ? body : null;
}

// Merge: the first room, then the ticked ones (each once). The add-on asks for the first room's name.
function mergeRooms(first, ticked) {
  return [first, ...ticked.filter(r => r !== first)].filter((r, i, a) => r !== null && a.indexOf(r) === i);
}

// Shortcut room item (tasks.md AddTaskNewPage): [room, suction, water 1..32, passes, cleaning type, route |
// mop water << 4 | mop effect << 8, mop temperature]. One step holding every ticked room.
const DEFAULT_PACKED = 33;  // [inferred] route 1, mop water 2: the value of slice B's live test example

function packed(set) {
  if (!set || set.route === null || set.route === undefined || set.mop_water === null || set.mop_water === undefined ||
      set.mop_effect === null || set.mop_effect === undefined) return DEFAULT_PACKED;
  return set.route | set.mop_water << 4 | set.mop_effect << 8;
}

function shortcutTasks(rows) {
  if (!rows.length) return null;
  return [rows.map(r => [r.room, r.suction, r.water, r.times, r.clean, r.packed, r.temp])];
}

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];  // 0 = Sunday, as the add-on counts them

function weekText(week) {
  if (typeof week !== "string" || week.length !== 7) return "?";
  const on = DAYS.filter((d, i) => week[i] === "1");
  return on.length ? on.join(" ") : "once";
}

// ---------------------------------------------------------------- talking to the add-on

async function request(method, path, body) {
  const init = {method, cache: "no-store", headers: {}};
  if (body !== undefined) {
    init.headers = {"Content-Type": "application/json"};
    init.body = JSON.stringify(body);
  }
  return fetch(path, init);
}

async function readJson(r) {
  try {
    return await r.json();
  } catch (e) {
    return null;  // a 500 or a proxy page is not JSON
  }
}

async function get(path) {
  try {
    const r = await request("GET", path);
    return {status: r.status, data: await readJson(r)};
  } catch (e) {
    return {status: 0, data: null};
  }
}

async function post(path, body) {
  S.lastPost = path;
  try {
    const r = await request("POST", path, body);
    return {status: r.status, data: await readJson(r)};
  } catch (e) {
    return {status: 0, data: null};
  }
}

// ---------------------------------------------------------------- state and small helpers

const SUCTION = ["Quiet", "Standard", "Turbo", "Max"];
const WETNESS = [[5, "Low"], [16, "Medium"], [27, "High"]];  // rooms.WATER: level to raw wetness
const MATERIAL = {0: "None", 1: "Wood", 2: "Tile"};
const MODES = [[0, "Vacuum"], [1, "Mop"], [2, "Vacuum and mop"]];
const CLEAN_TYPES = [[0, "Vacuum"], [1, "Mop"], [2, "Vacuum and mop"], [3, "Mop after vacuum"]];
const CARPET_TYPES = {5: "long pile", 6: "short pile", 7: "other"};
const CLEANSET_FROM = {0: "Detected carpet", 1: "Added carpet", 2: "Room carpet"};
const CLEANSET_TYPES = [[1, "Avoid"], [2, "Lift the mop"], [3, "Remove the mop"], [6, "Ignore"], [7, "Cross"]];
const CLEANSET_BITS = [[1, "First"], [2, "Boost"], [4, "Fine"], [8, "Side brush"], [16, "Raise"]];  // [unpinned] names
const TEMP_NAME = "temporary map", NEW_MAP = "new map";
const X_OFF = "Off: needs the map_destructive option (add-on Configuration).";  // mapedit.TEMP_NAME, mapedit.NEW_MAP
const CUSTOM_CLEAN = 25;  // the app's own shortcut: never renamed, edited or deleted
const S = {map: null, edits: null, editsWhy: "", vault: null, vaultWhy: "", rooms: null, roomsWhy: "",
           lists: null, changed: new Set(), carpetAdd: [], carpetRemove: new Set(), furn: null, furnRead: null, cruisePoints: [],
           shortcuts: null, shortcutsWhy: "", scTasks: {}, cruise: null, cruiseWhy: "", dnd: null, dndWhy: "",
           mf: null, drag: null, splitLine: null, busy: false,
           outcome: null, actBtn: null, actSec: null, lastPost: null, verBefore: null, waitN: 0, pick: null,
           allowUnknown: false, roomEdits: {}};
const BUSY_AFTER = 150;  // ms before a running action shows its spinner (local-only actions never flicker)
const FLASH_MS = 2500;  // how long a pressed button shows the result
const WAIT_STEP = 3000;  // polling for the robot's new map after an edit
const EDIT_WAIT = {ms: 90000, waiting: "Waiting for the robot to send the changed map (usually under a minute)...",
                   late: "The robot has not sent the changed map yet. Press Reload in a minute."};
// a fast mapping run took 11 minutes in the tests (docs/TESTED.md); mapping while cleaning takes a whole clean
const MAPPING_WAIT = {ms: 30 * 60000, waiting: "The robot is mapping. Fast mapping takes about 10 to 15 minutes; " +
                        "the new map shows here when the robot is done and sends it...",
                      late: "No new map yet. If the robot is still mapping, press Reload when it is back on the dock."};

function $(id) { return document.getElementById(id); }

// The top line, the status line of the section whose button started the running action, and the line next to
// that button (a long section's own line can be out of view).
function say(text) {
  $("status").textContent = text || "";
  if (S.actSec) secStatus(S.actSec).textContent = text || "";
  if (S.actBtn && S.actBtn.id) btnStatus(S.actBtn).textContent = text || "";
}

// An action that cannot start yet: say why, and the button shows a cross.
function refuse(text) {
  say(text);
  S.outcome = false;
}

// The small text right after a page button (created on demand; the section's status line is the one announced).
function btnStatus(btn) {
  let n = btn.nextElementSibling;
  if (!n || !n.classList.contains("btn-status")) {
    n = el("span", "btn-status");
    btn.after(n);
  }
  return n;
}

function secStatus(sec) {
  let p = sec.querySelector(":scope > .sec-status");
  if (!p) {
    p = el("p", "sec-status");
    p.setAttribute("role", "status");
    const h = sec.querySelector(":scope > h2");
    if (h) h.after(p);
    else sec.prepend(p);
  }
  return p;
}

function why(res) {
  if (res.data && typeof res.data.error === "string") return res.data.error;  // the server's text, as it is
  return res.status ? "HTTP " + res.status : "no answer from the add-on";
}

function ok(res) { return res.status === 200 && !(res.data && res.data.ok === false); }

// tasks: the action was on shortcuts, cruise or do-not-disturb, so those lists are read again (not the map)
async function after(res, done, tasks) {
  S.outcome = ok(res);
  if (ok(res)) say(done);
  else say("Not done (" + (res.status || "no answer") + "): " + why(res));
  if (tasks) {
    await loadTasks();
    renderTasks();
  } else {
    await refresh(false);
    if (!S.outcome || typeof S.lastPost !== "string" || S.lastPost.split("/")[1] !== "mapedit") return;
    if (S.lastPost.split("/").pop() === "mapping") watchMap(MAPPING_WAIT);
    else watchMap(EDIT_WAIT);
  }
}

// After a map edit: read api/map every few seconds until the robot has uploaded the map again (its version
// changes), then show the new map. Only reads; a newer edit takes over the wait.
async function watchMap(how) {
  const since = S.verBefore, n = ++S.waitN;
  if (S.map && S.map.version !== since) {
    showWait("Map updated: the robot sent the changed map.", "done", n);
    return;
  }
  showWait(how.waiting, "on", n);
  const end = Date.now() + how.ms;
  while (Date.now() < end) {
    await new Promise(r => setTimeout(r, WAIT_STEP));
    if (n !== S.waitN) return;
    if (S.busy) continue;
    const res = await get("api/map");
    if (n !== S.waitN) return;
    const v = res.status === 200 && res.data ? res.data.version : since;
    if (v !== since) {
      await refresh(false);
      showWait("Map updated: the robot sent the changed map.", "done", n);
      return;
    }
  }
  showWait(how.late, "late", n);
}

function showWait(text, state, n) {
  const w = $("map-wait");
  w.textContent = text;
  w.dataset.state = state;
  w.hidden = false;
  if (state === "done") setTimeout(() => { if (S.waitN === n) w.hidden = true; }, 8000);
}

function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined && text !== null) n.textContent = String(text);
  return n;
}

function button(text, act, data, label) {
  const b = el("button", null, text);
  b.type = "button";
  b.dataset.act = act;
  for (const [k, v] of Object.entries(data || {})) b.dataset[k] = String(v);
  if (label) b.setAttribute("aria-label", label);
  return b;
}

function select(id, label, options, value) {
  const s = el("select");
  s.id = id;
  s.setAttribute("aria-label", label);
  for (const [v, text] of options) {
    const o = el("option", null, text);
    o.value = String(v);
    s.append(o);
  }
  if (value !== null && value !== undefined) s.value = String(value);
  return s;
}

function svgEl(tag, cls) {
  const n = document.createElementNS($("overlay").namespaceURI, tag);
  if (cls) n.setAttribute("class", cls);
  return n;
}

function int(id) {
  const v = $(id).value;
  return v === "" ? null : Number(v);
}

function checkbox(id, label, checked) {
  const c = el("input");
  c.type = "checkbox";
  c.id = id;
  c.checked = !!checked;
  c.setAttribute("aria-label", label);
  return c;
}

// Values typed into script-made controls survive a re-render (keyed by id).
function keepValues(root) {
  const out = {};
  for (const n of root.querySelectorAll("input, select")) out[n.id] = n.type === "checkbox" ? n.checked : n.value;
  return out;
}

function restoreValues(root, kept) {
  for (const n of root.querySelectorAll("input, select")) {
    if (!(n.id in kept)) continue;
    if (n.type === "checkbox") n.checked = kept[n.id];
    else n.value = kept[n.id];
  }
}

function rooms() { return S.map && S.map.map ? S.map.rooms : []; }

function room(id) { return rooms().find(r => r.id === id) || null; }

function selectedName() {
  const m = S.map && S.map.maps ? S.map.maps.find(e => e.selected) : null;
  return m ? m.name : null;
}

// ---------------------------------------------------------------- loading (reads only)

async function loadMap() {
  const res = await get("api/map");
  S.map = res.status === 200 && res.data ? res.data : null;
  const fresh = S.map && S.map.map && S.map.lists ? S.map.lists : null;
  if (!fresh) {
    if (!S.changed.size) S.lists = null;  // unsent changes survive a failed read, as before
  } else {
    S.lists = S.lists || {};
    for (const kind of Object.keys(KINDS)) {  // a list changed here and not sent yet stays as it is
      if (!S.changed.has(kind)) S.lists[kind] = fresh[kind] ? fresh[kind].map(i => ({box: i.box, raw: i.raw})) : null;
    }
  }
  const furn = S.map && S.map.map && Array.isArray(S.map.furniture) ? S.map.furniture : null;
  if (!S.furn || !S.furn.some(f => f.op)) {
    S.furn = furn ? furnItems(furn) : null;
    S.furnRead = furn ? furn.map(f => f.raw) : null;
  }
  return res;
}

async function loadEdits() {
  const res = await get("api/mapedit/edits");
  S.edits = res.status === 200 && res.data && Array.isArray(res.data.edits) ? res.data.edits : null;
  S.editsWhy = S.edits ? "" : why(res);
}

async function loadVault() {
  const res = await get("api/mapvault");
  S.vault = res.status === 200 && res.data && Array.isArray(res.data.entries) ? res.data.entries : null;
  S.vaultWhy = S.vault ? "" : why(res);
}

async function loadRooms() {
  const res = await get("api/rooms");
  S.rooms = res.status === 200 && res.data ? res.data : null;
  S.roomsWhy = S.rooms ? "" : why(res);
}

async function refresh(announce) {
  const [m] = await Promise.all([loadMap(), loadEdits(), loadVault(), loadRooms()]);
  render();
  if (announce !== false) say(S.map ? (S.map.map ? "Map loaded." : S.map.reason) : "Map not available: " + why(m));
}

// Shortcuts, cruise and do-not-disturb each read the robot: read at page load and after their own actions only.
// A refusal (rate limit, robot offline) keeps the list already shown and says why.
async function loadShortcuts() {
  const res = await get("api/shortcuts");
  if (res.status === 200 && res.data && Array.isArray(res.data.shortcuts)) S.shortcuts = res.data;
  S.shortcutsWhy = res.status === 200 ? "" : why(res);
}

async function loadCruise() {
  const res = await get("api/cruise");
  if (res.status === 200 && res.data && Array.isArray(res.data.tasks)) S.cruise = res.data;
  S.cruiseWhy = res.status === 200 ? "" : why(res);
}

async function loadDnd() {
  const res = await get("api/settings/dnd");
  if (res.status === 200 && res.data && Array.isArray(res.data.periods)) S.dnd = res.data;
  S.dndWhy = res.status === 200 ? "" : why(res);
}

async function loadTasks() {
  await Promise.all([loadShortcuts(), loadCruise(), loadDnd()]);
}

// ---------------------------------------------------------------- rendering

// ---- walls and doors (the app's wall editor). The add-on works out what moves with a wall (the same wall in
// every room, their neighbouring walls, the door on it); the page picks one wall and its new position.

// The straight walls of the visible rooms. pos: where it is now (x of a vertical wall, y of a horizontal one);
// stored: where the robot drew it.
function fpWalls(fp, hidden) {
  const out = [];
  for (const r of fp ? fp.rooms : []) {
    if (hidden.has(r.id)) continue;
    r.walls.forEach((w, i) => {
      const v = w.orig[0] === w.orig[2];
      if (!v && w.orig[1] !== w.orig[3]) return;
      out.push({key: r.id + ":" + i, room: r.id, n: i + 1, vertical: v, pos: v ? w.x0 : w.y0,
                stored: v ? w.orig[0] : w.orig[1], seg: w});
    });
  }
  return out;
}

function wallMoveBody(mapId, wall, position) {
  return {map_id: mapId, room: wall.room, wall: wall.seg.orig.slice(), position};
}

function render() {
  const m = S.map, img = $("map-img");
  $("map-note").textContent = m && !m.map ? m.reason : "";
  if (m && m.map) {
    img.src = "api/map/image?map=" + m.map_id + "&v=" + Date.now();
    img.alt = "Image of the saved map " + m.name;
    img.hidden = false;
  } else {
    img.hidden = true;
  }
  renderOverlay();
  renderZones();
  renderCarpets();
  renderFurniture();
  renderWalls();
  renderRooms();
  renderPick();
  renderMaps();
  renderEdits();
  renderVault();
  renderX();
  renderTasks();
}

function renderTasks() {
  renderShortcuts();
  renderCruise();
  renderDnd();
}

function label(svg, g, x, y, text, cls) {
  const p = toPx(g, x, y), t = svgEl("text", cls);
  t.setAttribute("x", p.x);
  t.setAttribute("y", p.y);
  t.setAttribute("text-anchor", "middle");
  t.textContent = text;
  svg.append(t);
  return t;
}

function shape(svg, g, kind, item, n, cls, title_, text) {
  const a = toPx(g, item[0], item[1]), b = toPx(g, item[2], item[3]);
  let node;
  if (kind === "ellipse") {
    node = svgEl("ellipse", cls);
    node.setAttribute("cx", (a.x + b.x) / 2);
    node.setAttribute("cy", (a.y + b.y) / 2);
    node.setAttribute("rx", Math.abs(b.x - a.x) / 2);
    node.setAttribute("ry", Math.abs(b.y - a.y) / 2);
  } else if (kind === "split" || (KINDS[kind] && KINDS[kind][3] === "line")) {
    node = svgEl("line", cls);
    node.setAttribute("x1", a.x);
    node.setAttribute("y1", a.y);
    node.setAttribute("x2", b.x);
    node.setAttribute("y2", b.y);
  } else {
    node = svgEl("rect", cls);
    node.setAttribute("x", Math.min(a.x, b.x));
    node.setAttribute("y", Math.min(a.y, b.y));
    node.setAttribute("width", Math.abs(b.x - a.x));
    node.setAttribute("height", Math.abs(b.y - a.y));
  }
  const title = svgEl("title");
  title.textContent = title_ || (kind === "split" ? "Split line" : KINDS[kind][0] + " " + n);
  node.append(title);
  svg.append(node);
  const tag = text !== undefined ? text : kind === "split" ? null : KINDS[kind][1] + n;
  if (tag) label(svg, g, (item[0] + item[2]) / 2, (item[1] + item[3]) / 2, tag);
}

// Rough box of a centred label in image pixels: [x0, y0, x1, y1].
function textBox(p, text, fs) {
  const w = String(text).length * fs * .55;
  return [p.x - w / 2, p.y - fs * .9, p.x + w / 2, p.y + fs * .3];
}

function overlaps(a, b) {
  return a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];
}

function renderOverlay() {
  const svg = $("overlay"), m = S.map;
  svg.replaceChildren();
  if (!m || !m.map) {
    svg.setAttribute("viewBox", "0 0 1 1");
    return;
  }
  const w = m.width * m.scale, h = m.height * m.scale;
  svg.setAttribute("viewBox", "0 0 " + w + " " + h);
  const fs = Math.max(w, h) / 40;  // about 19 px when the map is 48rem wide
  svg.setAttribute("font-size", fs);
  const names = m.rooms.filter(r => r.x !== null).map(r => [r, r.hidden ? r.name + " (hidden)" : r.name]);
  const taken = names.map(([r, text]) => textBox(toPx(m, r.x, r.y), text, fs));
  for (const kind of Object.keys(KINDS)) {
    ((S.lists && S.lists[kind]) || []).forEach((item, i) => {
      if (item.box) shape(svg, m, kind, item.box, i + 1, KINDS[kind][2] + (S.changed.has(kind) ? " changed" : ""));
    });
  }
  (m.carpets || []).forEach(c => {
    const gone = S.carpetRemove.has(c.id);
    shape(svg, m, c.shape === 1 ? "ellipse" : "rect", c.box, 0, "carpet" + (gone ? " removed" : ""),
      "Carpet " + c.id + (gone ? " (removed here)" : ""), "K" + c.id);
  });
  S.carpetAdd.forEach((c, i) => {
    shape(svg, m, c.shape === "ellipse" ? "ellipse" : "rect", c.box, 0, "carpet changed", "New carpet " + (i + 1),
      "K+" + (i + 1));
  });
  const robotItems = $("show-robot").checked;
  (S.furn || []).forEach((f, i) => {
    const b = furnBox(f);
    shape(svg, m, "rect", b, 0, "furniture" + (f.fixed ? " robot-item" : "") +
      (f.op === "remove" ? " removed" : f.op ? " changed" : ""), f.name + (f.op ? " (" + f.op + ", not sent)" : ""), null);
    if (f.fixed && !robotItems) return;  // robot-detected: outline only, unless asked for
    const at = toPx(m, (b[0] + b[2]) / 2, (b[1] + b[3]) / 2), box = textBox(at, f.name, fs);
    if (taken.some(t => overlaps(t, box))) return;  // a room name stays readable
    taken.push(box);
    label(svg, m, (b[0] + b[2]) / 2, (b[1] + b[3]) / 2, f.name, f.fixed ? "robot-item-label" : null);
  });
  if (m.floor_plan) {
    for (const r of m.floor_plan.rooms) {
      for (const w of r.walls) shape(svg, m, "split", [w.x0, w.y0, w.x1, w.y1], 0, "fp-wall", "Room outline", null);
    }
    m.floor_plan.doors.forEach((d, i) => {
      shape(svg, m, "split", [d.x0, d.y0, d.x1, d.y1], 0, "fp-door", "Door " + (i + 1), null);
    });
    const w = pickedWall(), to = w ? int("wall-pos") : null;
    if (w) shape(svg, m, "split", [w.seg.x0, w.seg.y0, w.seg.x1, w.seg.y1], 0, "fp-wall picked", "Picked wall", null);
    if (w && to !== null && to !== w.pos) {
      const s = w.seg, b = w.vertical ? [to, s.y0, to, s.y1] : [s.x0, to, s.x1, to];
      shape(svg, m, "split", b, 0, "fp-wall moved", "New position (not sent)", null);
    }
  }
  S.cruisePoints.forEach((pt, i) => {
    const p = toPx(m, pt[0], pt[1]), r = svgEl("rect", "cruise");
    r.setAttribute("x", p.x - fs / 4);
    r.setAttribute("y", p.y - fs / 4);
    r.setAttribute("width", fs / 2);
    r.setAttribute("height", fs / 2);
    svg.append(r);
    label(svg, m, pt[0], pt[1], "P" + (i + 1)).setAttribute("dy", -fs * .5);
  });
  if (S.splitLine) shape(svg, m, "split", S.splitLine, 0, "split");
  for (const [pose, cls, text] of [[m.charger, "dock", "Dock"], [m.robot, "robot", "Robot"]]) {
    if (!pose) continue;
    const p = toPx(m, pose.x, pose.y), c = svgEl("circle", cls);
    c.setAttribute("cx", p.x);
    c.setAttribute("cy", p.y);
    c.setAttribute("r", fs / 2);
    svg.append(c);
    label(svg, m, pose.x, pose.y, text).setAttribute("dy", -fs * .8);
  }
  const picked = pickedBox();
  if (picked) shape(svg, m, "rect", picked, 0, "picked", "Picked", null);
  for (const [r, text] of names) {
    label(svg, m, r.x, r.y, text, "room-label" + (r.hidden ? " hidden-room" : ""));
  }
  if (S.drag && S.drag.furn === undefined && !S.drag.pick) {
    const a = S.drag.a, b = S.drag.b, mode = $("draw-mode").value;
    let node;
    if (mode === "split" || (KINDS[mode] && KINDS[mode][3] === "line")) {
      node = svgEl("line", "drag");
      node.setAttribute("x1", a.x);
      node.setAttribute("y1", a.y);
      node.setAttribute("x2", b.x);
      node.setAttribute("y2", b.y);
    } else {
      node = svgEl("rect", "drag");
      node.setAttribute("x", Math.min(a.x, b.x));
      node.setAttribute("y", Math.min(a.y, b.y));
      node.setAttribute("width", Math.abs(b.x - a.x));
      node.setAttribute("height", Math.abs(b.y - a.y));
    }
    svg.append(node);
  }
}

function renderZones() {
  for (const [group, listId] of Object.entries(GROUPS)) {
    const list = $(listId);
    list.replaceChildren();
    if (!S.lists) {
      list.append(el("li", null, "Nothing to show: no saved map yet."));
      continue;
    }
    for (const kind of kindsOf(group)) {
      if (!S.lists[kind]) {
        list.append(el("li", null, KINDS[kind][0] + ": the current list is unknown, so it cannot be edited here."));
        continue;
      }
      S.lists[kind].forEach((item, i) => {
        const z = item.box;
        const li = el("li", null, KINDS[kind][0] + " " + (i + 1) + " (" + KINDS[kind][1] + (i + 1) + "): " +
          (z ? z[0] + ", " + z[1] + " to " + z[2] + ", " + z[3] + " mm" : "an item this page cannot draw (kept)") +
          (S.changed.has(kind) ? " (changed here, not sent)" : "") + " ");
        li.append(button("Remove", "remove-zone", {kind, n: i}, "Remove " + KINDS[kind][0] + " " + (i + 1)));
        list.append(li);
      });
    }
    if (!list.children.length) list.append(el("li", null, "None on this map."));
  }
  $("x-split-line").textContent = S.splitLine ? "Split line: " + S.splitLine.join(", ") + " mm" :
    "Draw the line with the shape \"Split line\".";
}

function renderCarpets() {
  const list = $("carpet-list"), m = S.map;
  list.replaceChildren();
  if (!m || !m.map) {
    list.append(el("li", null, "No saved map yet."));
  } else if (!m.carpets) {
    list.append(el("li", null, "The carpets of this map are unknown, so none can be added or removed here."));
  } else {
    for (const c of m.carpets) {
      const gone = S.carpetRemove.has(c.id);
      const li = el("li", null, "Carpet " + c.id + " (K" + c.id + "): " + (c.shape === 1 ? "ellipse" : "rectangle") +
        ", " + (CARPET_TYPES[c.type] || "type ?") + ", " + c.box.join(", ") + " mm" +
        (gone ? " (removed here, not sent)" : "") + " ");
      if (c.id !== null) {
        li.append(button(gone ? "Keep" : "Remove", "carpet-remove", {id: c.id}, (gone ? "Keep" : "Remove") + " carpet " + c.id));
      }
      list.append(li);
    }
    S.carpetAdd.forEach((c, i) => {
      const li = el("li", null, "New carpet " + (i + 1) + " (K+" + (i + 1) + "): " + c.shape + ", " +
        CARPET_TYPES[c.type] + " (not sent) ");
      li.append(button("Drop", "carpet-drop", {n: i}, "Drop new carpet " + (i + 1)));
      list.append(li);
    });
    if (!list.children.length) list.append(el("li", null, "No carpets added by hand."));
  }
  const cs = $("cleanset-list"), sets = m && m.map ? m.carpet_cleanset : null;
  cs.replaceChildren();
  $("cleanset-note").textContent = sets ? "Each line is saved on its own." :
    "No carpet cleaning settings in the saved map or the newest live map of it.";
  (sets || []).forEach((c, i) => {
    if (!Array.isArray(c) || c.length < 4) return;
    const name = (CLEANSET_FROM[c[0]] || "Carpet") + " " + c[1], li = el("li"), row = el("div", "row");
    row.append(el("span", null, name), select("cst-" + i, "What the robot does on " + name, CLEANSET_TYPES, c[2]),
      checkbox("csd-" + i, "Robot default extras on " + name, c[3] === -1));
    for (const [bit, text] of CLEANSET_BITS) {
      row.append(checkbox("csb-" + i + "-" + bit, text + " on " + name, c[3] > 0 && (c[3] & bit) !== 0), el("span", null, text));
    }
    row.append(button("Save", "carpet-cleanset", {n: i}, "Save cleaning on " + name));
    li.append(row);
    cs.append(li);
  });
}

function renderFurniture() {
  const sec = $("sec-furniture"), on = !!(S.map && S.map.map && Array.isArray(S.map.furniture));
  sec.hidden = !on;
  fill("furn-type", FURNITURE.map(([t, name, w, h]) => [t, name + " (" + w + " x " + h + " mm)"]));
  const list = $("furn-list");
  list.replaceChildren();
  if (!on) return;
  $("furn-unknown").checked = S.allowUnknown;
  const unsent = S.furn.filter(f => f.op).length;
  $("furn-send").textContent = unsent ? "Send " + unsent + " furniture change" + (unsent > 1 ? "s" : "") :
    "Send furniture changes";
  S.furn.forEach((f, i) => {
    const li = el("li", f.op ? "unsent" : null, f.name + " at " + Math.round(f.x) + ", " + Math.round(f.y) + " mm, " +
      f.angle + " degrees ");
    if (f.op) li.append(el("span", "badge", f.op === "remove" ? "removal not sent" : f.op + " not sent"), " ");
    if (f.fixed) {
      li.append(el("span", "note", S.allowUnknown ? "(robot-detected) " :
        "(robot-detected: tick \"Allow removing robot-detected items\" to remove it)"));
    } else if (f.op !== "remove") {
      for (const [text, dx, dy] of [["Left", -100, 0], ["Right", 100, 0], ["Up", 0, 100], ["Down", 0, -100]]) {
        li.append(button(text, "furn-nudge", {n: i, dx, dy}, "Move " + f.name + " " + text.toLowerCase() + " 10 cm"));
      }
      if (f.id !== null) li.append(button("Rotate 90", "furn-rotate", {n: i}, "Rotate " + f.name + " 90 degrees"));
    }
    if (!f.fixed || S.allowUnknown || f.op === "remove") {
      li.append(button(f.op === "remove" ? "Keep" : "Remove", "furn-remove", {n: i},
        (f.op === "remove" ? "Keep " : "Remove ") + f.name));
    }
    list.append(li);
  });
  if (!S.furn.length) list.append(el("li", null, "No furniture on this map."));
}

// ---------------------------------------------------------------- picking a room or an item on the map

// The smallest box under q (mm) among the furniture, the rooms and the floor-plan outlines no room has.
function pickAt(q) {
  const inside = b => q.x >= b[0] && q.x <= b[2] && q.y >= b[1] && q.y <= b[3];
  const area = b => (b[2] - b[0]) * (b[3] - b[1]);
  const hits = [];
  (S.furn || []).forEach((f, n) => { if (inside(furnBox(f))) hits.push([area(furnBox(f)), {kind: "furn", n}]); });
  for (const r of rooms()) {
    if (r.x0 !== null && inside([r.x0, r.y0, r.x1, r.y1])) hits.push([area([r.x0, r.y0, r.x1, r.y1]), {kind: "room", id: r.id}]);
  }
  const known = new Set(rooms().map(r => r.id));
  for (const o of outlines()) {
    if (!known.has(o.id) && inside(o.box)) hits.push([area(o.box), {kind: "outline", id: o.id}]);
  }
  hits.sort((a, b) => a[0] - b[0]);
  S.pick = hits.length ? hits[0][1] : null;
  renderOverlay();
  renderPick();
  if (!S.pick) $("status").textContent = "Nothing to pick there.";
}

// Floor-plan rooms with the box around their walls (mm).
function outlines() {
  const fp = S.map && S.map.map ? S.map.floor_plan : null;
  return (fp ? fp.rooms : []).filter(r => r.walls.length).map(r => {
    const xs = r.walls.flatMap(w => [w.x0, w.x1]), ys = r.walls.flatMap(w => [w.y0, w.y1]);
    return {id: r.id, box: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]};
  });
}

function pickedBox() {
  const p = S.pick;
  if (!p || !S.map || !S.map.map) return null;
  if (p.kind === "furn") return S.furn && S.furn[p.n] ? furnBox(S.furn[p.n]) : null;
  if (p.kind === "room") {
    const r = room(p.id);
    return r && r.x0 !== null ? [r.x0, r.y0, r.x1, r.y1] : null;
  }
  const o = outlines().find(x => x.id === p.id);
  return o ? o.box : null;
}

function sizeText(b) {
  return "about " + ((b[2] - b[0]) / 1000).toFixed(1) + " x " + ((b[3] - b[1]) / 1000).toFixed(1) + " m";
}

function renderPick() {
  const box = $("pick"), p = S.pick, b = pickedBox();
  box.replaceChildren();
  if (!p || !b) {
    S.pick = null;
    box.hidden = true;
    return;
  }
  box.hidden = false;
  const row = el("div", "row"), close = button("Close", "pick-close", {}, "Close the picked item");
  if (p.kind === "outline") {
    box.append(el("h3", null, "Outline of room " + p.id + " (" + sizeText(b) + ")"),
      el("p", "note", "This outline is in the robot's floor plan, but the room list has no room " + p.id +
        ", so there is nothing to hide. If the robot tries to drive there, draw a no-go zone over it (Zones)."));
    row.append(close);
  } else if (p.kind === "room") {
    const r = room(p.id), input = el("input");
    input.id = "pk-name";
    input.type = "text";
    input.maxLength = 40;
    input.value = r.name;
    input.setAttribute("aria-label", "New name for " + r.name);
    box.append(el("h3", null, r.name + " (room " + r.id + ", " + sizeText(b) + ")" + (r.hidden ? ": hidden" : "")));
    row.append(input, button("Rename", "rename-room", {room: r.id, input: "pk-name"}, "Rename " + r.name),
      button(r.hidden ? "Show room" : "Hide room", "room-hidden", {room: r.id, hidden: !r.hidden},
        (r.hidden ? "Show " : "Hide ") + r.name));
    if (S.map.destructive_enabled === true) {
      row.append(button("Merge with a neighbour...", "pick-merge", {room: r.id}, "Merge " + r.name));
    }
    row.append(close);
    box.append(row, el("p", "note", r.hidden ? "Hidden: the robot keeps the area but offers no room there." :
      "Hide: the robot keeps the area but no longer offers it as a room (for example a room seen in a mirror). " +
      "It can be shown again or undone." + (S.map.destructive_enabled === true ? "" :
        " Merging needs the map_destructive option.")));
    return;
  } else {
    const f = S.furn[p.n];
    box.append(el("h3", null, (f.fixed ? "Robot-detected item (type " + f.type + ")" : f.name) + ", " + sizeText(b) +
      (f.op ? ": " + (f.op === "remove" ? "removal" : f.op) + " not sent" : "")));
    if (f.fixed) {
      const c = checkbox("pk-unknown", "Allow removing robot-detected items (experimental)", S.allowUnknown);
      c.addEventListener("change", () => {
        $("furn-unknown").checked = c.checked;
        onUnknown();
      });
      const l = el("label", null, "Allow removing robot-detected items (experimental)");
      l.htmlFor = "pk-unknown";
      row.append(c, l);
    }
    if (!f.fixed || S.allowUnknown || f.op === "remove") {
      row.append(button(f.op === "remove" ? "Keep" : "Remove", "furn-remove", {n: p.n},
        (f.op === "remove" ? "Keep " : "Remove ") + f.name));
    }
    if (S.furn.some(x => x.op)) row.append(button("Send furniture changes", "furn-send-row", {}, "Send furniture changes"));
    row.append(close);
    box.append(row);
    if (f.fixed) {
      box.append(el("p", "note", "Experimental. The app never shows these items, so what the robot does with a " +
        "removal is untested: it may add the item again on its next cleaning. A backup of the map is taken before " +
        "sending, and the edit can be undone under Edits."));
    }
  }
  if (p.kind === "outline") box.append(row);
}

async function doPickClose() {
  S.pick = null;
  renderOverlay();
  renderPick();
}

async function doPickMerge(b) {
  $("x-merge-a").value = b.dataset.room;
  renderHints();
  $("x-merge-rooms").scrollIntoView({block: "center"});
  say("Tick the rooms to merge it with under Destructive edits, then type the expected name.");
}

function onUnknown() {
  S.allowUnknown = $("furn-unknown").checked;
  renderFurniture();
  renderPick();
}

function hiddenRooms() {
  return new Set(rooms().filter(r => r.hidden).map(r => r.id));
}

function pickedWall() {
  const fp = S.map && S.map.map ? S.map.floor_plan : null;
  return fpWalls(fp, hiddenRooms()).find(w => w.key === $("wall-pick").value) || null;
}

function renderWalls() {
  const fp = S.map && S.map.map ? S.map.floor_plan : null;
  $("sec-walls").hidden = !fp;
  fill("wall-pick", fpWalls(fp, hiddenRooms()).map(w => [w.key, (room(w.room) ? room(w.room).name : "Room " + w.room) +
    ", wall " + w.n + ": " + (w.vertical ? "upright, x = " : "flat, y = ") + w.pos + " mm" +
    (w.pos !== w.stored ? " (drawn at " + w.stored + ")" : "")]));
  onWallPick();
}

function onWallPick() {
  const w = pickedWall();
  $("wall-pos").value = w ? w.pos : "";
  renderOverlay();
}

function renderShortcuts() {
  const list = $("sc-list"), data = S.shortcuts;
  list.replaceChildren();
  $("sc-note").textContent = S.shortcutsWhy ? "Shortcuts not read: " + S.shortcutsWhy :
    data ? data.shortcuts.length + " of " + data.max + " shortcuts." : "";
  const own = data ? data.shortcuts.filter(s => s.id !== CUSTOM_CLEAN) : [];
  for (const s of data ? data.shortcuts : []) {
    const li = el("li"), row = el("div", "row");
    row.append(el("span", null, s.name + " (id " + s.id + ")" + (s.pinned ? ", pinned" : "") + (s.running ? ", running" : "")),
      button("Show rooms", "sc-tasks", {id: s.id}, "Show the rooms of " + s.name),
      button("Run", "sc-run", {id: s.id}, "Run " + s.name + " now (the robot leaves the dock)"));
    if (s.id !== CUSTOM_CLEAN) {
      const input = el("input");
      input.id = "scn-" + s.id;
      input.type = "text";
      input.maxLength = 32;
      input.setAttribute("aria-label", "New name for " + s.name);
      row.append(input, button("Rename", "sc-rename", {id: s.id}, "Rename " + s.name),
        button(s.pinned ? "Unpin" : "Pin", "sc-pin", {id: s.id, pin: !s.pinned}, (s.pinned ? "Unpin " : "Pin ") + s.name),
        button("Use the ticked rooms", "sc-edit", {id: s.id}, "Replace the rooms of " + s.name + " with the ticked rooms"));
    }
    li.append(row);
    if (S.scTasks[s.id] !== undefined) li.append(el("p", "note", "Rooms: " + JSON.stringify(S.scTasks[s.id])));
    list.append(li);
  }
  if (data && !data.shortcuts.length) list.append(el("li", null, "No shortcuts."));
  fill("sc-delete-id", own.map(s => [s.id, s.name + " (id " + s.id + ")"]));
  renderShortcutRooms();
  renderShortcutHint();
}

function renderShortcutHint() {
  const s = S.shortcuts ? S.shortcuts.shortcuts.find(x => x.id === int("sc-delete-id")) : null;
  $("sc-delete-hint").textContent = s ? "Expected: " + s.name : "No shortcut to delete.";
}

function renderShortcutRooms() {
  const body = $("sc-rooms-body"), kept = keepValues(body);
  body.replaceChildren();
  for (const r of rooms().filter(x => !x.hidden)) {
    const tr = el("tr"), th = el("th", null, r.name + " (" + r.id + ")");
    th.scope = "row";
    tr.append(th);
    const cells = [checkbox("scu-" + r.id, "Use " + r.name, false),
      select("scs-" + r.id, "Suction in " + r.name, SUCTION.map((t, i) => [i, t]), 1),
      select("scw-" + r.id, "Water in " + r.name, WETNESS, 16),
      select("sct-" + r.id, "Passes in " + r.name, [[1, "1 pass"], [2, "2 passes"], [3, "3 passes"]], 1),
      select("scc-" + r.id, "Cleaning in " + r.name, CLEAN_TYPES, 0)];
    for (const c of cells) {
      const td = el("td");
      td.append(c);
      tr.append(td);
    }
    body.append(tr);
  }
  restoreValues(body, kept);
}

function renderCruise() {
  const list = $("cruise-list"), data = S.cruise;
  list.replaceChildren();
  $("cruise-note").textContent = S.cruiseWhy ? "Cruise schedules not read: " + S.cruiseWhy :
    data ? data.tasks.length + " of " + data.max_tasks + " schedules, up to " + data.max_points + " points each." : "";
  for (const t of data ? data.tasks : []) {
    const id = Number(t.id), on = t.enable === 1;
    const li = el("li", null, "Cruise " + t.id + " at " + t.hour + ", " + weekText(t.week) + ", " +
      (Array.isArray(t.tpoint) ? t.tpoint.length : "?") + " points, map " + t.mapId + ", " + (on ? "enabled" : "disabled") + " ");
    li.append(button(on ? "Disable" : "Enable", "cruise-enable", {id, enabled: !on}, (on ? "Disable" : "Enable") + " cruise " + t.id),
      button("Delete", "cruise-delete", {id}, "Delete cruise " + t.id));
    list.append(li);
  }
  if (data && !data.tasks.length) list.append(el("li", null, "No cruise schedules."));
  const pts = $("cruise-points");
  pts.replaceChildren();
  S.cruisePoints.forEach((pt, i) => {
    const li = el("li", null, "P" + (i + 1) + ": " + pt[0] + ", " + pt[1] + " mm ");
    li.append(button("Remove", "cruise-point-remove", {n: i}, "Remove point " + (i + 1)));
    pts.append(li);
  });
}

function renderDnd() {
  const list = $("dnd-list"), data = S.dnd;
  list.replaceChildren();
  $("dnd-note").textContent = S.dndWhy ? "Periods not read: " + S.dndWhy :
    data ? data.periods.length + " of " + data.max + " periods. The first one is the do-not-disturb switch." : "";
  (data ? data.periods : []).forEach((d, i) => {
    const li = el("li", null, d.st + " to " + d.et + ", " + (d.en ? "on" : "off") + (i === 0 ? " (main period)" : "") + " ");
    li.append(button(d.en ? "Turn off" : "Turn on", "dnd-enable", {id: d.id, enabled: !d.en},
      (d.en ? "Turn off" : "Turn on") + " the period " + d.st + " to " + d.et));
    if (i > 0) li.append(button("Delete", "dnd-delete", {id: d.id}, "Delete the period " + d.st + " to " + d.et));
    list.append(li);
  });
}

// ---- the Rooms table: one room per row, one setting per column, one value per cell. Each editable column has one
// Save button that sends every changed room of that column in one robot write (the batch forms of the routes).

const ROUTES = [[1, "Standard"], [2, "Intensive"], [3, "Deep"], [4, "Quick"]];  // docs/EXTRAS.md route names
const PASSES = [[1, "1"], [2, "2"], [3, "3"]];
const MOP_TEMPS = [[0, "Normal"], [1, "Warm"]];
const DIRECTIONS = [[0, "Horizontal"], [90, "Vertical"]];
// kind: text | select | check | number | read (shown, never sent: what the value means is not known yet)
const COLS = [
  {key: "name", head: "Name", group: "room", kind: "text"},
  {key: "type", head: "Type", group: "room", kind: "select"},
  {key: "shown", head: "Shown", group: "room", kind: "check"},
  {key: "order", head: "Order", group: "room", kind: "number", min: 1, max: 99},
  {key: "suction", head: "Suction", group: "clean", kind: "select", options: SUCTION.map((t, i) => [i, t])},
  {key: "wetness", head: "Water (1-32)", group: "clean", kind: "number", min: 1, max: 32},
  {key: "times", head: "Passes", group: "clean", kind: "select", options: PASSES},
  {key: "mode", head: "Mode", group: "clean", kind: "select", options: MODES},
  {key: "route", head: "Route", group: "clean", kind: "select", options: ROUTES},
  {key: "mop_temp", head: "Mop temperature", group: "clean", kind: "select", options: MOP_TEMPS},
  {key: "mop_water", head: "Mop water", group: "clean", kind: "read"},
  {key: "mop_effect", head: "Mop effect", group: "clean", kind: "read"},
  {key: "material", head: "Floor", group: "floor", kind: "select", options: Object.entries(MATERIAL)},
  {key: "direction", head: "Wood direction", group: "floor", kind: "select", options: DIRECTIONS},
];
const GROUP_HEADS = [["room", "General"], ["clean", "Cleaning (needs Customised cleaning)"], ["floor", "Floor"]];

function wetZone(v) { return v <= 5 ? "slightly dry" : v >= 27 ? "wet" : "moist"; }

function cellId(col, id) { return "rc-" + col.key + "-" + id; }

function roomLive(id) {
  return (S.rooms && S.rooms.rooms ? S.rooms.rooms : []).find(x => x.id === id) || {};
}

// The robot's value of one cell as the control holds it ("" = unknown; a checkbox: true/false).
const FROM_MAP = {name: r => r.name, type: r => r.type, shown: r => !r.hidden};  // else from api/rooms
const LIVE_KEY = {wetness: "water"};  // api/rooms gives the raw wetness as "water"

function cellValue(col, r) {
  const raw = col.key in FROM_MAP ? FROM_MAP[col.key](r) : roomLive(r.id)[LIVE_KEY[col.key] || col.key];
  if (col.kind === "check") return !!raw;
  return raw === null || raw === undefined ? "" : String(raw);
}

function edited(col, id) {
  const e = S.roomEdits[col.key];
  return e && id in e ? e[id] : undefined;
}

// Whether a column can be saved now, and why not (shown under its Save button). Only the Save button waits: the
// cells stay editable, so changes can be made before the reason is cleared. The rooms routes (order, cleaning,
// floor) work on the robot's live map and answer 409 "no map yet" without one; names, types and hiding work on
// the saved map, which every row here comes from.
function colBlocked(col) {
  const info = S.rooms;
  if (col.kind === "read") return "not editable";
  if (col.key === "name" || col.key === "type" || col.key === "shown") return "";
  if (!info) return "Settings not readable";
  if (!info.map) return "Needs the live map";
  if (col.group === "clean" && info.customized_cleaning === false) return "Customised cleaning is off";
  return "";
}

// Cells that cannot take a value: a hidden room has no place in the cleaning order (the route refuses it), and a
// hidden room the robot keeps no cleaning settings for has none to change.
function cellLocked(col, r) {
  if (!r.hidden) return false;
  if (col.key === "order") return true;
  return col.group === "clean" && S.rooms && S.rooms.map && cellValue(col, r) === "";
}

// A select's options: the known ones, "?" when the robot holds nothing, "value n" for a value without a name.
function withRaw(options, value) {
  const out = options.map(([v, t]) => [String(v), t]);
  if (value === "") out.unshift(["", "?"]);
  else if (!out.some(([v]) => v === value)) out.push([value, "value " + value]);
  return out;
}

function roomCell(col, r) {
  const td = el("td"), now = cellValue(col, r), e = edited(col, r.id), val = e === undefined ? now : e;
  const label = col.head + " of " + r.name, id = cellId(col, r.id);
  let c;
  if (col.kind === "read") {
    td.append(el("span", null, now === "" ? "–" : now));
    return td;
  } else if (col.kind === "text") {
    c = el("input");
    c.type = "text";
    c.maxLength = 40;
    c.value = val;
  } else if (col.kind === "check") {
    c = checkbox(id, label, val);
  } else if (col.kind === "number") {
    c = el("input");
    c.type = "number";
    c.min = String(col.min);
    c.max = String(col.max);
    c.step = "1";
    c.value = val;
  } else {
    const opts = col.key === "type" ? (S.map && S.map.room_types ? Object.entries(S.map.room_types) : []) : col.options;
    c = select(id, label, withRaw(opts, now), val);
  }
  c.id = id;
  c.setAttribute("aria-label", label);
  c.dataset.col = col.key;
  c.dataset.room = String(r.id);
  if (cellLocked(col, r)) {
    c.disabled = true;
    td.title = col.key === "order" ? "A hidden room is not in the cleaning order" : "The robot keeps no settings for this hidden room";
  }
  td.append(c);
  if (col.key === "wetness") td.append(el("span", "hint", val === "" ? "" : " " + wetZone(Number(val))));
  if (e !== undefined) {
    td.classList.add("changed");
    td.title = "Changed, not saved yet";
  }
  return td;
}

function changedCount(col) {
  return Object.keys(S.roomEdits[col.key] || {}).length;
}

function renderRoomHead() {
  const head = $("rooms-head");
  head.replaceChildren();
  const groups = el("tr"), names = el("tr"), saves = el("tr");
  const corner = el("th", null, "Room");
  corner.rowSpan = 2;
  corner.scope = "col";
  groups.append(corner);
  for (const [g, text] of GROUP_HEADS) {
    const th = el("th", "group", text);
    th.colSpan = COLS.filter(c => c.group === g).length;
    th.scope = "colgroup";
    groups.append(th);
  }
  for (const col of COLS) {
    const th = el("th", null, col.head);
    th.scope = "col";
    names.append(th);
  }
  saves.append(el("td", "hint", "Save a column:"));
  for (const col of COLS) {
    const td = el("td");
    if (col.kind !== "read") {
      const n = changedCount(col), blocked = colBlocked(col);
      const b = button(n ? "Save (" + n + ")" : "Save", "col-save", {col: col.key},
        "Save the " + col.head + " column" + (n ? ", " + n + " changed" : ""));
      b.disabled = !n || !!blocked;
      td.append(b);
      if (blocked) td.append(el("div", "hint", blocked));
    }
    saves.append(td);
  }
  head.append(groups, names, saves);
}

function renderRooms() {
  const body = $("rooms-body"), info = S.rooms;
  const notes = [];
  if (!info) notes.push("Per-room settings are not available: " + S.roomsWhy);
  else if (!info.map) notes.push("The robot has not sent its live map since the add-on started, so the order, cleaning and floor values are not known (?) and those columns cannot be saved yet. Press Read the room settings from the robot.");
  else if (info.customized_cleaning === false) notes.push("Customised cleaning is off: the cleaning columns cannot be saved. Turn on the Customized Cleaning switch in Home Assistant.");
  if (info && info.pending && info.pending.length) notes.push("Waiting for the robot to confirm: " + info.pending.join(", ") + ".");
  $("rooms-note").textContent = notes.join(" ");
  const known = new Set(rooms().map(r => r.id));
  for (const k of Object.keys(S.roomEdits)) {  // edits of rooms that are gone are dropped
    for (const id of Object.keys(S.roomEdits[k])) if (!known.has(Number(id))) delete S.roomEdits[k][id];
  }
  body.replaceChildren();
  for (const r of rooms()) {
    const tr = el("tr"), th = el("th", null, r.name + " (" + r.id + ")");
    th.scope = "row";
    tr.append(th, ...COLS.map(col => roomCell(col, r)));
    body.append(tr);
  }
  renderRoomHead();
}

// Asks the robot for a live map frame (docked too), which carries the room settings, order and floors, then reads
// the table again.
async function doReadRooms() {
  const before = S.map ? S.map.live_frame_id : null;
  const res = await post("api/map/request", {});
  if (ok(res)) {
    for (let i = 0; i < 10; i++) {
      await new Promise(r => setTimeout(r, 1000));
      const m = await get("api/map");
      if (m.status === 200 && m.data && m.data.live_frame_id !== null && m.data.live_frame_id !== before) break;
    }
  }
  await after(res, "The robot sent its live map: room settings read.");
}

// A changed cell: remember the new value (or forget it when it is the robot's again), mark the cell and recount the
// Save buttons. Never sends, and never redraws the body, so the focus stays where the keyboard put it.
function onRoomCell(e) {
  const c = e.target, col = COLS.find(x => x.key === c.dataset.col);
  if (!col) return;
  const r = rooms().find(x => x.id === Number(c.dataset.room));
  if (!r) return;
  const v = col.kind === "check" ? c.checked : c.value, edits = S.roomEdits[col.key] = S.roomEdits[col.key] || {};
  if (v === cellValue(col, r)) delete edits[r.id];
  else edits[r.id] = v;
  const td = c.closest("td"), on = r.id in edits;
  td.classList.toggle("changed", on);
  td.title = on ? "Changed, not saved yet" : "";
  const hint = td.querySelector(".hint");
  if (hint) hint.textContent = v === "" ? "" : " " + wetZone(Number(v));
  renderRoomHead();
}

function renderMaps() {
  const s = $("map-select"), maps = S.map && S.map.maps ? S.map.maps : [];
  s.replaceChildren();
  for (const m of maps) {
    const o = el("option", null, m.name + (m.selected ? " (selected)" : ""));
    o.value = String(m.map_id);
    o.selected = m.selected;
    s.append(o);
  }
  if (S.map && S.map.map) $("map-rotation").value = String(S.map.rotation);
}

function renderEdits() {
  const list = $("edit-list");
  list.replaceChildren();
  if (!S.edits) {
    list.append(el("li", null, "Edits not available: " + S.editsWhy));
    return;
  }
  for (const e of S.edits) {
    const t = e.t || e.time;  // map edits write t, per-room edits write time
    list.append(el("li", e.undone ? "undone" : null, (t ? new Date(t * 1000).toLocaleString() : "?") + ": " +
      e.kind + (e.id ? " (#" + e.id + ")" : "") + (e.undone ? ", undone" : e.sealed ? ", before a map restore or rebuild: cannot be undone" : "")));
  }
  if (!S.edits.length) list.append(el("li", null, "No edits yet."));
}

function renderVault() {
  const list = $("vault-list");
  list.replaceChildren();
  if (!S.vault) {
    list.append(el("li", null, "Backups not available: " + S.vaultWhy));
    return;
  }
  for (const e of S.vault) {
    list.append(el("li", null, e.time + ", map " + e.map_id + ", " + (e.kind === "list" ? "backup list" : "backup") +
      ", " + e.size + " bytes" + (e.kept ? ", kept" : "")));
  }
  if (!S.vault.length) list.append(el("li", null, "No backups yet."));
}

function fill(id, options) {
  const s = $(id), keep = s.value;
  s.replaceChildren();
  for (const [v, text] of options) {
    const o = el("option", null, text);
    o.value = String(v);
    s.append(o);
  }
  if (options.some(([v]) => String(v) === keep)) s.value = keep;
}

function renderX() {
  const on = !!(S.map && S.map.destructive_enabled === true);
  $("x-panel").disabled = !on;
  // a disabled button takes no click, so it says right next to it why (the panel's note can be far above)
  for (const b of $("x-panel").querySelectorAll("button[id]")) {
    const n = btnStatus(b);
    if (!on) n.textContent = X_OFF;
    else if (n.textContent === X_OFF) n.textContent = "";
  }
  $("x-state").textContent = on ? "Available. Each edit takes a backup first and checks that the robot is on its " +
    "dock with no task. It cannot be undone." : "Off: turn on the map_destructive option to use these. A backup of the map " +
    "is taken before each one, and a vault archive can be restored.";
  const visible = rooms().filter(r => !r.hidden).map(r => [r.id, r.name]);
  fill("x-merge-a", visible);
  const box = $("x-merge-rooms"), kept = keepValues(box);
  box.replaceChildren();
  for (const [id, name] of visible) {
    const l = el("label", null, name);
    l.htmlFor = "xm-" + id;
    box.append(checkbox("xm-" + id, "Merge " + name, false), l);
  }
  restoreValues(box, kept);
  fill("x-split-room", visible);
  const id = S.map && S.map.map ? S.map.map_id : null;
  fill("x-restore-name", (S.vault || []).filter(e => e.map_id === id && e.kind === "archive")
    .map(e => [e.name, e.time + (e.kept ? ", kept" : "")]));
  renderHints();
}

function renderHints() {
  const name = S.map && S.map.map ? S.map.name : null, a = room(int("x-merge-a")), s = room(int("x-split-room"));
  const hint = (id, text) => { $(id).textContent = text ? "Expected: " + text : "No name to type: nothing to edit."; };
  hint("x-merge-hint", a ? a.name : null);
  hint("x-split-hint", s ? s.name : null);
  hint("x-delete-hint", name);
  hint("x-restore-hint", name);
  hint("x-temp-hint", $("x-temp-action").value === "replace" ? name : TEMP_NAME);
  hint("x-mapping-hint", selectedName() || NEW_MAP);
}

// ---------------------------------------------------------------- drawing (no robot call)

function svgPoint(e) {
  const svg = $("overlay"), pt = svg.createSVGPoint();
  pt.x = e.clientX;
  pt.y = e.clientY;
  const p = pt.matrixTransform(svg.getScreenCTM().inverse());
  return {x: p.x, y: p.y};
}

// The furniture item under an image point (newest first), or -1.
function furnAt(p) {
  const q = toMm(S.map, p);
  for (let i = (S.furn || []).length - 1; i >= 0; i--) {
    const f = S.furn[i], b = furnBox(f);
    if (!f.fixed && f.op !== "remove" && q.x >= b[0] && q.x <= b[2] && q.y >= b[1] && q.y <= b[3]) return i;
  }
  return -1;
}

function onDown(e) {
  const mode = $("draw-mode").value;
  if (!S.map || !S.map.map) return;
  const p = svgPoint(e);
  S.drag = {a: p, b: p, pick: !mode};
  if (mode === "furniture") {
    const i = furnAt(p);
    if (i >= 0) S.drag.furn = i;
  }
  $("overlay").setPointerCapture(e.pointerId);
  renderOverlay();
}

function onMove(e) {
  if (!S.drag) return;
  S.drag.b = svgPoint(e);
  if (!S.drag.pick) renderOverlay();
}

function onUp(e) {
  if (!S.drag) return;
  const {a, b, furn, pick} = S.drag, mode = $("draw-mode").value;
  S.drag = null;
  const click = Math.abs(a.x - b.x) + Math.abs(a.y - b.y) < 3;
  if (pick) {
    if (click) pickAt(toMm(S.map, b));
    return;
  }
  if (mode === "furniture") {
    if (furn !== undefined && !click) {
      const p = toMm(S.map, a), q = toMm(S.map, b);
      moveFurniture(furn, q.x - p.x, q.y - p.y);
    } else if (furn === undefined && click) {
      placeFurniture(toMm(S.map, b));
    } else {
      renderOverlay();
    }
    return;
  }
  if (mode === "cruise") {
    if (click) addCruisePoint(toMm(S.map, b));
    else renderOverlay();
    return;
  }
  if (click) {
    renderOverlay();
    return;
  }
  addShape(mode, mode === "split" || (KINDS[mode] && KINDS[mode][3] === "line") ? lineMm(S.map, a, b) : boxMm(S.map, a, b));
}

function placeFurniture(q) {
  if (!S.furn) return;
  if (S.furn.filter(f => f.op !== "remove").length >= MAX_FURNITURE) {
    say("At most " + MAX_FURNITURE + " furniture items.");
    renderOverlay();
    return;
  }
  const t = FURNITURE.find(f => f[0] === int("furn-type")) || FURNITURE[0];
  S.furn.push({id: null, type: t[0], name: t[1], fixed: false, x: q.x, y: q.y, w: t[2], h: t[3], angle: 0, box: null,
               op: "add"});
  renderOverlay();
  renderFurniture();
  say(t[1] + " placed here. Send the furniture changes to apply it.");
}

function moveFurniture(i, dx, dy) {
  S.furn[i] = furnMove(S.furn[i], dx, dy);
  renderOverlay();
  renderFurniture();
  say("Moved here. Send the furniture changes to apply it.");
}

function addCruisePoint(q) {
  const max = S.cruise ? S.cruise.max_points : 20;
  if (S.cruisePoints.length >= max) {
    say("At most " + max + " points.");
  } else {
    S.cruisePoints.push([q.x, q.y]);
    say("Point " + S.cruisePoints.length + " added.");
  }
  renderOverlay();
  renderCruise();
}

function onCancel() {
  S.drag = null;
  renderOverlay();
}

function onMode() {
  S.drag = null;
  say($("draw-mode").value ? "Drag on the map to draw." : "");
}

function addShape(mode, item) {
  if (mode === "split") {
    S.splitLine = item;
  } else if (mode === "carpet_rect" || mode === "carpet_ellipse") {
    const ell = mode === "carpet_ellipse";
    S.carpetAdd.push({shape: ell ? "ellipse" : "rect", coords: ell ? ellipse(item) : item, box: item,
                      type: int("carpet-type"), tassel_length: int("carpet-tlen"),
                      tassels: [0, 1, 2, 3].map(i => $("carpet-t" + i).checked ? 1 : 0)});
  } else if (KINDS[mode] && S.lists && S.lists[mode]) {
    S.lists[mode].push({box: item, raw: null});
    S.changed.add(mode);
  } else {
    refuse("This list cannot be edited here.");
    return;
  }
  renderOverlay();
  renderZones();
  renderCarpets();
  say(mode === "split" ? "Split line drawn." : "Shape added here. Send its group's changes to apply it.");
}

// ---------------------------------------------------------------- button actions

async function doAddShape() {
  const mode = $("draw-mode").value, v = ["shape-x0", "shape-y0", "shape-x1", "shape-y1"].map(int);
  if (mode === "furniture" || mode === "cruise") {
    say("Click on the map to place it.");
    return;
  }
  if (!mode || v.some(x => x === null || !Number.isInteger(x))) {
    refuse("Pick a shape and type four whole numbers (millimetres).");
    return;
  }
  const item = mode === "split" || (KINDS[mode] && KINDS[mode][3] === "line") ? v :
    [Math.min(v[0], v[2]), Math.min(v[1], v[3]), Math.max(v[0], v[2]), Math.max(v[1], v[3])];
  addShape(mode, item);
}

async function doRemoveZone(b) {
  if (!S.lists || !S.lists[b.dataset.kind]) return;
  S.lists[b.dataset.kind].splice(Number(b.dataset.n), 1);
  S.changed.add(b.dataset.kind);
  renderOverlay();
  renderZones();
  say("Removed here. Send the zone changes to apply it.");
}

async function doDiscardZones() {
  S.changed.clear();
  S.carpetAdd = [];
  S.carpetRemove.clear();
  S.splitLine = null;
  await refresh(false);
  say("Changes on this page discarded (furniture and cruise points apart).");
}

// One group of lists: its body, or null after saying there is nothing to send.
function groupBodyOrSay(group) {
  const body = S.map && S.map.map && S.lists ? listBody(group, S.map.map_id, S.lists, S.changed) : null;
  if (!body) say("No changes of this group to send.");
  return body;
}

async function sentGroup(res, group) {
  if (res.status === 200) for (const kind of kindsOf(group)) S.changed.delete(kind);  // the other groups stay
  await after(res, "Sent.");
}

async function doSendZones() {
  const body = groupBodyOrSay("zones");
  if (body) await sentGroup(await post("api/mapedit/zones", body), "zones");
}

async function doSendThresholds() {
  const body = groupBodyOrSay("thresholds");
  if (body) await sentGroup(await post("api/mapedit/thresholds", body), "thresholds");
}

async function doSendCurtains() {
  const body = groupBodyOrSay("curtains");
  if (body) await sentGroup(await post("api/mapedit/curtains", body), "curtains");
}

async function doSendLowLying() {
  const body = groupBodyOrSay("low_lying");
  if (body) await sentGroup(await post("api/mapedit/low_lying", body), "low_lying");
}

// ---- carpets

async function doCarpetRemove(b) {
  const id = Number(b.dataset.id);
  if (S.carpetRemove.has(id)) S.carpetRemove.delete(id);
  else S.carpetRemove.add(id);
  renderOverlay();
  renderCarpets();
}

async function doCarpetDrop(b) {
  S.carpetAdd.splice(Number(b.dataset.n), 1);
  renderOverlay();
  renderCarpets();
}

async function doSendCarpets() {
  const body = S.map && S.map.map ? carpetBody(S.map.map_id, S.carpetAdd, [...S.carpetRemove]) : null;
  if (!body) {
    refuse("No carpet changes to send.");
    return;
  }
  const res = await post("api/mapedit/carpets", body);
  if (res.status === 200) {
    S.carpetAdd = [];
    S.carpetRemove.clear();
  }
  await after(res, "Carpets sent.");
}

async function doCarpetCleanset(b) {
  const n = Number(b.dataset.n), c = S.map.carpet_cleanset[n];
  const bits = $("csd-" + n).checked ? -1 :
    CLEANSET_BITS.reduce((sum, [bit]) => sum + ($("csb-" + n + "-" + bit).checked ? bit : 0), 0);
  const res = await post("api/mapedit/carpets/cleanset", {map_id: S.map.map_id, carpets: [[c[0], c[1], int("cst-" + n), bits]]});
  await after(res, "Carpet cleaning sent.");
}

// ---- furniture

// ---- walls and doors

async function doWallStep(step) {
  const v = int("wall-pos");
  if (v === null) return;
  $("wall-pos").value = v + step;
  renderOverlay();
}

async function doResetWalls() {
  await after(await post("api/mapedit/floor_plan/reset", {map_id: S.map.map_id}),
    "Walls reset sent.");
}

async function doSendWall() {
  const w = pickedWall(), to = int("wall-pos");
  if (!w || to === null || to === w.pos) {
    refuse("Pick a wall and a new position first.");
    return;
  }
  await after(await post("api/mapedit/floor_plan/wall", wallMoveBody(S.map.map_id, w, to)),
    "Wall move sent.");
}

async function doFurnNudge(b) {
  moveFurniture(Number(b.dataset.n), Number(b.dataset.dx), Number(b.dataset.dy));
}

async function doFurnRotate(b) {
  const i = Number(b.dataset.n);
  S.furn[i] = furnRotate(S.furn[i]);
  renderOverlay();
  renderFurniture();
  say("Rotated here. Send the furniture changes to apply it.");
}

async function doFurnRemove(b) {
  const i = Number(b.dataset.n), f = S.furn ? S.furn[i] : null;
  if (!f) return;
  if (f.fixed && !S.allowUnknown && f.op !== "remove") {
    refuse("Tick \"Allow removing robot-detected items\" first.");
    return;
  }
  if (f.op === "add") {
    S.furn.splice(i, 1);  // never sent: just dropped
    if (S.pick && S.pick.kind === "furn") S.pick = null;
  }
  else if (f.op === "remove") f.op = f.moved ? "move" : null;
  else {
    f.moved = f.op === "move";
    f.op = "remove";
  }
  renderOverlay();
  renderFurniture();
  renderPick();
  say(f.op === "remove" ? f.name + " marked for removal. Send the furniture changes to apply it." :
    f.name + " kept.");
}

async function doFurnDiscard() {
  S.furn = null;
  await refresh(false);
  say("Furniture changes discarded.");
}

async function doSendFurniture() {
  const body = S.map && S.map.map && S.furn ? furnitureBody(S.map.map_id, S.furn, S.furnRead) : null;
  if (!body) {
    refuse("No furniture changes to send.");
    return;
  }
  let note = "";
  if (body.allow_unknown) {
    say("Taking a backup of the map first...");
    const saved = await post("api/mapvault/backup", {map_id: S.map.map_id});
    if (!ok(saved)) {
      S.outcome = false;
      say("Not sent: the backup failed (" + why(saved) + ").");
      return;
    }
    note = "Backup taken. ";
  }
  const res = await post("api/mapedit/furniture", body);
  if (res.status === 200) {
    S.furn = null;
    if (S.pick && S.pick.kind === "furn") S.pick = null;
  }
  await after(res, note + "Furniture sent.");
}

async function doRenameRoom(b) {
  const id = Number(b.dataset.room);
  const input = document.getElementById(b.dataset.input || "rn-" + id);
  const res = await post("api/mapedit/room/rename", {map_id: S.map.map_id, room: id, name: input ? input.value : ""});
  await after(res, "Room renamed.");
}

async function doRoomHidden(b) {
  const res = await post("api/mapedit/room/hidden", {map_id: S.map.map_id, room: Number(b.dataset.room),
                                                     hidden: b.dataset.hidden === "true"});
  await after(res, "Room visibility sent.");
}

// One Save of the Rooms table: every changed room of that column in one write.
async function doSaveColumn(b) {
  const col = COLS.find(c => c.key === b.dataset.col), edits = col ? S.roomEdits[col.key] || {} : {};
  const ids = rooms().map(r => r.id).filter(id => id in edits);
  if (!col || !ids.length) {
    refuse("Nothing changed in this column.");
    return;
  }
  const name = id => (rooms().find(r => r.id === id) || {}).name;
  const done = col.head + " saved for " + ids.length + (ids.length === 1 ? " room." : " rooms.");
  let res;
  if (col.key === "name") {
    res = await post("api/mapedit/room/rename", {map_id: S.map.map_id, rooms: ids.map(id => ({room: id, name: edits[id]}))});
  } else if (col.key === "type") {
    res = await post("api/mapedit/room/type", {map_id: S.map.map_id, rooms: ids.map(id => ({room: id, type: Number(edits[id])}))});
  } else if (col.key === "shown") {
    const hidden = rooms().filter(r => (r.id in edits ? !edits[r.id] : r.hidden)).map(r => r.id);
    res = await post("api/mapedit/room/hidden", {map_id: S.map.map_id, hidden_rooms: hidden});
  } else if (col.key === "order") {
    // visible rooms by position; on a tie the room given that number now goes first; no number: after the others
    const pos = r => {
      const v = r.id in edits ? edits[r.id] : cellValue(col, r);
      return v === "" ? Infinity : Number(v);
    };
    const order = rooms().filter(r => !r.hidden).map((r, i) => [pos(r), r.id in edits ? 0 : 1, i, r.id])
      .sort((x, y) => x[0] - y[0] || x[1] - y[1] || x[2] - y[2]).map(x => x[3]);
    res = await post("api/rooms/order", {order});
  } else if (col.group === "clean") {
    const items = ids.map(id => ({room: id, [col.key]: Number(edits[id])}));
    if (items.some(i => !Number.isInteger(i[col.key]) || (col.key === "wetness" && (i.wetness < 1 || i.wetness > 32)))) {
      refuse("Water takes a whole number from 1 to 32.");
      return;
    }
    res = await post("api/rooms/settings", {rooms: items});
  } else {
    // floor: the material (sent with the wood direction the table shows) or the wood direction alone
    const pick = (key, id) => S.roomEdits[key] && id in S.roomEdits[key] ? S.roomEdits[key][id] : roomLive(id)[key];
    const material = id => Number(pick("material", id));
    const direction = id => {
      const d = pick("direction", id);
      return d === undefined || d === null || d === "" ? 0 : Number(d);
    };
    const notWood = ids.filter(id => material(id) !== 1);
    if (col.key === "direction" && notWood.length) {
      refuse("Wood direction is only for wood floors: set Floor to Wood first (" + notWood.map(name).join(", ") + ").");
      return;
    }
    const items = ids.map(id => material(id) === 1 ? {room: id, material: 1, direction: direction(id)} : {room: id, material: material(id)});
    res = await post("api/rooms/floor", {rooms: items});
    if (ok(res) && col.key === "material" && S.roomEdits.direction) {
      for (const id of ids) delete S.roomEdits.direction[id];  // sent with the material
    }
  }
  if (ok(res)) delete S.roomEdits[col.key];
  await after(res, done);
}

async function doSelectMap() {
  const res = await post("api/mapedit/map/select", {map_id: int("map-select")});
  await after(res, "Map selected.");
}

async function doRenameMap() {
  const res = await post("api/mapedit/map/rename", {map_id: S.map.map_id, name: $("map-name").value});
  await after(res, "Map renamed.");
}

async function doRotateMap() {
  const res = await post("api/mapedit/map/rotate", {map_id: S.map.map_id, rotation: int("map-rotation")});
  await after(res, "Rotation sent.");
}

async function doUndo() {
  const res = await post("api/mapedit/undo", {});
  await after(res, "Undone.");
}

async function doBackup() {
  if (!S.map || !S.map.map) {
    refuse("No selected map to back up.");
    return;
  }
  say("Backing up: this can take a minute...");
  const res = await post("api/mapvault/backup", {map_id: S.map.map_id});
  await after(res, "Backup stored.");
}

// ---------------------------------------------------------------- shortcuts, cruise, do not disturb

function tickedRooms() {
  const live = S.rooms && S.rooms.rooms ? S.rooms.rooms : [];
  return rooms().filter(r => !r.hidden && $("scu-" + r.id) && $("scu-" + r.id).checked).map(r => {
    const set = live.find(x => x.id === r.id);
    return {room: r.id, suction: int("scs-" + r.id), water: int("scw-" + r.id), times: int("sct-" + r.id),
            clean: int("scc-" + r.id), packed: packed(set), temp: set && set.mop_temp !== null && set.mop_temp !== undefined ? set.mop_temp : 0};
  });
}

async function doShortcutCreate() {
  const tasks = shortcutTasks(tickedRooms());
  if (!tasks || !$("sc-name").value) {
    refuse("Tick at least one room and type a name.");
    return;
  }
  const res = await post("api/shortcuts/create", {name: $("sc-name").value, tasks});
  await after(res, "Shortcut created.", true);
}

async function doShortcutEdit(b) {
  const tasks = shortcutTasks(tickedRooms());
  if (!tasks) {
    refuse("Tick at least one room first.");
    return;
  }
  const res = await post("api/shortcuts/edit", {id: Number(b.dataset.id), tasks});
  await after(res, "Shortcut rooms replaced.", true);
}

async function doShortcutRun(b) {
  const res = await post("api/shortcuts/run", {id: Number(b.dataset.id)});
  await after(res, "Shortcut started.", true);
}

async function doShortcutTasks(b) {
  const id = Number(b.dataset.id), res = await post("api/shortcuts/tasks", {id});
  if (ok(res) && res.data) S.scTasks[id] = res.data.tasks;
  await after(res, "Rooms read.", true);
}

async function doShortcutRename(b) {
  const id = Number(b.dataset.id);
  const res = await post("api/shortcuts/rename", {id, name: $("scn-" + id).value});
  await after(res, "Shortcut renamed.", true);
}

async function doShortcutPin(b) {
  const res = await post("api/shortcuts/pin", {id: Number(b.dataset.id), pin: b.dataset.pin === "true"});
  await after(res, b.dataset.pin === "true" ? "Shortcut pinned." : "Shortcut unpinned.", true);
}

// Class X, ingress only: the name exactly as typed, never filled by the script.
async function doShortcutDelete() {
  if (!$("sc-delete-confirm").value || int("sc-delete-id") === null) {
    refuse("Pick a shortcut and type its name first.");
    return;
  }
  const body = {id: int("sc-delete-id"), confirm: $("sc-delete-confirm").value};
  if ($("sc-delete-ignore").checked) body.ignore_schedules = true;
  const res = await post("api/shortcuts/delete", body);
  $("sc-delete-confirm").value = "";
  await after(res, "Shortcut deleted.", true);
}

async function doTasksReload() {
  await loadTasks();
  renderTasks();
  say("Read again.");
}

async function doCruiseCreate() {
  const time = $("cruise-time").value;
  if (!S.cruisePoints.length || !time) {
    refuse("Click at least one point on the map and pick a time.");
    return;
  }
  const days = DAYS.map((d, i) => i).filter(i => $("cruise-d" + i).checked);
  const res = await post("api/cruise/create", {time, days, enabled: $("cruise-enabled").checked, points: S.cruisePoints});
  if (ok(res)) S.cruisePoints = [];
  renderOverlay();
  await after(res, "Cruise schedule created.", true);
}

async function doCruiseClear() {
  S.cruisePoints = [];
  renderOverlay();
  renderCruise();
}

async function doCruisePointRemove(b) {
  S.cruisePoints.splice(Number(b.dataset.n), 1);
  renderOverlay();
  renderCruise();
}

async function doCruiseEnable(b) {
  const res = await post("api/cruise/enable", {id: Number(b.dataset.id), enabled: b.dataset.enabled === "true"});
  await after(res, "Cruise schedule changed.", true);
}

async function doCruiseDelete(b) {
  const res = await post("api/cruise/delete", {id: Number(b.dataset.id)});
  await after(res, "Cruise schedule deleted.", true);
}

async function doDndAdd() {
  const start = $("dnd-start").value, end = $("dnd-end").value;
  if (!start || !end) {
    refuse("Pick a start and an end time.");
    return;
  }
  const res = await post("api/settings/dnd", {op: "add", start, end});
  await after(res, "Period added.", true);
}

async function doDndEnable(b) {
  const res = await post("api/settings/dnd", {op: "edit", id: Number(b.dataset.id), enabled: b.dataset.enabled === "true"});
  await after(res, "Period changed.", true);
}

async function doDndDelete(b) {
  const res = await post("api/settings/dnd", {op: "delete", id: Number(b.dataset.id)});
  await after(res, "Period deleted.", true);
}

// ---------------------------------------------------------------- multi-floor maps (6.7)

function showMultiFloor() {
  const s = S.mf;
  $("mf-state").textContent = !s ? "State not read." : (s.on === null ? "State unknown" : s.on ? "On" : "Off") +
    (s.maps === null ? "." : ", " + s.maps + " saved map" + (s.maps === 1 ? "." : "s."));
}

function showSavedMaps() {
  const pick = $("map-pick");
  if (!pick) return;
  pick.textContent = "";
  for (const m of (S.map && S.map.maps) || []) {
    const o = document.createElement("option");
    o.value = String(m.map_id);
    o.textContent = m.name + (m.selected ? " (selected)" : "");
    pick.appendChild(o);
  }
}

async function doSelectMap() {
  if (!$("map-pick").options.length) showSavedMaps();
  const id = parseInt($("map-pick").value, 10);
  if (!Number.isInteger(id)) {
    refuse("No saved map to select.");
    return;
  }
  await after(await post("api/mapedit/select", {map_id: id}), "Map selected.");
}

async function doMultiFloorRead() {
  const res = await get("api/mapedit/multi_floor");
  S.mf = ok(res) && res.data ? res.data : null;
  showMultiFloor();
  showSavedMaps();
  say(S.mf ? "Multi-floor state read." : "Not read: " + why(res));
}

// Ingress route with a ticket, but no typed name: the add-on takes exactly {"on": bool} and refuses "off" unless
// exactly one map is saved.
async function doMultiFloorOn() {
  await after(await post("api/mapedit/x/multi_floor", {on: true}), "Multi-floor maps turned on.");
  await doMultiFloorRead();
}

async function doMultiFloorOff() {
  await after(await post("api/mapedit/x/multi_floor", {on: false}), "Multi-floor maps turned off.");
  await doMultiFloorRead();
}

// ---------------------------------------------------------------- destructive edits

// Class X preflight reads the newest live map frame: ask the robot for one and wait up to 10 s for it to land.
// A refusal or a missing route is not an error here: the add-on's own checks decide, and their text is shown.
async function freshFrame() {
  const before = S.map ? S.map.live_frame_id : null;
  const res = await post("api/map/request", {});
  if (res.status !== 200) return;
  for (let i = 0; i < 10; i++) {
    await new Promise(r => setTimeout(r, 1000));
    const m = await get("api/map");
    if (m.status === 200 && m.data && m.data.live_frame_id !== null && m.data.live_frame_id !== before) return;
  }
}

async function xSend(path, body, confirmId, done) {
  if (!$(confirmId).value) {
    refuse("Type the name first.");
    return;
  }
  say("Asking the robot for a fresh map, then sending...");
  await freshFrame();
  const res = await post(path, {...body, confirm: $(confirmId).value});
  $(confirmId).value = "";
  await after(res, done || "Done.");
}

async function doMerge() {
  const ticked = rooms().filter(r => $("xm-" + r.id) && $("xm-" + r.id).checked).map(r => r.id);
  const list = mergeRooms(int("x-merge-a"), ticked);
  if (list.length < 2 || list.length > 20) {
    refuse("Tick 1 to 19 rooms besides the first room.");
    return;
  }
  const body = {map_id: S.map.map_id, rooms: list};
  if ($("x-merge-nobackup").checked) body.no_backup = true;
  await xSend("api/mapedit/x/merge", body, "x-merge-confirm");
}

async function doSplit() {
  if (!S.splitLine) {
    refuse("Draw the split line first (shape \"Split line\").");
    return;
  }
  const body = {map_id: S.map.map_id, room: int("x-split-room"), line: S.splitLine};
  if ($("x-split-nobackup").checked) body.no_backup = true;
  await xSend("api/mapedit/x/split", body, "x-split-confirm");
}

async function doDelete() {
  await xSend("api/mapedit/x/delete", {map_id: S.map.map_id}, "x-delete-confirm");
}

async function doTemp() {
  const action = $("x-temp-action").value, body = {action};
  if (action === "replace") body.map_id = S.map.map_id;
  await xSend("api/mapedit/x/temp", body, "x-temp-confirm");
}

async function doRestore() {
  await xSend("api/mapedit/x/restore", {map_id: S.map.map_id, name: $("x-restore-name").value}, "x-restore-confirm");
}

async function doMapping() {
  await xSend("api/mapedit/x/mapping", {mode: $("x-mapping-mode").value}, "x-mapping-confirm",
    "Mapping started: the robot leaves the dock and maps the home.");
}

// ---------------------------------------------------------------- wiring

const CLICKS = {
  "reload": refresh, "zones-send": doSendZones, "zones-discard": doDiscardZones, "shape-add": doAddShape,
  "thresholds-send": doSendThresholds, "curtains-send": doSendCurtains, "low-send": doSendLowLying,
  "carpets-send": doSendCarpets, "furn-send": doSendFurniture, "furn-discard": doFurnDiscard,
  "wall-minus": () => doWallStep(-100), "wall-plus": () => doWallStep(100), "wall-send": doSendWall, "wall-reset": doResetWalls,
  "rooms-read": doReadRooms, "sc-reload": doTasksReload, "sc-create": doShortcutCreate, "sc-delete": doShortcutDelete,
  "cruise-reload": doTasksReload, "cruise-create": doCruiseCreate, "cruise-clear": doCruiseClear,
  "dnd-reload": doTasksReload, "dnd-add": doDndAdd, "mf-read": doMultiFloorRead, "map-select": doSelectMap, "mf-on": doMultiFloorOn,
  "mf-off": doMultiFloorOff,
  "undo": doUndo, "backup": doBackup, "map-select-btn": doSelectMap, "map-rename-btn": doRenameMap,
  "map-rotate-btn": doRotateMap, "x-merge": doMerge, "x-split": doSplit, "x-delete": doDelete, "x-temp": doTemp,
  "x-restore": doRestore, "x-mapping": doMapping,
};
const ROW_ACTIONS = {
  "rename-room": doRenameRoom, "room-hidden": doRoomHidden, "col-save": doSaveColumn, "remove-zone": doRemoveZone,
  "carpet-remove": doCarpetRemove, "carpet-drop": doCarpetDrop, "carpet-cleanset": doCarpetCleanset,
  "furn-nudge": doFurnNudge, "furn-rotate": doFurnRotate, "furn-remove": doFurnRemove,
  "sc-tasks": doShortcutTasks, "sc-run": doShortcutRun, "sc-rename": doShortcutRename, "sc-pin": doShortcutPin, "sc-edit": doShortcutEdit,
  "cruise-enable": doCruiseEnable, "cruise-delete": doCruiseDelete, "cruise-point-remove": doCruisePointRemove,
  "dnd-enable": doDndEnable, "dnd-delete": doDndDelete,
  "furn-send-row": doSendFurniture, "pick-close": doPickClose, "pick-merge": doPickMerge,
};
const INPUTS = {
  "draw-mode": onMode, "x-merge-a": renderHints, "x-split-room": renderHints, "x-temp-action": renderHints,
  "sc-delete-id": renderShortcutHint, "wall-pick": onWallPick, "wall-pos": renderOverlay,
  "show-robot": renderOverlay, "furn-unknown": onUnknown, "rooms-table": onRoomCell,
};
const POINTER = {
  "pointerdown": onDown, "pointermove": onMove, "pointerup": onUp, "pointercancel": onCancel,
};

// One action at a time: a second click while one runs is refused, with a note. The pressed button shows a spinner
// while the action runs (after BUSY_AFTER, so local-only actions do not flicker), then a tick or a cross; the
// section's status line holds the result text.
async function run(fn, arg, btn) {
  if (S.busy) {
    $("status").textContent = "Still working on the previous action; press again when it is done.";
    return;
  }
  S.busy = true;
  S.outcome = null;
  S.actBtn = btn || null;
  S.actSec = btn ? btn.closest("section") : null;
  S.verBefore = S.map ? S.map.version : null;
  document.body.setAttribute("aria-busy", "true");
  const slow = btn ? setTimeout(() => busyOn(btn), BUSY_AFTER) : null;
  try {
    await fn(arg);
  } finally {
    clearTimeout(slow);
    S.busy = false;
    document.body.removeAttribute("aria-busy");
    if (btn) settle(btn, S.outcome);
    S.actBtn = null;
    S.actSec = null;
  }
}

function busyOn(btn) {
  btn.dataset.was = btn.disabled ? "1" : "0";
  btn.disabled = true;
  btn.classList.add("busy");
  btn.setAttribute("aria-busy", "true");
  if (S.actSec) secStatus(S.actSec).textContent = "Working...";
}

function settle(btn, outcome) {
  btn.classList.remove("busy");
  btn.removeAttribute("aria-busy");
  if (btn.dataset.was !== undefined) {
    btn.disabled = btn.dataset.was === "1";
    delete btn.dataset.was;
  }
  const b = btn.isConnected ? btn : twin(btn);
  if (!b || outcome === null) return;
  const cls = outcome ? "ok" : "bad";
  b.classList.remove("ok", "bad");
  b.classList.add(cls);
  setTimeout(() => b.classList.remove(cls), FLASH_MS);
}

// The button a re-render put in place of a list button (same action and data), or null.
function twin(btn) {
  if (!btn.dataset.act) return null;
  const want = JSON.stringify({...btn.dataset});
  for (const b of document.querySelectorAll("button[data-act]")) {
    if (JSON.stringify({...b.dataset}) === want) return b;
  }
  return null;
}

function wire() {
  for (const [id, fn] of Object.entries(CLICKS)) $(id).addEventListener("click", e => run(fn, undefined, e.currentTarget));
  document.addEventListener("click", e => {
    const b = e.target.closest("button[data-act]");
    if (b && ROW_ACTIONS[b.dataset.act]) run(ROW_ACTIONS[b.dataset.act], b, b);
  });
  for (const [id, fn] of Object.entries(INPUTS)) $(id).addEventListener("change", fn);
  $("rooms-table").addEventListener("input", onRoomCell);  // the Save counts follow typing, not only leaving a cell
  for (const [ev, fn] of Object.entries(POINTER)) $("overlay").addEventListener(ev, fn);
}

async function load() {
  wire();
  await Promise.all([refresh(), loadTasks()]);
  renderTasks();
}

if (typeof document !== "undefined") document.addEventListener("DOMContentLoaded", load);
