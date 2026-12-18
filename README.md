# Werewolf PDU Card for Home Assistant

A card and a ready-made dashboard for the Werewolf Mini Rack PDU. They find your PDU by
themselves: no entity IDs to look up or replace.

![Werewolf PDU dashboard in Home Assistant](images/dashboard.png)

- **Card** (`custom:werewolf-pdu-card`): outlets with the names you typed on the PDU, green when on /
  blue when off / red on a relay fault (like the lights on the front), live watts, lock badge and the
  total load bar. Tap an outlet to switch it, hold for details, tap the pencil to rename it (saved on
  the PDU, so its own page shows the name too). Full or compact layout, pick which outlets to
  show, all from the visual card editor.
- **Dashboard** (`strategy: type: custom:werewolf-pdu`): a full page for every Werewolf PDU in the
  house: the card, a load gauge, totals, power history, daily energy per outlet, All on/off,
  watchdog and restart buttons. New PDUs appear automatically. Click **Take control** (three dots,
  top right) to turn it into a normal dashboard you can rearrange.

## Install

**Home Assistant 2026.11+ (Marketplace):** *Settings > Marketplace* > three dots > *Custom repositories* >
paste `https://github.com/tundra-labs/werewolf-pdu-card`, type **Dashboard** > add, then open
**Werewolf PDU Card** > *Install* and reload the browser.

**Home Assistant 2026.10 or older (HACS):** HACS > three dots > *Custom repositories* > same URL, type
**Dashboard** > then search "Werewolf PDU Card" > *Download* > reload the browser.

**Manual (for testing now):**
1. Copy `werewolf-pdu-card.js` to Home Assistant's `config/www/` folder (Samba share or File editor
   add-on). Create `www` if it doesn't exist.
2. Turn on **Advanced mode** in your user profile (click your name, bottom left).
3. *Settings > Dashboards >* three dots (top right) *> Resources > Add resource*:
   URL `/local/werewolf-pdu-card.js`, type **JavaScript module**. Then reload the browser (Ctrl+F5).

## Use

- **Card:** open any dashboard > pencil > *Add card* > search **Werewolf** > choose your PDU.
- **Dashboard:** *Settings > Dashboards > Add dashboard > New dashboard from scratch*, open it >
  pencil > three dots > *Raw configuration editor* > replace everything with:

  ```yaml
  strategy:
    type: custom:werewolf-pdu
  ```

## Card options (YAML)

| Option | Default | |
|---|---|---|
| `device_id` | first Werewolf PDU found | Which PDU (picked in the editor) |
| `title` | device name | Card title |
| `layout` | `full` | `full` (2 columns, details) or `compact` (3 columns) |
| `outlets` | `[1,2,3,4,5,6]` | Which outlets to show, e.g. `[1,2]` for the front outlets only |
| `show_load` | `true` | Total load bar |
| `show_power` | `true` | Watts per outlet |
| `show_restart` | `false` | Collapsible "Restart an outlet" buttons (with confirmation) |

## How it finds things

It looks for devices whose manufacturer is "Werewolf" (firmware 3.5.8+ reports
"Mini Rack PDU by Werewolf"), then matches each entity by the end of its ID (`…_outlet_1`,
`…_outlet_1_power`, `…_outlet_1_name`). If you changed an entity ID by hand, change the ending back.
Every entity is listed in the PDU firmware's `extras/home-assistant/ENTITIES.md`.

MIT licence.
