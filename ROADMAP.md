# P&ID Designer — Master Upgrade Plan

*Audit of the code as of commit `67977a6` (Dec 2026) and a complete plan for what to build next.*

---

## 0. Where the product stands

P&ID Designer is already far ahead of most P&ID tools on **breadth**. In one offline file it has drawing, 29 live checks
with fixes, Tidy-up layout, AI drawing and editing, a HAZOP-style review, live simulation, multi-sheet projects, process
calculations, a full document package, DEXPI, DXF, glTF, version diff with revision clouds, and a 3D walkthrough.

What it lacks is **depth in the places a real EPC or owner-operator project depends on**. These are the five biggest gaps:

| # | Gap | Why it matters |
|---|---|---|
| 1 | **No piping-class (spec) database** | On a real P&ID the class drives valve types, ratings, materials, spec breaks and the MTO. Today the class is only text inside the line number, plus a *Spec Break* symbol. |
| 2 | **No safety-instrumented-system layer** | There is no Cause & Effect matrix, SIF/SIL register, LOPA, alarm/trip schedule or ISA-5.2 logic diagram. Every process-safety review asks for these. |
| 3 | **No review and approval workflow** | There are no comments or markups pinned to items, no reviewer sign-off, no transmittals and no MOC package. Revisions exist, but nothing controls who approved them. |
| 4 | **Single user, single browser** | Data lives in IndexedDB for one browser profile. There is no save-to-folder, no installable app (PWA), no shared project and no live co-editing. |
| 5 | **Platform risk** | 77,000 lines of global-namespace scripts. The integration tests described in ARCHITECTURE §16.6 are not in the repo, there are no unit tests for the calculation library and there is no CI. |

Everything below is grouped into 11 pillars (A–K). Section 3 lists the upgrades that existing features need, and section 4
puts everything into a phased order.

**Legend:** Priority **P0** = needed for professional use · **P1** = strong differentiator · **P2** = nice to have.
Effort **S** ≤ 1 week · **M** 2–4 weeks · **L** 1–3 months (one developer).

---

## 1. Gap audit (what exists vs. what is missing)

| Area | Exists today | Missing |
|---|---|---|
| Symbols | ~250 symbols: pumps, compressors, exchangers, vessels, columns, reactors, solids handling, manual and actuated valves, relief devices, regulators, fittings, ISA bubbles with every location style (field, panel, DCS, computer, PLC) | Standard switch between ISA-5.1-2022, ISO 10628-2, ISO 14617 and DIN; SIS bubble and logic symbols; ISA-5.2 logic gates; packaged-unit/skid boundary; heat-tracing and insulation line symbols; spec-break with class labels; analyzer-house and sampling systems; fire and gas detectors; HVAC; electrical one-line elements |
| Data model | Items, pipes, line numbers, `props.proc`, multi-sheet, docs edits | Piping-class DB, tag registry with lifecycle, design conditions per line, discipline ownership, item-level comments, layers |
| Checks | 17 drawing + 10 process + 2 multi-sheet rules | Spec-consistency rules, design-pressure vs. PSV set-pressure rules, SIL rules, standards rules (text height, line weight), user-defined rules |
| Calcs | Line sizing, pump head/NPSH, Cv, PSV orifice (API 520/526), exchanger duty | ASME B31.3 wall thickness, B16.5 P-T rating, pump and system curves, network hydraulics, API 521 relief scenarios, API 2000 breathing, ISO 5167 orifice, thermowell, valve noise, heat tracing, two-phase flow |
| Documents | REG, EDS, IIX, IDS, LD, VL, LL, TIL, HAZ, `.xlsx` | Cause & Effect, SIF list, alarm list, I/O list, MTO/BOM, spec sheets, transmittals, MOC form, PSV list, tie-in sketches, isometrics |
| Workflow | Versions, revisions, clouds, diff, activity log | Comments/markups, reviewer roles, sign-off, transmittals, MOC, as-built redlines, branches and merge |
| Storage | IndexedDB, zip backup, `.pid.json` | Save to a disk folder, PWA install, sync server, real-time co-editing, encryption at rest |
| Interop | DEXPI 1.3 in/out, DXF out, glTF/GLB/OBJ out, image underlay | DXF **import**, Excel **import** (round trip), PCF/IDF isometrics, IFC 4.3, DEXPI 2.0, DCS bulk-config export, vector-PDF P&ID import |
| AI | Words→P&ID, chat edits, review, image→P&ID (Claude), voice, explain, templates | Offline symbol recognition, ghost autocomplete, natural-language query/smart select, PFD→P&ID development, agent mode, server-side key proxy |
| Editor UX | Rich editor, command palette, Tidy | Layers panel, bulk data grid, smart select, alignment guides, format painter, minimap, split view, touch/pen, configurable shortcuts, UI translation |
| Simulation | Linear pressure network, PI loops, interlocks, what-if | Pressure-flow solver from sizes and pump curves, valve characteristics, startup/shutdown scenarios, trainee scoring |
| Quality | Headless scenarios described in docs | Committed tests, unit tests, CI, modules, type checking, worker offloading, performance budget |

---

## 2. The feature plan

### Pillar A — Engineering data backbone (makes the drawing a real database)

| ID | Feature | What exactly | Done when | P | Effort |
|---|---|---|---|---|---|
| A1 | **Piping class database** | `doc.settings.specs[]`: class code, rating (150#/300#/…), material, corrosion allowance, P-T table, valve catalogue per type (gate → `GA-101`, end connection, body material), fittings, branch table. Ship 6 starter classes (CS 150#, CS 300#, SS316 150#, PVC, CS lined, sanitary). Import/export as JSON and Excel. | A class can be selected on a line; valves placed on it automatically get spec-valve codes. | P0 | L |
| A2 | **Automatic spec breaks** | When two connected lines have different classes, a spec-break flag is shown or proposed at the change point, and the Check tab flags missing breaks. | Changing a line's class re-evaluates breaks in one undo step. | P0 | M |
| A3 | **Design conditions per line and item** | Design / operating / test P and T, vacuum, MDMT, insulation code, tracing code and PWHT as structured fields instead of free *Data* text. Migrate existing `Data:` strings. | Line list, EDS and checks read the structured fields. | P0 | M |
| A4 | **Tag registry and naming conventions** | Configurable tag format per company (`{area}-{type}{seq}{suffix}`; KKS; ISA; ISO 14617), area/unit codes, reserved and spare tags, *deleted, never reuse* list, tag lifecycle (planned, designed, installed, decommissioned). | A project-wide registry is the single source for every tag; renumbering respects the reserved list. | P0 | M |
| A5 | **Discipline ownership** | Each attribute belongs to process, piping, instrument, mechanical or electrical. A field can be locked by its owner discipline. | Properties panel shows the owner and lock state. | P2 | S |
| A6 | **Asset hierarchy** | Plant → area → unit → system → equipment → component, with a tree view and filtering by area across sheets. | Reports and 3D can be filtered by area. | P1 | M |
| A7 | **Units of measure per field** | Mixed units (bar g, psig, kPa) with stored SI and display conversion, plus a gauge/absolute flag. | Every calc and document respects per-field units. | P1 | M |

### Pillar B — Standards and drawing quality

| ID | Feature | What exactly | P | Effort |
|---|---|---|---|---|
| B1 | **Symbol standard switch** | One project setting: *ISA-5.1-2022*, *ISO 10628-2*, *DIN/ISO 14617* or *Company*. Each symbol id maps to a shape set per standard, so the same model redraws in another style. | P0 | L |
| B2 | **Title block and border templates** | Visual title block designer (fields bound to project metadata, logos, revision table layout), saved as company templates, multiple clients per installation. | P0 | M |
| B3 | **Drawing standards profile** | Text heights (2.5 / 3.5 / 5 mm), line weights per line type, fonts, tag position rules, arrow styles. A *CAD standards check* reports deviations. | P1 | M |
| B4 | **Layers** | User layers plus automatic discipline layers (process, utility, instrument, annotation, revision, underlay) with visibility, lock, print on/off and colour. They map 1:1 to DXF layers. | P0 | M |
| B5 | **Legend sheet generator** | Generates the project symbol and abbreviation legend sheets (the *P&ID 000* sheets) from the symbols and line types actually used. | P1 | S |
| B6 | **Missing symbol families** | SIS bubble, ISA-5.2 logic gates (AND/OR/NOT/timers/latches), fire & gas detectors, skid/package boundary, heat-traced and jacketed line styles, insulation symbols, analyzer shelters, sample coolers, eyewash/safety shower, hydrant/monitor, HVAC dampers, electrical MCC interfaces. | P1 | M |
| B7 | **Notes library** | Standard notes ("slope 1:100", "no pockets", "locked open", "CSO/CSC", "min. straight run 10D") as reusable, numbered note tags linked to the items they describe. | P1 | S |

### Pillar C — Safety and control (process-safety layer)

| ID | Feature | What exactly | P | Effort |
|---|---|---|---|---|
| C1 | **Cause & Effect matrix** | Generated from interlocks and trips on the drawing (initiators × final elements), editable, with an `.xlsx` export. Editing the matrix can add signal links on the drawing. | P0 | L |
| C2 | **SIF / SIL register** | Each trip loop becomes a SIF with initiators, logic solver, final elements, voting (1oo2, 2oo3), target SIL and proof-test interval. Includes a simple PFDavg calculation (IEC 61511 simplified equations). | P0 | L |
| C3 | **LOPA worksheet** | Linked to HAZOP rows: initiating event frequency, IPLs taken from the drawing (BPCS, PSV, check valve, SIF), mitigated frequency vs. target, and the SIL requirement fed into C2. | P1 | M |
| C4 | **Alarm & trip schedule** | Every alarm and trip with set point, priority, operator action and response time (ISA-18.2 style). Includes a rationalisation helper. | P0 | M |
| C5 | **ISA-5.2 logic diagram sheets** | Binary logic sheets generated from C1/C2 using the B6 gates, linked to the P&ID tags. | P1 | L |
| C6 | **Relief scenario analysis** | API 521 scenarios per protected item (fire wetted area, blocked outlet, CV failure, tube rupture, thermal expansion), the governing case selected automatically, feeding the PSV sizing that exists today. | P0 | L |
| C7 | **Overpressure consistency checks** | New Check rules: PSV set pressure ≤ MAWP, MAWP ≥ max upstream shut-off head, PSV inlet loss ≤ 3 %, built-up back pressure ≤ 10 %, every isolatable item protected, CSO/CSC on PSV isolation valves. | P0 | M |
| C8 | **Flare / relief load summary** | Totals per relief header and scenario, with a flare header list. | P2 | M |
| C9 | **Isolation / LOTO planner** | Select an item to see the valves that isolate it (already traced by the simulation network), plus vents and drains. Exports an isolation certificate. | P1 | M |

### Pillar D — Engineering calculations

| ID | Calc | Standard | P | Effort |
|---|---|---|---|---|
| D1 | Pipe wall thickness and schedule check | ASME B31.3 §304.1 | P0 | S |
| D2 | Flange P-T rating check | ASME B16.5 / EN 1092-1 | P0 | S |
| D3 | **Pump curves and system curve** | Vendor curve input, operating point, BEP %, min-flow recirculation check | P0 | M |
| D4 | **Steady-state network hydraulics** | Newton-Raphson pressure–flow solve over the whole network using real sizes, fittings K and pump curves. Replaces the linear model in the simulator too (see J1). | P1 | L |
| D5 | Orifice plate sizing | ISO 5167 | P1 | S |
| D6 | Thermowell wake frequency | ASME PTC 19.3 TW-2016 | P1 | S |
| D7 | Control valve noise | IEC 60534-8-3 / 8-4 | P2 | M |
| D8 | Tank breathing / PVRV sizing | API 2000 | P1 | S |
| D9 | Heat tracing and insulation thickness | IEEE 515 / heat-loss balance | P2 | M |
| D10 | Two-phase line sizing | Lockhart-Martinelli / homogeneous | P2 | M |
| D11 | Calc dossier with sign-off | Each calc is stored as a revisioned, signed calculation sheet | P1 | M |

Every calculation needs golden test cases from published worked examples (see K3) before release.

### Pillar E — Deliverables

| ID | Deliverable | Notes | P | Effort |
|---|---|---|---|---|
| E1 | **MTO / BOM** | Valves and fittings counted per spec, size and rating (needs A1), with line lengths from 3D | P0 | M |
| E2 | **I/O list** | AI/AO/DI/DO per instrument, system (DCS/SIS/PLC), cabinet and channel assignment | P0 | M |
| E3 | Cause & Effect, SIF list, alarm list | From C1, C2 and C4 | P0 | — |
| E4 | **Transmittals** | Selected documents and revisions, recipients, purpose (IFR/IFA/IFC), cover sheet and zip of PDFs | P1 | S |
| E5 | PSV list / relief device datasheets | From C6 | P1 | S |
| E6 | **Vector PDF export** | Real PDF writer (text selectable, layers as Optional Content Groups, bookmarks per sheet) instead of the browser print dialog | P0 | M |
| E7 | **Pipe isometrics** | PCF export from the 3D model, plus a simple built-in iso view with dimensions and BOM | P2 | L |
| E8 | Tie-in sketches | Auto sketch per tie-in point (existing / new, spec, isolation) | P2 | M |
| E9 | Commissioning / loop-check sheets | Per loop, from the instrument index | P2 | S |

### Pillar F — Collaboration and lifecycle

| ID | Feature | What exactly | P | Effort |
|---|---|---|---|---|
| F1 | **Comments and markups** | Pin a comment to an item, a line or an area. Threads, @-mentions, resolve. Redline pen/cloud markup layer that never changes the model. | P0 | M |
| F2 | **Review and approval workflow** | Roles (designer, checker, approver, client), a status per sheet (WIP → IFR → IFA → IFC → As-built), sign-off with name and time stamp written into the title block, and a lock on IFC sheets. | P0 | M |
| F3 | **MOC package** | A change request bundles diff, clouds, HAZOP delta, affected documents and approvals. | P1 | M |
| F4 | **As-built redline mode** | Field markups captured on a tablet, then accepted or rejected into the model. | P2 | M |
| F5 | **Branches** | "Option A / Option B" design branches from a version, compared with the existing diff and merged item by item. | P1 | L |
| F6 | **Save to disk folder** | File System Access API: the project is a real `.pid.json` in a chosen folder (works with OneDrive/SharePoint/Git). Falls back to download/upload. | P0 | S |
| F7 | **PWA** | Manifest and service worker: install as an app, offline by design, file-handler for `.pid.json`. | P0 | S |
| F8 | **Shared projects (optional server)** | Small self-hostable sync server (Node + SQLite/Postgres), auth, project ACLs and history on the server. The offline-first local mode stays the default. | P1 | L |
| F9 | **Real-time co-editing** | CRDT (Yjs) document model, live cursors, per-item soft locks. Depends on F8 and K1. | P2 | L |
| F10 | Encryption at rest | Optional pass-phrase encryption of IndexedDB projects and backups (WebCrypto AES-GCM). | P2 | S |

### Pillar G — Interoperability

| ID | Feature | P | Effort |
|---|---|---|---|
| G1 | **Excel round trip**: export line list / instrument index / equipment list, edit in Excel, import back as a reviewed change set (diff preview, one undo step) | P0 | M |
| G2 | **DXF import**: lines, polylines, blocks, attributes to native items (block-name mapping table), otherwise as a vector underlay | P1 | L |
| G3 | DEXPI conformance: run the official DEXPI test files in CI; add DEXPI 2.0 when published as stable | P1 | M |
| G4 | PCF / IDF export for isometric tools | P2 | M |
| G5 | IFC 4.3 export of the 3D plant (IfcPipeSegment, IfcValve, IfcPump …) | P2 | M |
| G6 | DCS / PLC bulk-config export (CSV templates for common DCS platforms), from E2 | P1 | S |
| G7 | Vector PDF P&ID import: read vector paths and text from PDF and rebuild native items (rule-based, then AI-assisted) | P1 | L |
| G8 | Public JSON schema and a small plugin/scripting API (`PID.api`) so users can add rules, reports and symbols | P1 | M |

### Pillar H — AI upgrades

| ID | Feature | What exactly | P | Effort |
|---|---|---|---|---|
| H1 | **Ghost autocomplete** | While drawing, suggest the next item in grey (after a pump: check valve + block valve + PI). Tab accepts. Rule-based first, with optional Claude. | P1 | M |
| H2 | **Natural-language query and smart select** | "select all CS lines above 150 °C", "which control valves fail open?" Offline parser to a filter expression, with Claude for free wording. | P0 | M |
| H3 | **PFD → P&ID development** | Start from a block/PFD-level drawing and apply company "P&ID-ification" rules: isolation, drains, vents, PI/TI points, spec breaks, utility connections. Preview as an edit card. | P1 | L |
| H4 | **Offline image recognition** | A small on-device symbol and text detector (ONNX/WebGPU, no key needed) for scanned P&IDs. Claude remains the high-accuracy option. | P2 | L |
| H5 | **Agent mode** | Claude works through multi-step tasks with tool use ("add duty/standby to every pump and fix all Check warnings"), with each step previewed and one undo step overall. | P1 | M |
| H6 | AI SIL/LOPA assistant | Proposes IPLs and SIL targets from HAZOP rows, clearly labelled as advisory. | P2 | M |
| H7 | **Key safety** | Optional proxy endpoint (the F8 server) so organisations never store keys in browsers; per-project spend cap; redaction preview of what is sent. | P1 | S |
| H8 | Model update | Keep the model list current, using the same model ids everywhere and a single config table. | P0 | S |

### Pillar I — Editor and UX

| ID | Feature | P | Effort |
|---|---|---|---|
| I1 | **Bulk data grid**: spreadsheet view of every item/line with in-place multi-edit, fill-down, paste from Excel | P0 | M |
| I2 | Layers panel (UI for B4) | P0 | S |
| I3 | **Smart guides and alignment snapping** (centre/edge alignment to nearby items, equal spacing hints) | P1 | M |
| I4 | **Auto-router v2**: avoid symbols and labels, minimise crossings and bends, reroute on move (A*-on-grid with costs) | P1 | L |
| I5 | Format painter (copy line type, size, spec, style) | P2 | S |
| I6 | Minimap and split view (two sheets side by side, follow an off-page link in the second pane) | P2 | M |
| I7 | Touch and pen support (pinch-zoom, long-press menu, pen markup for F1/F4) | P1 | M |
| I8 | Configurable shortcuts and a keyboard-only drawing mode | P2 | S |
| I9 | **UI translation** (i18n framework; first Hindi, Gujarati, Marathi, German, Spanish; voice already supports them) | P1 | M |
| I10 | Accessibility audit to WCAG 2.2 AA (focus rings, contrast, screen-reader names on panels) | P1 | M |
| I11 | Project templates gallery by industry (pharma, water, oil & gas, chemicals, food) with specs, title block and rules pre-set | P1 | S |
| I12 | Onboarding: interactive tutorial project with checklist | P2 | S |

### Pillar J — Simulation upgrade

| ID | Feature | P | Effort |
|---|---|---|---|
| J1 | Pressure-flow solver (shared with D4): pipe sizes, fittings, pump curves, valve Cv and characteristic (linear / equal % / quick-open) | P1 | L |
| J2 | Scenario recorder: record and replay startup/shutdown procedures, and turn them into a written operating procedure | P1 | M |
| J3 | Operator-training mode: instructor injects failures, trainee is scored on response time and actions | P2 | M |
| J4 | Energy balance in vessels (heating/cooling ramps from duty) and simple vapour–liquid flash | P2 | L |
| J5 | Export network and streams to an open simulator format (e.g. DWSIM) | P2 | M |

### Pillar K — Platform and engineering quality (do first; everything depends on it)

| ID | Work | What exactly | P | Effort |
|---|---|---|---|---|
| K1 | **ES modules and build-free bundling** | Move from globals on `PID.*` to ES modules (still runs from `file://` through a one-file build step that emits today's layout). Split the >2,000-line files (`editor.js`, `view3d.js`, `designer.js`, `autodraw.js`). | P0 | L |
| K2 | **Type checking** | JSDoc types plus `tsc --checkJs` in CI, starting with `model.js`, `core.js` and `procdata-lib.js`. | P0 | M |
| K3 | **Unit tests** | Calculation library golden cases (Crane TP-410, API 520 examples, Perry's); geometry; DEXPI/DXF round trips; migrations of every old schema. | P0 | M |
| K4 | **Commit the e2e suite** | The headless scenarios described in ARCHITECTURE §16.6 into `tests/e2e` (Playwright), run on every PR. | P0 | M |
| K5 | **CI** | GitHub Actions: lint, type check, unit, e2e, bundle size and performance budget. | P0 | S |
| K6 | **Performance** | Web Worker for Check, process data and simulation ticks; viewport culling in the renderer; target 3,000 items at 60 fps pan and a check under 300 ms. | P1 | M |
| K7 | **Schema versioning** | Explicit `schema: 2` with a numbered migration chain and fixtures for each version. | P0 | S |
| K8 | Storage health | Quota warnings, a backup reminder ("last backup 14 days ago"), corruption recovery from the last good version. | P0 | S |
| K9 | Security hardening | Content-Security-Policy meta, sanitise all imported SVG/DEXPI/DXF text, no `innerHTML` with file data, dependency check of `vendor/`. | P0 | S |
| K10 | Error telemetry (opt-in, local) | A local error log in the History tab plus a "copy diagnostic report" button. Nothing is sent automatically. | P1 | S |

---

## 3. Upgrades needed to existing features

| Existing feature | Upgrade needed |
|---|---|
| **Line numbers** | Build them from structured fields (A3) and the class DB (A1). Today the class is only parsed from text. |
| **Check tab (29 rules)** | Add spec, overpressure (C7), SIL and standards rules. Add user-defined rules (G8). Move to a worker (K6). Severity can be configured per project. |
| **Process calcs** | Add wall thickness, rating, pump curves and the network solver (D1–D4). Add golden tests (K3). Signed calc sheets (D11). |
| **Simulation** | Replace the linear pressure network with the solver (J1). Pump ratings from structured fields, not `Data:` text. |
| **Documents** | Add C&E, SIF, alarm, I/O, MTO and transmittal documents. Use the real vector PDF writer (E6). Sign-off fields wired to F2. |
| **HAZOP** | Link to LOPA (C3) and SIF (C2). Track action items with owner, due date and close-out. |
| **Revisions** | Approvals with real sign-off (F2). Transmittal on issue (E4). IFC lock. |
| **Version diff** | Branch compare and merge (F5). Diff for documents and specs, not only sheets. |
| **DXF** | Add import (G2). Layers follow the B4 layer model. Optional AutoCAD 2000+ DXF (LWPOLYLINE, true colour). |
| **DEXPI** | Conformance tests (G3). Map spec, design conditions and SIF data once they exist. |
| **3D** | Pipe routing honours class and size (wall thickness, flanges at spec breaks). Isometrics/PCF (E7, G4). IFC (G5). |
| **AI drawing** | Respect company tag format (A4), specs (A1) and project templates (I11). Agent mode (H5). Ghost autocomplete (H1). |
| **Component Designer** | Per-standard shape variants (B1). Logic-gate and SIS presets. Sharing a company library through the F8 server. |
| **Storage / backup** | Save to folder (F6), PWA (F7), quota and backup reminders (K8), optional encryption (F10). |
| **Assistant key handling** | Proxy option (H7). Spend cap. Show exactly what will be sent before the first request. |
| **Print** | Vector PDF (E6) with layers and bookmarks. Today it depends on the browser print dialog. |
| **Reports** | Become editable through the bulk grid (I1) and round-trip with Excel (G1). |

---

## 4. Roadmap (phased, with dependencies)

```
Phase 0  Foundation        K3 K4 K5 K7 K8 K9  F6 F7  H8            (≈ 6–8 weeks)
Phase 1  Engineering core  A1 A2 A3 A4  B4/I2 B2  D1 D2 D3  I1 G1   (≈ 3 months)
Phase 2  Safety & docs     C1 C2 C4 C6 C7  E1 E2 E4 E6  B5 B6 B7   (≈ 3 months)
Phase 3  Collaboration     F1 F2 F3  H2 H5 H7  I3 I9 I11  K1 K2 K6 (≈ 3 months)
Phase 4  Differentiators   D4/J1 C3 C5 C9  B1 B3  H1 H3  I4 I7  G2 G3 G6 G7 G8  F5 F8 (≈ 4–6 months)
Phase 5  Long tail         D5–D11 E5 E7–E9 F4 F9 F10 G4 G5 H4 H6 I5 I6 I8 I10 I12 J2–J5 A5–A7 C8
```

**Critical dependencies**
- A1 (specs) comes before A2, E1, D1, D2, the spec Check rules and 3D flanges.
- A3 (structured design conditions) comes before C6, C7, D1, D2 and J1.
- C1, C2 and C4 come before C3, C5, E2 and E3.
- F8 (server) comes before F9, H7 (proxy) and the shared component library.
- K3, K4 and K5 come before any large refactor (K1) or solver change (D4/J1).
- B4 (layers) comes before the I2 panel, the DXF layer mapping and the F1 markup layer.

**Phase 0 status (21 Dec 2026):** done — K3 (calc golden tests, which found and fixed a fluid-matching bug), K4 (browser
tests from `file://` and http), K5 (GitHub Actions), K7 (numbered migration chain, newer-schema warning), K8 (storage
status, full-storage warning, backup reminder), K9 (Content-Security-Policy, hostile-import test), F6 (Save to file), F7
(installable app, offline), H8 (one model list, Claude Fable 5.2 added). Added 24 Dec: K8's recovery
from the last good version, with corruption tests. Still open from Phase 0: a Safari run of the browser tests.

**Phase 1 status (21 Dec 2026), first slice — piping classes:** A1 partly done: project classes in
`doc.settings.specs`, six starter classes (CS 150#/300#, SS316 150#/300#, PVC-U, hygienic; no lined-steel class yet),
P–T limits, valve codes per type, class manager with JSON import/export. Not yet: Excel import, fittings and branch
tables, writing valve codes onto the valves. A2 partly done: Check flags missing spec breaks at valves, fittings and
branches; placing the break symbol automatically is still open. A3 partly done: design P, design T and minimum design T
on lines, checked against the class and used by the line list; operating/test/vacuum/insulation/tracing/PWHT fields and
migration of free `Data:` text are still open. D1 done (22 Dec): B31.3 eq. 3a wall check with corrosion allowance and mill
tolerance, per-class allowable stresses (typical, unverified values on the steel starters), panel line and `spec.wall`
rule; thick-wall (t ≥ D/6) is flagged but not calculated, and above 482 °C is not checked. D2 done (22 Dec) for B16.5 classes 150/300/600 in
groups 1.1, 2.2 and 2.3: class limits (`spec.flange`) and line design conditions against the flange rating. Not yet: other
groups and classes, EN 1092-1, ratings per nozzle. A4 partly done (22 Dec): tag registry
across sheets with CSV, tag format with area code and padding, reserved and never-reuse lists respected by every automatic
numbering and by Renumber. Not yet: lifecycle status, formats for instrument tags, KKS presets, the format in AI-made
drawings, renumbering across sheets. B4 with I2 done (23 Dec): discipline and own layers with show, lock, print and
colour, Layers panel, Properties field, DXF layers. Not yet: layers in DEXPI files, different layer settings per sheet.
B2 done
(24 Dec): title block and border templates with a designer, logos, own fields, revision table layout, a library with
import / export and a template for new projects. Not yet: the library in the project backup, different layouts per sheet
size. A3 done for lines (24 Dec): operating, vacuum, test,
insulation, tracing and PWHT fields, their checks, the line list and the assistant. Not yet: the same fields for equipment
(design P and T are still text there), reading free `Data:` text, tracing drawn along the line, the fields in standard
DEXPI attributes. I1 done (24 Dec): edit table for lines, equipment, valves, instruments and
other symbols on all sheets, with fill, copy and paste. Not yet: choosing and freezing columns, number series when filling
down, find and replace. G1 done (24 Dec): Excel export and import of the
edit table with review and conflicts. Not yet: making new items from Excel, importing lists made elsewhere, CSV. That
completes the first five Phase 1 follow-ups; D3 (pump curves) is still open. F6 extended (24 Dec): several computers can work on
one file in a shared folder, keep all projects in one folder, or exchange copies; changes are merged field by field, and
backups can go on with the shared file. A server (F8) and live cursors (F9) are still open.

**Suggested first five tasks (Phase 0, all independent):**
1. Commit the e2e suite and add GitHub Actions CI (K4 + K5).
2. Golden-value unit tests for `procdata-lib.js` (K3).
3. Save-to-folder plus PWA manifest and service worker (F6 + F7).
4. Explicit schema version and migration fixtures (K7), with storage-health warnings (K8).
5. CSP and import sanitisation audit (K9).

---

## 5. How success is measured

| Goal | Measure |
|---|---|
| Professional-grade data | 100 % of lines have a class from the DB; zero free-text `Data:` design conditions in new projects |
| Safety coverage | Every interlock appears in C&E, every trip loop in the SIF register, every vessel has a governing relief case |
| Quality | Unit tests on all calculations; e2e suite green on every PR; zero console errors at boot |
| Performance | 3,000-item sheet: pan at 60 fps, Check under 300 ms, open under 2 s |
| Interop | DEXPI official test files round-trip; Excel round trip loses no data |
| Usability | A new user draws a 10-equipment P&ID with checks clean in under 30 minutes (tutorial I12) |

---

## 6. Risks and deliberate non-goals

- **Not a replacement for a certified HAZOP, SIL verification or stress analysis.** Keep the *preliminary* labelling on
  every calc and AI output.
- **Offline-first stays the default.** The server (F8) is optional and self-hostable; no feature may require it.
- **No DWG writer.** DWG needs licensed libraries, so DXF stays the CAD path.
- **Refactor risk (K1):** do it only after the test suite (K3–K5) is in place, and module by module.
- **Standards text:** symbol shapes follow the standards; copyrighted standard text and tables are not copied into the
  app. Users enter vendor or company data (P-T tables, spec catalogues) themselves or import them.
