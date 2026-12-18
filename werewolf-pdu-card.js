/*
 * Werewolf Mini Rack PDU - Home Assistant card + dashboard
 * ------------------------------------------------------------------
 *  card:      type: custom:werewolf-pdu-card     (Add card > search "Werewolf")
 *  dashboard: strategy: { type: custom:werewolf-pdu }
 *
 * Finds Werewolf PDUs by device (manufacturer "Werewolf"), so no entity IDs are needed and
 * Home Assistant's naming (areas, renames) doesn't matter. Entities are matched by the ending
 * of their entity ID (…_outlet_1, …_outlet_1_power, …), which ESPHome derives from the
 * entity names in the PDU firmware - keep those names stable.
 *
 * No build step: one plain JS module. MIT licence.
 */
const WW_VERSION = "0.1.4";
const WW_RATING_A = 8;          // board rating (keep in sync with BOARD_RATING_A in the firmware)
const WW_WARN_A = 6.4;          // "high load" alert level
const WW_OUTLETS = [1, 2, 3, 4, 5, 6];

// ---------------------------------------------------------------- helpers
function wwIsPdu(dev) {
  if (!dev) return false;
  const m = (dev.manufacturer || "").toLowerCase(), mo = (dev.model || "").toLowerCase();
  return m.includes("werewolf") && (mo.includes("pdu") || mo.includes("rack"));
}
function wwPdus(hass) {
  return Object.values(hass.devices || {}).filter(wwIsPdu);
}
// All entity IDs belonging to a device.
function wwDeviceEntities(hass, deviceId) {
  return Object.values(hass.entities || {}).filter((e) => e.device_id === deviceId).map((e) => e.entity_id);
}
// Find the entity of `domain` whose ID ends with `_<suffix>`.
function wwFind(ids, domain, suffix) {
  return ids.find((id) => id.startsWith(domain + ".") && id.endsWith("_" + suffix));
}
function wwEntities(hass, deviceId) {
  const ids = wwDeviceEntities(hass, deviceId);
  const o = {
    totalPower: wwFind(ids, "sensor", "total_power"),
    totalCurrent: wwFind(ids, "sensor", "total_current"),
    energyToday: wwFind(ids, "sensor", "energy_today"),
    voltage: wwFind(ids, "sensor", "line_voltage"),
    mains: wwFind(ids, "binary_sensor", "mains_present"),
    alert: wwFind(ids, "event", "alert"),
    lastAlert: wwFind(ids, "sensor", "last_alert"),
    allOn: wwFind(ids, "button", "all_outlets_on"),
    allOff: wwFind(ids, "button", "all_outlets_off"),
    watchdog: wwFind(ids, "switch", "watchdog"),
    outlets: {},
  };
  for (const n of WW_OUTLETS) {
    o.outlets[n] = {
      sw: wwFind(ids, "switch", `outlet_${n}`),
      power: wwFind(ids, "sensor", `outlet_${n}_power`),
      current: wwFind(ids, "sensor", `outlet_${n}_current`),
      energy: wwFind(ids, "sensor", `outlet_${n}_energy`),
      name: wwFind(ids, "text", `outlet_${n}_name`),
      lock: wwFind(ids, "switch", `outlet_${n}_lock`),
      fault: wwFind(ids, "binary_sensor", `outlet_${n}_relay_fault`),
      restart: wwFind(ids, "button", `outlet_${n}_restart`),
    };
  }
  return o;
}
const wwState = (hass, id) => (id && hass.states[id] ? hass.states[id].state : undefined);
// Outlet label: the name typed on the PDU wins; else a name the user gave the outlet switch in
// Home Assistant (entity settings); else "Outlet N". Returns { label, custom }.
function wwLabel(hass, o, n) {
  const dflt = `Outlet ${n}`;
  const nm = (wwState(hass, o.name) || "").trim();
  if (nm && nm !== "unknown" && nm !== "unavailable") return { label: nm, custom: true };
  const e = o.sw && hass.entities ? hass.entities[o.sw] : null;
  const ha = e && e.name ? String(e.name).trim() : "";
  if (ha && ha.toLowerCase() !== dflt.toLowerCase()) return { label: ha, custom: true };
  return { label: dflt, custom: false };
}
const wwNum = (hass, id) => { const v = parseFloat(wwState(hass, id)); return isNaN(v) ? null : v; };
const wwEsc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
function wwMoreInfo(el, entityId) {
  el.dispatchEvent(new CustomEvent("hass-more-info", { bubbles: true, composed: true, detail: { entityId } }));
}

// ---------------------------------------------------------------- the card
class WerewolfPduCard extends HTMLElement {
  static getConfigElement() { return document.createElement("werewolf-pdu-card-editor"); }
  static getStubConfig(hass) {
    const d = hass ? wwPdus(hass)[0] : null;
    return d ? { device_id: d.id } : {};
  }
  setConfig(config) {
    this._config = Object.assign({ layout: "full", show_load: true, show_power: true, show_restart: false, show_rename: true, outlets: WW_OUTLETS }, config || {});
    this._config.outlets = (this._config.outlets || WW_OUTLETS).map((x) => parseInt(x, 10)).filter((x) => WW_OUTLETS.includes(x));
    if (!this.shadowRoot) this.attachShadow({ mode: "open" });
    this._sig = null; this._entsFor = null;          // config changed: force a fresh lookup + redraw
    if (this._hass) this.hass = this._hass; else this._render();
  }
  set hass(hass) {
    this._hass = hass;
    // Home Assistant calls this on EVERY state change in the house: only redraw when one of
    // this PDU's entities (or the device list / config) changed, so taps aren't swallowed.
    const dev = this._device();
    if (dev && (this._entsFor !== dev.id || this._entsSrc !== hass.entities)) {
      this._E = wwEntities(hass, dev.id); this._entsFor = dev.id; this._entsSrc = hass.entities;
    }
    const sig = (dev ? dev.id + (dev.name_by_user || dev.name || "") : "none") + "|" + this._watched().map((id) => {
      const st = hass.states[id]; return st ? st.state : "-";
    }).join("|") + "|" + (this._E ? WW_OUTLETS.map((n) => {   // HA-side renames of the outlet switches
      const e = hass.entities && this._E.outlets[n].sw ? hass.entities[this._E.outlets[n].sw] : null;
      return e && e.name ? e.name : "";
    }).join("|") : "");
    if (sig === this._sig) return;
    if (this._editing) return;                       // typing a new name: redraw when done
    this._sig = sig;
    this._render();
  }
  _watched() {
    const E = this._E; if (!E) return [];
    const ids = [E.totalPower, E.totalCurrent, E.mains];
    for (const n of WW_OUTLETS) { const o = E.outlets[n]; ids.push(o.sw, o.power, o.name, o.lock, o.fault); }
    return ids.filter(Boolean);
  }
  getCardSize() { return this._config && this._config.layout === "compact" ? 3 : 6; }
  getGridOptions() { return { columns: 12, min_columns: 6, rows: "auto" }; }

  _device() {
    const h = this._hass; if (!h) return null;
    if (this._config.device_id && h.devices && h.devices[this._config.device_id]) return h.devices[this._config.device_id];
    return wwPdus(h)[0] || null;
  }

  _render() {
    if (!this.shadowRoot || !this._config) return;
    const h = this._hass;
    if (!h) { this.shadowRoot.innerHTML = ""; return; }
    const dev = this._device();
    if (!dev) {
      this.shadowRoot.innerHTML = `<ha-card><div class="msg">No Werewolf PDU found. Add it under Settings &gt; Devices &amp; services &gt; ESPHome.</div></ha-card>${WW_STYLE}`;
      return;
    }
    const E = this._E && this._entsFor === dev.id ? this._E : wwEntities(h, dev.id);
    const c = this._config, compact = c.layout === "compact";
    const title = c.title !== undefined && c.title !== "" ? c.title : (dev.name_by_user || dev.name || "Werewolf PDU");
    const amps = wwNum(h, E.totalCurrent), watts = wwNum(h, E.totalPower);
    const pct = amps === null ? 0 : Math.min(100, (amps / WW_RATING_A) * 100);
    const loadCls = amps === null ? "" : amps >= WW_WARN_A ? "hot" : amps >= 5 ? "warm" : "";
    const mainsOff = wwState(h, E.mains) === "off";

    let tiles = "";
    for (const n of c.outlets) {
      const o = E.outlets[n];
      const st = wwState(h, o.sw);
      const unavailable = !st || st === "unavailable" || st === "unknown";
      const on = st === "on", fault = wwState(h, o.fault) === "on", locked = wwState(h, o.lock) === "on";
      const { label, custom } = wwLabel(h, o, n);
      const p = wwNum(h, o.power);
      if (this._editing === n) {
        const cur = (wwState(h, o.name) || "").trim();
        const val = cur && cur !== "unknown" && cur !== "unavailable" ? cur : (custom ? label : "");
        tiles += `<div class="tile editing" data-n="${n}">
            <input class="ein" maxlength="24" value="${wwEsc(val)}" placeholder="Outlet ${n}" aria-label="Name for outlet ${n}">
            <button class="eb ok" title="Save to the PDU"><ha-icon icon="mdi:check"></ha-icon></button>
            <button class="eb no" title="Cancel"><ha-icon icon="mdi:close"></ha-icon></button></div>`;
        continue;
      }
      const canRename = c.show_rename && !compact && o.name && !unavailable;
      const cls = unavailable ? "na" : fault ? "fault" : on ? "on" : "off";
      tiles += `<button class="tile ${cls}" data-n="${n}" title="${wwEsc(label)}: tap to switch, hold for details">
          <span class="led"></span>
          <span class="tx"><span class="nm">${locked ? `<ha-icon class="lk" icon="mdi:lock"></ha-icon>` : ""}${wwEsc(label)}${canRename ? `<span class="ed" title="Rename (saved on the PDU)"><ha-icon icon="mdi:pencil"></ha-icon></span>` : ""}</span>
            ${compact ? "" : `<span class="sub">${custom ? `Outlet ${n} · ` : ""}${unavailable ? "unavailable" : fault ? "relay fault" : on ? "on" : "off"}${locked ? " · locked" : ""}</span>`}</span>
          ${c.show_power ? `<span class="w">${p === null ? "–" : p.toFixed(p >= 100 ? 0 : 1)}<small> W</small></span>` : ""}
        </button>`;
    }
    let restarts = "";
    if (c.show_restart) {
      for (const n of c.outlets) {
        const o = E.outlets[n]; if (!o.restart) continue;
        const { label } = wwLabel(h, o, n);
        restarts += `<button class="rb" data-r="${n}"><ha-icon icon="mdi:restart"></ha-icon>${wwEsc(label)}</button>`;
      }
      restarts = restarts ? `<details class="rs" ${this._rsOpen ? "open" : ""}><summary>Restart an outlet (power-cycle)</summary>
          <div class="rg">${restarts}</div></details>` : "";
    }
    this.shadowRoot.innerHTML = `<ha-card>
        <div class="hd"><span class="t">${wwEsc(title)}</span>
          ${watts !== null ? `<span class="tot">${watts.toFixed(0)} W</span>` : ""}</div>
        ${mainsOff ? `<div class="warn">No mains voltage detected</div>` : ""}
        ${c.show_load ? `<div class="load ${loadCls}" title="Total load ${amps === null ? "–" : amps.toFixed(2)} A of ${WW_RATING_A} A">
            <div class="lt"><span>Total load</span><span>${amps === null ? "–" : amps.toFixed(1)} A of ${WW_RATING_A} A</span></div>
            <div class="track"><i style="width:${pct.toFixed(1)}%"></i></div></div>` : ""}
        <div class="grid ${compact ? "compact" : ""}">${tiles}</div>
        ${restarts}
      </ha-card>${WW_STYLE}`;
    const det = this.shadowRoot.querySelector("details.rs");
    if (det) det.addEventListener("toggle", () => { this._rsOpen = det.open; });
    this.shadowRoot.querySelectorAll(".rb").forEach((b) => {
      b.addEventListener("click", () => {
        const n = +b.dataset.r, o = E.outlets[n];
        if (o.restart && confirm(`Restart ${b.textContent.trim()}? Power goes off for a few seconds, then comes back on.`))
          h.callService("button", "press", { entity_id: o.restart });
      });
    });

    const ed = this.shadowRoot.querySelector(".tile.editing");
    if (ed) {
      const n = +ed.dataset.n, o = E.outlets[n], inp = ed.querySelector(".ein");
      const done = () => { this._editing = null; this._sig = null; this.hass = this._hass; };
      const save = () => {
        const v = inp.value.trim().slice(0, 24);
        if (o.name) h.callService("text", "set_value", { entity_id: o.name, value: v });
        done();
      };
      ed.querySelector(".ok").addEventListener("click", save);
      ed.querySelector(".no").addEventListener("click", done);
      inp.addEventListener("keydown", (ev) => { if (ev.key === "Enter") save(); else if (ev.key === "Escape") done(); });
      setTimeout(() => { inp.focus(); inp.select(); }, 0);
    }

    this.shadowRoot.querySelectorAll(".tile:not(.editing)").forEach((b) => {
      const n = +b.dataset.n, o = E.outlets[n];
      let timer = null, held = false;
      const onPencil = (ev) => !!(ev.target.closest && ev.target.closest(".ed"));
      const start = (ev) => { if (onPencil(ev)) return; held = false; timer = setTimeout(() => { held = true; if (o.sw) wwMoreInfo(this, o.sw); }, 500); };
      const end = () => { clearTimeout(timer); };
      b.addEventListener("pointerdown", start);
      b.addEventListener("pointerup", end);
      b.addEventListener("pointerleave", end);
      b.addEventListener("click", (ev) => {
        if (onPencil(ev)) { this._editing = n; this._render(); return; }
        if (held || !o.sw) return;
        h.callService("switch", "toggle", { entity_id: o.sw });
      });
      b.addEventListener("contextmenu", (ev) => { ev.preventDefault(); if (o.sw) wwMoreInfo(this, o.sw); });
    });
  }
}

const WW_STYLE = `<style>
  ha-card { padding: 16px; }
  .msg { color: var(--secondary-text-color); }
  .hd { display: flex; align-items: baseline; justify-content: space-between; margin-bottom: 10px; }
  .t { font-size: 18px; font-weight: 600; color: var(--primary-text-color); }
  .tot { font-size: 18px; font-weight: 600; color: var(--primary-text-color); }
  .warn { background: var(--error-color, #db4437); color: #fff; border-radius: 8px; padding: 6px 10px; font-size: 13px; margin-bottom: 10px; }
  .load { margin-bottom: 12px; }
  .load .lt { display: flex; justify-content: space-between; font-size: 12px; color: var(--secondary-text-color); margin-bottom: 4px; }
  .load .track { height: 8px; border-radius: 4px; background: var(--divider-color, rgba(127,127,127,.25)); overflow: hidden; }
  .load .track i { display: block; height: 100%; background: var(--success-color, #43a047); border-radius: 4px; transition: width .4s; }
  .load.warm .track i { background: var(--warning-color, #ffa600); }
  .load.hot .track i { background: var(--error-color, #db4437); }
  .grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
  .grid.compact { grid-template-columns: repeat(3, minmax(0, 1fr)); }
  .tile { position: relative; display: flex; align-items: center; gap: 10px; text-align: left; cursor: pointer;
          border: 1px solid var(--divider-color, rgba(127,127,127,.25)); border-radius: 12px; padding: 10px 12px;
          background: var(--card-background-color, transparent); color: var(--primary-text-color); font: inherit;
          -webkit-tap-highlight-color: transparent; transition: border-color .2s, background .2s; }
  .tile:hover { border-color: var(--primary-color); }
  .led { flex: none; width: 12px; height: 12px; border-radius: 50%; background: #2f63ff; box-shadow: 0 0 6px rgba(47,99,255,.6); opacity: .55; }
  .tile.on .led { background: #2ecc40; box-shadow: 0 0 8px rgba(46,204,64,.8); opacity: 1; }
  .tile.fault .led { background: #ff3b30; box-shadow: 0 0 8px rgba(255,59,48,.8); opacity: 1; animation: ww-blink 1s steps(2) infinite; }
  .tile.na { opacity: .5; } .tile.na .led { background: #888; box-shadow: none; }
  .tile.on { background: color-mix(in srgb, #2ecc40 8%, var(--card-background-color, transparent)); }
  .tx { flex: 1; min-width: 0; display: flex; flex-direction: column; }
  .nm { font-weight: 600; font-size: 14px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .sub { font-size: 12px; color: var(--secondary-text-color); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .w { font-weight: 600; font-size: 15px; white-space: nowrap; } .w small { font-weight: 400; color: var(--secondary-text-color); }
  .lk { --mdc-icon-size: 14px; color: var(--secondary-text-color); margin-right: 3px; vertical-align: -1px; }
  .compact .tile { padding: 8px; gap: 6px; } .compact .nm { font-size: 13px; } .compact .w { font-size: 13px; }
  .rs { margin-top: 12px; border-top: 1px solid var(--divider-color, rgba(127,127,127,.25)); padding-top: 8px; }
  .rs summary { cursor: pointer; font-size: 14px; color: var(--secondary-text-color); padding: 4px 0; }
  .rg { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 6px; margin-top: 8px; }
  .rb { display: flex; align-items: center; gap: 6px; cursor: pointer; font: inherit; font-size: 13px; text-align: left;
        border: 1px solid var(--divider-color, rgba(127,127,127,.25)); border-radius: 10px; padding: 7px 10px;
        background: transparent; color: var(--primary-text-color); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .rb:hover { border-color: var(--primary-color); } .rb ha-icon { --mdc-icon-size: 16px; color: var(--secondary-text-color); }
  .ed { display: inline-flex; margin-left: 4px; opacity: .45; cursor: pointer; vertical-align: -2px; }
  .ed ha-icon { --mdc-icon-size: 14px; } .ed:hover { opacity: 1; color: var(--primary-color); }
  .tile.editing { cursor: default; gap: 6px; padding: 7px 8px; border-color: var(--primary-color); }
  .ein { flex: 1; min-width: 0; font: inherit; font-size: 14px; padding: 6px 8px; border-radius: 8px;
         border: 1px solid var(--divider-color, rgba(127,127,127,.4)); background: var(--card-background-color, #fff); color: var(--primary-text-color); }
  .eb { flex: none; display: inline-flex; align-items: center; justify-content: center; width: 30px; height: 30px; cursor: pointer;
        border: 1px solid var(--divider-color, rgba(127,127,127,.25)); border-radius: 8px; background: transparent; color: var(--primary-text-color); }
  .eb.ok { color: var(--success-color, #43a047); } .eb ha-icon { --mdc-icon-size: 18px; }
  @keyframes ww-blink { 50% { opacity: .2; } }
</style>`;

// ---------------------------------------------------------------- visual editor
class WerewolfPduCardEditor extends HTMLElement {
  setConfig(config) { this._config = config || {}; this._render(); }
  set hass(hass) { this._hass = hass; this._render(); }
  _render() {
    if (!this._hass || !this._config) return;
    if (!this._form) {
      this._form = document.createElement("ha-form");
      this._form.computeLabel = (s) => ({
        device_id: "PDU", title: "Title (empty = device name)", layout: "Layout",
        outlets: "Outlets to show", show_load: "Show total load bar", show_power: "Show watts per outlet",
        show_restart: "Show restart buttons (collapsible)", show_rename: "Allow renaming outlets (pencil icon, saved on the PDU)",
      }[s.name] || s.name);
      this._form.addEventListener("value-changed", (ev) => {
        const cfg = Object.assign({}, this._config, ev.detail.value);
        if (Array.isArray(cfg.outlets)) cfg.outlets = cfg.outlets.map((x) => parseInt(x, 10)).sort();
        this._config = cfg;
        this.dispatchEvent(new CustomEvent("config-changed", { detail: { config: cfg }, bubbles: true, composed: true }));
      });
      this.appendChild(this._form);
    }
    this._form.hass = this._hass;
    this._form.schema = [
      { name: "device_id", selector: { device: { filter: { integration: "esphome" } } } },
      { name: "title", selector: { text: {} } },
      { name: "layout", selector: { select: { mode: "dropdown", options: [
        { value: "full", label: "Full (2 columns, details)" }, { value: "compact", label: "Compact (3 columns)" }] } } },
      { name: "outlets", selector: { select: { multiple: true, options: WW_OUTLETS.map((n) => ({ value: String(n), label: `Outlet ${n}` })) } } },
      { name: "show_load", selector: { boolean: {} } },
      { name: "show_power", selector: { boolean: {} } },
      { name: "show_restart", selector: { boolean: {} } },
      { name: "show_rename", selector: { boolean: {} } },
    ];
    const d = Object.assign({ layout: "full", show_load: true, show_power: true, show_restart: false, show_rename: true }, this._config);
    d.outlets = (d.outlets || WW_OUTLETS).map(String);
    this._form.data = d;
  }
}

// ---------------------------------------------------------------- dashboard strategy
// strategy: { type: custom:werewolf-pdu }  -> one section-based view per PDU
class WerewolfPduDashboardStrategy extends HTMLElement {
  static async generate(config, hass) {
    const pdus = wwPdus(hass);
    if (!pdus.length) {
      return { title: "Werewolf PDU", views: [{ title: "Werewolf PDU", cards: [
        { type: "markdown", content: "No Werewolf PDU found. Add it under **Settings > Devices & services > ESPHome**." }] }] };
    }
    const views = pdus.map((dev) => {
      const E = wwEntities(hass, dev.id);
      const name = dev.name_by_user || dev.name || "Werewolf PDU";
      const outlets = WW_OUTLETS.map((n) => E.outlets[n]);
      const power = outlets.map((o, i) => o.power && { entity: o.power, name: wwLabel(hass, o, i + 1).label }).filter(Boolean);
      const energy = outlets.map((o, i) => o.energy && { entity: o.energy, name: wwLabel(hass, o, i + 1).label }).filter(Boolean);
      const controls = [
        E.allOn && { entity: E.allOn, name: "All outlets on" },
        E.allOff && { entity: E.allOff, name: "All outlets off" },
        E.watchdog && { entity: E.watchdog, name: "Watchdog" },
      ].filter(Boolean);
      const sections = [
        { type: "grid", cards: [
          { type: "heading", heading: name, icon: "mdi:server-network" },
          { type: "custom:werewolf-pdu-card", device_id: dev.id, title: "Outlets", show_restart: true, grid_options: { columns: 12 } },
          controls.length && { type: "entities", title: "Controls", state_color: true, entities: controls, grid_options: { columns: 12 } },
        ].filter(Boolean) },
        { type: "grid", cards: [
          { type: "heading", heading: "Load", icon: "mdi:gauge" },
          E.totalCurrent && { type: "gauge", entity: E.totalCurrent, name: "Total load", min: 0, max: WW_RATING_A, needle: true,
            severity: { green: 0, yellow: 5, red: WW_WARN_A }, grid_options: { columns: 12 } },
          E.totalPower && { type: "tile", entity: E.totalPower, name: "Total power" },
          E.voltage && { type: "tile", entity: E.voltage, name: "Line voltage" },
          E.energyToday && { type: "tile", entity: E.energyToday, name: "Energy today" },
          E.mains && { type: "tile", entity: E.mains, name: "Mains" },
          E.lastAlert && { type: "tile", entity: E.lastAlert, name: "Last alert", grid_options: { columns: 12 } },
        ].filter(Boolean) },
        { type: "grid", cards: [
          { type: "heading", heading: "History", icon: "mdi:chart-line" },
          power.length && { type: "history-graph", title: "Power per outlet (6 h)", hours_to_show: 6, entities: power },
          energy.length && { type: "statistics-graph", title: "Energy per outlet (daily)", chart_type: "bar", period: "day",
            days_to_show: 7, stat_types: ["change"], entities: energy },
        ].filter(Boolean) },
      ];
      return { title: name, path: "pdu-" + dev.id.slice(0, 8), icon: "mdi:power-socket-us", type: "sections", max_columns: 3, sections };
    });
    return { title: "Werewolf PDU", views };
  }
}

// ---------------------------------------------------------------- register
if (!customElements.get("werewolf-pdu-card")) customElements.define("werewolf-pdu-card", WerewolfPduCard);
if (!customElements.get("werewolf-pdu-card-editor")) customElements.define("werewolf-pdu-card-editor", WerewolfPduCardEditor);
if (!customElements.get("ll-strategy-dashboard-werewolf-pdu")) customElements.define("ll-strategy-dashboard-werewolf-pdu", WerewolfPduDashboardStrategy);
window.customCards = window.customCards || [];
if (!window.customCards.some((c) => c.type === "werewolf-pdu-card")) {
  window.customCards.push({ type: "werewolf-pdu-card", name: "Werewolf PDU",
    description: "Outlets of a Werewolf Mini Rack PDU with their names, live watts and total load. Tap to switch.",
    preview: true, documentationURL: "https://werewolf.us/" });
}
console.info(`%c WEREWOLF-PDU-CARD %c ${WW_VERSION} `, "background:#0f0f0f;color:#ff8200;font-weight:700", "background:#ff8200;color:#0f0f0f");
