---
name: premiere
description: "Control Adobe Premiere Pro 2026 through the OpenCode Premiere bridge: read the timeline, select clips, razor, ripple delete, move/trim clips, markers, import, export." 
allowed-tools: Read Bash
---
# Premiere bridge

A Premiere Pro-ban futó **OpenCode** panel egy helyi HTTP hidat nyit. Ezen keresztül a timeline-t olvasni és szerkeszteni lehet. A panelnek nyitva kell lennie a Premiere-ben.

## Kapcsolat

```bash
cat ~/.config/opencode/premiere-bridge.json
# { "port": 47823, "token": "…" }
```

```bash
TOKEN=$(python3 -c "import json;print(json.load(open('$HOME/.config/opencode/premiere-bridge.json'))['token'])")
PORT=$(python3 -c "import json;print(json.load(open('$HOME/.config/opencode/premiere-bridge.json'))['port'])")
BASE="http://127.0.0.1:$PORT"
```

Minden kéréshez kell a token:

```bash
curl -s "$BASE/health" -H "x-oc-token: $TOKEN"
```

## Végpontok

| Módszer | Útvonal | Mit csinál |
|---|---|---|
| GET | `/health` | Él-e a híd |
| GET | `/ops` | Elérhető műveletek listája (ezt olvasd először) |
| GET | `/timeline` | Teljes aktív timeline JSON |
| GET | `/selection` | Kijelölt klipek |
| POST | `/call` | `{"name":"…","args":[…]}` művelet futtatása |
| POST | `/eval` | `{"script":"oc.…"}` nyers JSX (haladó) |

Példa:

```bash
curl -s "$BASE/timeline" -H "x-oc-token: $TOKEN" | python3 -m json.tool | head -60
curl -s -X POST "$BASE/call" -H "x-oc-token: $TOKEN" -H 'content-type: application/json' \
  -d '{"name":"razorAtPlayhead","args":[]}'
```

## Műveletek (args sorrendben)

Olvasás: `timeline`, `project`, `selection`, `playhead`.

Navigálás: `setPlayhead(seconds)`, `step(frames)`.

Kijelölés: `selectClip({track,index,audio})`, `selectByTime(seconds)`.

Vágás: `razorAt(seconds)`, `razorAtPlayhead()`, `rippleDeleteSelected()`, `deleteSelected()`, `moveClip({track,index,bySeconds,audio})`, `trimClip({track,index,inPoint,outPoint,audio})`.

Jelölők: `setInOut(in,out)`, `setWorkArea(in,out)`, `addMarker(seconds,name,comment)`.

Média: `importFiles([paths])`, `insertClip(path,seconds,vTrack,aTrack)`, `overwriteClip(...)`, `exportFrame(seconds,path)`, `exportSequence(out,preset,workAreaType)`, `saveProject()`.

A track index **0-alapú**, a klip index a track `clips` tömbjében szintén 0-alapú (a `/timeline` ezt adja vissza `i` mezőként).

## Munkamenet

1. `GET /timeline` — mindig ezzel kezdd, ne találgass.
2. A felhasználó szándéka szerint válassz műveletet.
3. Vágás előtt mondd el, mit fogsz tenni (melyik klip, melyik másodperc).
4. Végezz **egy** módosítást, majd `GET /timeline`-nal ellenőrizd az eredményt.

## Szabályok

- **Törlés / ripple delete csak kifejezett kérésre.** Ha a felhasználó „nézd meg" vagy „javasolj" szót használ, ne módosíts.
- Módosítás előtt mentsd a projektet, ha sok művelet jön: `saveProject`.
- Ha a híd 401-et ad, a token rossz — olvasd újra a JSON-t.
- Ha 404/„Ismeretlen végpont", a panel régi verziója fut: frissítsd vagy nyisd újra a panelt.
- A híd csak `127.0.0.1`-en figyel; ne oszd meg a tokent.
- Az idő másodpercben értendő (float), nem timecode.
