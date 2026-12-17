# mova-card

A Home Assistant dashboard card for this add-on. It shows the robot's status and battery, the station's tanks, detergent, dust bag and antiscalant, consumable wear, rooms, shortcuts and cleaning history, and it has the cleaning controls.

It is one JavaScript file with no dependencies. It uses your Home Assistant theme colours, so it works in light and dark mode. The Rooms tab draws a simple floor plan from the robot's own room outlines, and shows where the robot is during a run.

## Requirements

- The add-on with `discovery_set: all` (the default). The card reads the entities listed in [docs/ENTITIES.md](../docs/ENTITIES.md).
- For the room outlines on the Rooms tab: add-on 0.3.17 or later, which publishes them in the map camera's `floor_plan` attribute. With an older add-on the plan shows each room as a box.
- A browser or the Home Assistant app with container query support (iOS and iPadOS 16 or later, a current Android WebView or desktop browser). The card adapts to its own width, from a 280 px phone screen to a wide desktop: see [Layout on phones and tablets](#layout-on-phones-and-tablets).

## Install

1. Copy `mova-card.js` to `/config/www/mova-card.js` on your Home Assistant. Use the File editor, Studio Code Server or Samba add-on. Create the `www` folder if it doesn't exist.
2. Restart Home Assistant if you created the `www` folder just now; it is only picked up at start.
3. Go to **Settings → Dashboards**, open the **⋮** menu and choose **Resources**. If you don't see Resources, turn on **Advanced mode** in your user profile first.
4. Choose **Add resource**, enter the URL `/local/mova-card.js?v=0.2.2` and choose **JavaScript module**.
5. Create a dashboard, or open an existing one. Add a view and set its type to **Panel (single card)**, so the card gets the whole width. On a phone any view type works: the card fills the screen width there.
6. Add a card, choose **Manual** and paste:

   ```yaml
   type: custom:mova-card
   entity_prefix: mova_v50_ultra
   ```

`entity_prefix` is the part after `vacuum.` in your robot's vacuum entity. Leave it out and the card finds it on its own. The card also has a settings form in the dashboard editor.

### Updating

Copy the new `mova-card.js` over the old one. Then change the `?v=` number in the resource URL (for example to `?v=0.2.3`), so browsers load the new file instead of their cached copy.

## Options

| Option | Default | What it does |
| --- | --- | --- |
| `entity_prefix` | found on its own | The robot's entity prefix, for example `mova_v50_ultra` |
| `default_tab` | `care` | The tab shown first: `care`, `rooms`, `shortcuts` or `history` |
| `history_days` | `7` | How many days the History tab shows |
| `show_cleangenius` | `true` | `false` hides the CleanGenius control |
| `map_rotation` | `0` | Turns the floor plan on the Rooms tab clockwise: `0`, `90`, `180` or `270` |
| `hide_rooms` | none | Room ids to leave off the Rooms tab, for example `6, 7` (or a YAML list). The ids are shown in the add-on's map editor when you click a room |
| `demo` | `false` | Runs the card against a simulated robot. Nothing is sent to the real one |

## Demo mode

Use demo mode to try the card, or a single feature, without the robot.

- **In Home Assistant:** add a second card with `demo: true`. It shows a **Demo** badge. Commands go to the simulated robot, which cleans, returns, washes and dries the mop pads, and charges.
- **Without Home Assistant:** open `demo.html` from this folder in a browser. It runs the same simulated robot and has buttons for dark mode and different widths.

Open **Demo controls** at the bottom of the card to set each part by hand: a scenario (docked, cleaning, paused, returning, washing, drying), errors, battery, every tank and detergent state, the low-water warning, antiscalant and each consumable's percentage. **Floor plan** switches between room outlines, room boxes only (an older add-on) and no geometry (the room buttons). The demo flat is made up.

**Update load** changes a sensor ten times a second and counts updates, DOM writes and list rebuilds. While it runs, the rebuild counter should not move.

`demo.html` takes these URL parameters: `?scenario=cleaning`, `?lowwater=1`, `?controls=1`, `?dark=1`, `?width=1024`, `?tab=rooms`, `?plan=boxes` (or `none`), `?rotation=90`, `?hide=8,9`. Add `?selftest=1` to run a short check of the update path. It prints its result under the card. Add `?layout=1` to check that every tab fits the window, idle and while cleaning: it lists anything that sticks out of the card, text cut off or spilling out of a button, sideways scrolling, and buttons smaller than 32 px. Open it in your browser's device mode, or in a narrow window, to check a phone size.

## What the card shows

| Area | Content | Entities |
| --- | --- | --- |
| Header | State, battery and charging; detail line; problem banner with **Clear warning**; a cog that opens the robot's device page and a map icon that opens the add-on's map editor (see below) | `vacuum`, `sensor.*_state`, `*_battery_level`, `binary_sensor.*_charging_state`, `binary_sensor.*_problem`, `sensor.*_error` |
| Station | Dirty water, clean water, detergent (with the Tank B and Fluid C dosing settings), dust bag, antiscalant; where the robot is and what the base is doing; Wash mops, Dry mops, Empty bin, Dry dust bag | `sensor.*_{dirty,clean}_water_tank_status`, `*_detergent_status`, `*_dust_bag_status`, `*_antiscalant`, `*_low_water_warning`, `*_self_wash_base_status`, `*_drying_*`, `select.*_detergent_{b,c}`, `button.*` |
| Care tab | Maintenance summary, station checks, each consumable with percentage, hours left and a reset button (asks in a popup) | `binary_sensor.*_maintenance`, `sensor.*_<part>_left`, `*_time_left`, `button.*_reset_*` |
| Rooms tab | A floor plan of the rooms with their doors and the dock. Tap rooms (or focus one and press Enter), then **Start** cleans only those (`clean_segment`). During a run the robot is a green dot with a heading line, its room has a green outline, and finished rooms get a check mark. Without room geometry the tab shows room buttons instead | `camera.*_map` (attributes `rooms`, `floor_plan`, `vacuum_position`, `charger_position`), `vacuum` attributes |
| Shortcuts tab | Starts a saved shortcut (`start_shortcut`) | `sensor.*_shortcuts` |
| History tab | One row per cleaning run (task type, skipped rooms, mop washes during the run, area, time); mop washing and drying, dust bin emptying, dust bag drying, drainage, part resets; problems and errors with how long they lasted. Filters: All, Cleaning, Station, Problems | `sensor.*_cleaning_history`; Home Assistant's recorder for `sensor.*_self_wash_base_status`, `*_auto_empty_status`, `*_dust_bag_drying_status`, `*_station_drainage_status`, `binary_sensor.*_problem`, `button.*_reset_*` |
| Controls | Start / Pause / Resume, Stop, Home, Locate; mode, CleanGenius, suction, mop humidity | `vacuum`, `select.*_cleaning_mode`, `*_cleangenius`, `*_suction_level`, `*_mop_pad_humidity` |

Tank and dust bag windows show states, not levels: the robot reports states only (the clean and dirty water tanks have no level sensor reading in the robot's data). The antiscalant (and detergent, if your robot reports it) is a real percentage.

Consumables, tiles and buttons appear only when your robot has the entity. The reset buttons are disabled by default in Home Assistant; enable the ones you want under the device's entities. A reset asks for confirmation in a popup. Its Reset button ignores clicks for the first 0.6 seconds, so a double-click can't confirm it.

While CleanGenius is on, the add-on makes mode, suction and humidity unavailable. The card then shows the robot's current values read-only, with "Managed by CleanGenius".

CleanGenius lets the robot choose suction, water and passes per room itself (Routine, or Deep for extra passes). It is optional: with it Off, you set mode, suction and humidity yourself. The add-on only lets you change it while no task is open. A paused or interrupted cleaning counts as open until you press Stop. The note under each control tells you why it is locked.

The History tab reads station steps and problems from Home Assistant's recorder. It asks only when you open the tab, and again a few seconds after one of those entities changes while the tab is open. Entities excluded from the recorder are missing from the timeline. The recorder keeps 10 days by default (`purge_keep_days`).

## Links to the device page and the map editor

The cog at the top right opens the robot's device page in Home Assistant (Settings → Devices), the page you otherwise reach through the vacuum's **⋮** menu and **Device info**. The map icon opens the add-on's map editor. Ctrl-click or a long press opens either one in a new tab.

The map icon needs add-on 0.3.22 or later. The add-on publishes its own page as the device's link (the **Visit** link on the device page), with the slug of the copy you installed, so a fork works too. With an older add-on, the icon works only while the add-on is shown in the sidebar. Otherwise a tap says to update the add-on. On current Home Assistant the icon opens the map editor directly. On a Home Assistant without the `app` panel it opens the add-on's setup page, which links to the map editor.

## Rooms seen in a mirror

A large mirror near the floor looks like an opening to the robot's laser sensor. The robot then maps a room behind it that does not exist, and later finds it can't get there. To clean up the map:

1. In the add-on's map editor (Open Web UI, then the map page), click the phantom area on the map. The bar under the map says what it is.
2. **If it is a room:** choose **Hide room**. The robot keeps the area but no longer offers it as a room, so it disappears from the room list, Home Assistant and this card. It can be shown again or undone under Edits.
3. **If it is only an outline** (a room in the floor plan that isn't in the room list): there is nothing to hide. Leave it out of the card with `hide_rooms`, and draw a virtual wall along the mirror (Zones, shape "Virtual wall") so the robot stops planning a way through it. Add a no-go zone over the area if the robot still tries to go there.
4. **Fix the cause:** cover the lower part of the mirror, about 5 to 15 cm above the floor, with matte tape or frosted film. That is where the laser looks. Only a new mapping removes the phantom area from the map for good. That is a destructive edit (the `map_destructive` option), and a backup of the current map is taken first.

## How it stays light

- The card builds its layout once. On each Home Assistant update it checks only the entities it uses, and updates only the elements bound to entities that changed.
- Each write skips values that are already shown.
- Lists (consumables, rooms, shortcuts, history) are rebuilt only when their entries change, not when a value changes. The map camera's position updates don't rebuild the room list.
- The floor plan is drawn once per map (room ids, names, outlines and the dock). A position update writes one CSS transform on the robot marker, and a CSS transition moves it smoothly. Selection and progress only switch classes.
- The only animation is the robot marker's move (off with "reduce motion"). There are no blur or backdrop filters, and no background timers outside demo mode.

## Layout on phones and tablets

The card follows its own width (CSS container queries), not the screen's, so it also fits a narrow column on a desktop dashboard.

| Card width | Layout |
|---|---|
| over 820 px | Two columns: status and station on the left, the tabs on the right, the controls below. |
| 601 to 820 px (tablet portrait, phone landscape) | One column. The controls put Start with its buttons, the modes and the sliders on rows of their own. |
| 600 px or less (phone portrait) | One column with less padding. Two station tiles per row, Start across the full width with Stop, Home and Locate below it, mode buttons across the full width, one slider per row, tabs across the full width, and consumables and history on two lines each. The tabs show their whole content without an inner scroll bar. |
| 340 px or less (small phones, folded screens) | As above, with the tabs in two rows. |

On touch screens (phones and tablets) buttons are at least 36 px tall and the sliders react on a 32 px strip. With a mouse the desktop sizes stay as they were.

The widgets (`Header`, `Station`, `Side`, `Controls`) are unchanged for this: only the stylesheet rearranges them.
