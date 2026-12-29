# BravoLEDManager_Configs

LED config files for the Honeycomb Bravo Throttle in MSFS, made by pilots for pilots. They are used by the Community tab of Bravo LED Manager. Free for any use (CC0, see LICENSE).

| Folder / file | Content |
|---|---|
| `configs/<aircraft>/` | One config = `<id>.json` (the LEDs) and `<id>.info.json` (aircraft, author, revision) |
| `aircraft-edit.json` | Corrections of the aircraft list by hand |
| `scripts/build_library.py` | Checks the configs and builds `index.json` and `aircraft.json` |
| `service/` | Upload service (Cloudflare Worker) |
| `SETUP.md` | How the library was set up |

Published at https://mskilja.github.io/BravoLEDManager_Configs/

## Rules

- Any number of configs per aircraft. The tool can show only the most downloaded ones.
- Two configs whose LEDs work the same way are not accepted.
- Trim and flap settings are not part of a shared config.

## Correct the aircraft list

Edit `aircraft-edit.json`. The change is published automatically.

```json
{
  "titles": { "asobo_c152/asobo/cessna_c152_aerial_ad": "Cessna 152 Aerial Advertising" },
  "remove": [ "wrong_id" ],
  "sameAircraft": [ ["asobo_c152", "id_of_the_same_aircraft_in_msfs_2020"] ]
}
```
