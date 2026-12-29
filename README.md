# P&ID Designer

A drawing tool for Piping & Instrumentation Diagrams that runs entirely in your web browser. It needs no installation,
no internet connection and no server: open one HTML file and start drawing. Everything below works offline; only the
optional Claude features (reading images, free-form chat) need your own API key.

## What makes it unique

Most P&ID tools stop at the drawing. This one treats the drawing as a live engineering model and builds everything else
from it, in one offline file:

| | What you get | Section |
|---|---|---|
| **Words → P&ID** | Describe a process in plain English (or dictate it, or attach a photo / sketch / PDF) and a laid-out, tagged, connected P&ID is drawn; change it later by chat; get a HAZOP-style design review. | [8](#8-ai-assistant-describe-a-process-get-a-drawing), [19](#19-ai-tools-image--sketch-to-pid-voice-control-templates-explain) |
| **A drawing that checks itself** | 29 live rules (loose ends, missing check valves / relief / isolation, duplicate tags, line sizes, cross-sheet links …) with one-click fixes, and *Tidy up layout* that re-lays the whole sheet as one undo step. | [3](#3-drawing-workflow) |
| **Run the plant** | A live process simulation on the sheet: flowing lines, filling tanks, pumps, control loops with trends, trace up / downstream and *What if this fails?* — without changing the drawing. | [13](#13-live-process-simulation) |
| **Engineering numbers** | Stream data, heat & material balance table, line sizing, pump head / NPSH, control-valve Cv, relief-valve orifice (API 520 / 526), exchanger duty — SI or US. | [15](#15-process-data--engineering-calculations) |
| **The deliverables write themselves** | Equipment and instrument datasheets, instrument index, ISA-style loop sheets, valve / line / tie-in lists, a pre-filled HAZOP worksheet and a document register — editable, printable, real `.xlsx`. | [16](#16-engineering-documents) |
| **A 3D plant you can walk through** | The same plant in 3D, kept in step with the P&ID: walk at eye height, measure, clash check, section cuts, plot plan. | [9](#9-3d-plant-layout), [18](#18-insight-tools-visual-version-diff-revision-clouds-and-3d-walkthrough) |
| **See what changed** | Compare any two versions on the sheet (added / removed / changed) and issue a revision with clouds and delta triangles drawn for you. | [5](#5-history-versions-and-revisions), [18](#18-insight-tools-visual-version-diff-revision-clouds-and-3d-walkthrough) |
| **Real projects** | Multi-sheet projects with off-page connectors that know their partner, a project navigator, cross-sheet reports and one-job PDF of every sheet. | [14](#14-multi-sheet-projects) |
| **Open standards in and out** | DEXPI 1.3 / Proteus XML import and export, AutoCAD DXF with layers and blocks, glTF / GLB / OBJ 3D models, trace underlays of old drawings, one-file backup of everything. | [17](#17-data-exchange-dexpi-dxf-3d-models-trace-underlays-and-backups) |
| **Find anything** | `Ctrl+K` opens the command palette: type a few letters of any of the ~190 commands and press Enter. | [10](#10-keyboard-shortcuts) |

## Contents

1. [Opening the app](#1-opening-the-app)
2. [A tour of the screen](#2-a-tour-of-the-screen)
3. [Drawing workflow](#3-drawing-workflow) — editing, the Check tab, smart placement and *Tidy up layout*
4. [Pipes and line types](#4-pipes-and-line-types)
5. [History, versions and revisions](#5-history-versions-and-revisions)
6. [Component Designer — your own symbols](#6-component-designer--your-own-symbols)
7. [Import, export and backups](#7-import-export-and-backups)
8. [AI Assistant: describe a process, get a drawing](#8-ai-assistant-describe-a-process-get-a-drawing)
9. [3D plant layout](#9-3d-plant-layout)
10. [Keyboard shortcuts and the command palette](#10-keyboard-shortcuts)
11. [Browser support](#11-browser-support)
12. [Where your data is stored, and how to back it up](#12-where-your-data-is-stored-and-how-to-back-it-up)
13. [Live process simulation](#13-live-process-simulation)
14. [Multi-sheet projects](#14-multi-sheet-projects)
15. [Process data & engineering calculations](#15-process-data--engineering-calculations)
16. [Engineering documents](#16-engineering-documents)
17. [Data exchange: DEXPI, DXF, 3D models, trace underlays and backups](#17-data-exchange-dexpi-dxf-3d-models-trace-underlays-and-backups)
18. [Insight tools: version diff, revision clouds, 3D walkthrough](#18-insight-tools-visual-version-diff-revision-clouds-and-3d-walkthrough)
19. [AI tools: image / sketch to P&ID, voice, control templates, explain](#19-ai-tools-image--sketch-to-pid-voice-control-templates-explain)
20. [For developers: tests](#20-for-developers-tests)

---

## 1. Opening the app

1. Keep the folder together: `index.html` plus the `css/`, `js/`, `vendor/` and `icons/` folders (and `sw.js` and
   `manifest.webmanifest` if you serve it from a web server).
2. Double-click `index.html`, or drag it into a browser window. It runs from `file://`; nothing is uploaded anywhere.
3. On the first start a sample project, **Bioreactor R-100 (sample)**, opens with a short welcome guide.
   Close the guide with **Get started**, or press **Take the tour** to be shown round the screen. You can open the guide
   again under **Help ▸ Quick start**, and the tour under **Help ▸ Guided tour**.

Two sample drawings are included. Start new projects from them with **File ▸ New project** (`Alt+N`):

| Sample | What it shows |
|---|---|
| Bioreactor R-100 | Glucose feed pumps P-100/101 with check and gate valves, sterile air with flow control, a steam jacket with temperature control and a steam trap, back-pressure control on the off-gas, pH control with acid and alkaline dosing, level control on the harvest line, stream flags, line numbers, legend, equipment header, revision A |
| Solvent storage tank T001 | ISO-style tank with numbered nozzles, level switches, feed pump P001 with reducers, strainer, relief valve back to the tank, pressure indicator, check valve, off-page connectors, equipment data table |

## 2. A tour of the screen

**Help ▸ Guided tour** shows these areas one by one in the app itself: it rings each part of the screen and explains it.
`→` / `←` go forward and back, `Esc` ends it. It changes nothing in your drawing or your settings.

| Area | What it does |
|---|---|
| Menu bar | **File** (projects, versions, compare, import / export, print), **Edit**, **View** (zoom, panels, trace underlay, 3D, simulation, 3D insight, compare), **Insert** (texts, connectors, control templates), **Sheets** (multi-sheet projects), **Tools** (Assistant, Check, review, AI tools, tidy up, designer), **Process** (calcs, line sizing, stream table, fluids), **Documents** (datasheets, lists, loop sheets, HAZOP) and **Help**. Every command and its shortcut is listed here. |
| Command palette | `Ctrl+K` (or `Ctrl+Shift+P`, **Help ▸ Command palette**): search every command of every feature by a few letters, run it with Enter. |
| Project title (top centre) | Click to rename the project. |
| Save state (top right) | *Saving…* / *Saved*. Every change is saved automatically. |
| Toolbar | Select, Pan, Pipe and line type, Text, Rectangle, Ellipse, Line, Undo/Redo, Rotate, Flip, Delete, Align, Zoom, Grid, Snap, **Assistant**, **Check** (with the issue count), **Simulate**, **Documents**, **Save version**, **Designer**, **Export**. On narrower windows the labels go first (Save version and Designer before the others), then whole groups move into the **⋯** menu. |
| Components panel | Search box (`/`), Lines section, Recent, Templates (control loops and stations), then the library by category. Grid or list view. `Ctrl+B` shows or hides it. |
| Sheet | Drag the background to box-select. Scroll to zoom (pan with the middle mouse button, `Space`+drag or the Pan tool). The **P&ID / 3D / Tour** switch sits above it; sheet tabs sit below it. |
| Right panel | **Properties** of the selection (or of the whole drawing when nothing is selected), **History**, **Versions**, **Assistant**, **Check** and **Calc** (process calculations). `Ctrl+Shift+B` shows or hides it. When the panel is narrow the Assistant, Check and Calc tabs show only their icons (hover for the name). |
| Status bar | Hints for the current tool, cursor position in mm, zoom, selection and item counts. |

Drag the borders between the panels to resize them. **View ▸ Toggle theme** switches between light and dark; the
drawing sheet stays white, like paper.

## 3. Drawing workflow

1. **Set up the sheet.** With nothing selected, use the Properties panel to set the size (A4 to A0, ANSI A to D),
   orientation, title block fields, border, zone markers, legend panel and equipment header.
2. **Place components.** Click a tile in the Components panel, then click on the sheet (the item follows the cursor
   until you click; `Esc` cancels). You can also drag a tile onto the sheet. Tags such as `P-101` and `V-102` are
   assigned automatically, and instrument bubbles get the next loop number.
3. **Connect them.** Point at a component: its ports appear as small circles. Press a port and drag to another port,
   or select the Pipe tool (`L`) and click port by port. See section 4.
4. **Insert in-line items.** Drop a valve, fitting or in-line meter onto an existing pipe. The pipe splits into two
   pipes, both connected to the new item. When you delete it, the pipe heals back into one.
5. **Arrange.** Drag to move. Connected pipes follow and stay orthogonal. Rotate with `R` / `Shift+R`, flip with `X` / `Y`.
   Instrument bubbles always stay upright, and the tag of a valve on a vertical line moves beside the line.
   Arrow keys nudge by one grid step (`Shift`: five steps, `Alt`: one unit). Use the Align and Distribute commands for neat rows.
6. **Annotate.** Edit tags, descriptions, line numbers and symbol options in Properties. Press `F2` to edit a label
   in place. Add text (`T`), notes and an equipment table (**Insert** menu), off-page connectors and stream flags.
7. **Check.** The **Check** tab (`Alt+K`, see *Checking the drawing* below) lists drawing errors with one-click fixes. The **Reports** dialog (File ▸ Reports) lists equipment, lines, instruments and valves. **Edit ▸ Find**
   (`Ctrl+F`) jumps to a tag.

Right-click anything for a context menu with the commands that apply to it.

### Equipment nozzles, headers and ball valves

- **Nozzles** (Properties of a piece of equipment): give each nozzle a size and a flange, add extra nozzles on the outline,
  or put a **header** (manifold) with several flanged branches on one. Lines connect to the branches. Valves and gauges that
  stand on a header move with the equipment.
- The detailed reactor is placed with its nozzle headers as a second undo step: `Ctrl+Z` leaves the bare reactor, and
  *Place without headers* in the library's context menu skips them.
- **Ball valves** have size, class and bore in Properties, with nominal flange and face-to-face dimensions. The certified
  vendor drawing governs.

### Editing details

- **Text items and notes** take several lines: `Enter` adds a line; `Ctrl+Enter` or a click outside finishes;
  `Esc` cancels. Single-line fields (tags, line numbers) finish with `Enter`.
- **Copy and paste** (`Ctrl+C` / `Ctrl+V`) also works between projects and keeps connections inside the copied
  group. `Ctrl+D` duplicates.
- **Locked items** (`Ctrl+L`) cannot be moved or deleted until you unlock them (`Ctrl+Shift+L`).
- **Layers…** (View menu, `Alt+L`) opens the Layers panel. Every item is on a discipline layer by what it is: *Process*,
  *Utility*, *Instruments* or *Annotation*; revision clouds and the trace underlay have a layer too. **Add layer** makes
  your own layers; put items on one with **Layer** in Properties, or choose it under **New items go on**: everything new
  goes there, also templates, stream tables and what the drawing check or an AI edit adds. For each layer:
  - **Eye** hides it. Hidden items cannot be picked, snapped to or found with **Find**, and are left out of print, PDF,
    SVG, PNG and DXF. New lines still keep clear of them.
  - **Lock** stops its items being moved, reshaped or deleted, also by the drawing check, *Tidy up layout* and AI edits.
    Their data can still be edited. Lines on a locked layer still follow equipment that you move, but they are not cut
    for a new valve or joined after one is deleted; the app says so. New items can be drawn on a locked discipline layer,
    but a layer of your own takes none while it is locked or hidden: they go on their discipline layer.
  - **Printer** keeps the layer on the screen but leaves it out of print, PDF, SVG, PNG and DXF.
  - **Colour** applies to items that have no colour of their own.
  - The number selects the layer's items on this sheet. Deleting a layer keeps its items. A copy that you paste into
    another project goes on the layer with the same name there, if there is one.
  Layers apply to every sheet of the project and each change can be undone. Only the trace underlay is different: it
  belongs to one sheet, and showing or hiding it is not an undo step. The legend and the equipment header on the sheet
  explain what is printed, so they leave out layers that are hidden or do not print. Pictures inside the app (sheet
  navigator, version previews, *Tidy up layout*, the assistant) show what the screen shows. Lists, the search of the
  project navigator, calculations, the simulation, the 3D view, and DEXPI and 3D files always use all items. The
  simulation draws nothing over hidden ones, except a trace or a *what if* that you ask for. *Check* reports layers that
  are left out of the output. A drawing that AI makes in place of the current one replaces everything, locked items too;
  undo brings it back.
- **Renumber tags** (Edit menu) renumbers the selection (or the whole drawing) from left to right. It skips numbers the
  tag registry reserves or has retired.
- **Tag registry…** (Edit menu) lists every tag of every sheet with its state (used, duplicate, reserved, retired); search
  it, jump to an item with **Show**, or save it as CSV. It also holds the project's tag rules:
  - **Format** for new equipment and valve tags, for example `{area}-{type}-{seq}{suffix}` with area `10` and 4 digits
    gives `10-P-0101`. Existing tags do not change; *Check* lists the ones that do not follow the format. Instrument tags
    stay function letters + loop number, and drawings made by the AI Assistant still use `P-101` style tags.
  - **Reserved** tags or ranges (`P-110..P-119  future pumps`, or `LOOP-200..LOOP-299` for instrument loops) that
    automatic numbering skips.
  - **Never reuse the tags of deleted items** (off by default) keeps the tag of each deleted item as *retired*. Undoing
    the deletion brings the tag back; **Release** frees a retired tag.

### Checking the drawing ("Check" tab)

The **Check** tab (shield icon, the fifth tab of the right panel) checks the drawing against 38 rules: the 17 P&ID rules
below, 6 piping-class rules (section 15), 2 tag rules (reserved or retired tag in use, tag not in the project format), 1
layer rule (items or revision clouds left out of print and export), 10 process-data rules (line velocity and pressure
drop, missing stream data …, section 15) and 2 multi-sheet rules (off-page connectors linked across sheets, tags unique across sheets, section 14). Open it with the
toolbar **Check** button (its badge shows the number of errors and warnings), **Tools ▸ Check drawing** or `Alt+K`. With
**Live check** on (the default, remembered per browser) the drawing is checked again shortly after every change, undo and load.

| Severity | Rules |
|---|---|
| Error | Loose line ends · unconnected process ports · duplicate tags · line type that does not match the port (e.g. a process line on a signal port) |
| Warning | Lines without a line number · pump without a discharge check valve · pump without suction / discharge isolation valves · vessel without pressure relief or vent · control valve without a signal line · instrument without a loop number · instrument not connected · incomplete control loop · unconnected heat-exchanger side · items outside the frame or on the title block · overlapping symbols · connectors without text |
| Info | Control valve without block valves and a bypass |

* **Click an issue** to select the items and zoom to them (a pulsing ring marks them; lines get a halo). Hovering shows
  the ring without zooming. `↑` / `↓` move through the list, `Enter` zooms.
* **Fix** repairs one issue as one undo step (`Check: …` in the History tab). It is offered only where the fix can be made:
  connect a loose end that lies on a port or line, number a line, renumber a duplicate tag, give an instrument a loop number,
  correct a line type, add a check valve or isolation valves at the pump (each pump of a parallel pair needs its own, before the
  common header), add a PSV on a free top nozzle, draw the signal line from the controller to its valve, add block valves and a
  globe-valve bypass, move items back inside the frame, move overlapping symbols apart, copy connector text from the line.
* **Fix all safe** applies the fixes that only change data (connect, line numbers, tags, loop numbers, line types) in
  **one** undo step. Fixes that change the design (new valves, PSVs, moves) are always one issue at a time.
* The **rules** button (sliders icon) switches rules on or off. The choice is saved with the drawing and can be undone.
* The checker looks at the drawing, not at the process. For a review of the design itself (spare pumps, alarms, relief
  destinations, HAZOP-style what-ifs) press **Review** in the Check panel; see *Design review* in section 8.

### Edit table

**Edit ▸ Edit table…** shows every line, equipment item, valve, instrument and other symbol of all sheets as a table, and
works like a spreadsheet:

* Click a cell and type. *Enter* goes down, *Tab* goes right, *Esc* leaves the cell as it was.
* Select several cells (drag, or Shift with the arrow keys; click a heading for the whole column), type, and press
  **Ctrl+Enter** to put the text in all of them. **Ctrl+D** copies the first selected row down, *Delete* clears.
* **Ctrl+C** and **Ctrl+V** work with Excel. One copied value fills the whole selection.
* Every action is one undo step (Ctrl+Z in the table). A value that cannot be used is marked red and changes nothing; the
  other cells still change. Numbers can have a unit: *150 psig*, *80 °C*.
* *Lines* has one row for each line number: a change goes to all pieces of the line, on every sheet. *50 | 80* means that the
  pieces differ. *Line pieces* lists them one by one.
* Tags that are used twice are red. Hatched cells do not exist for that item; locked items cannot be changed.
* **Show on drawing** closes the table and selects the items.

### Change data in Excel

1. **File ▸ Export ▸ Excel table for editing** (or **Export to Excel** in the edit table) writes a workbook with one sheet
   each for lines, equipment, valves, instruments and other symbols.
2. Change the white cells in Excel and save. You can sort, filter, and move or delete columns. Leave the *Key* column as it
   is: it says which item a row belongs to. Grey cells are for information only.
3. **File ▸ Import ▸ Excel table…** lists every change with the value on the drawing and in Excel. Untick what you do not
   want, then **Apply**: one undo step.

* The workbook remembers the exported values. If somebody changed the same value on the drawing in the meantime, the change
  is marked and not ticked. Values that cannot be used are listed with the reason.
* Rows are never added or deleted on the drawing. Import only takes workbooks made by this export; the lists in
  *Documents* are for reading and printing.

### Line data

Select a line; **Line data** in Properties holds its operating pressure and temperature, lowest design pressure (**Full
vacuum** sets -1.013 barg), test pressure and medium, insulation thickness, heat tracing and heat treatment after welding
(PWHT). Design pressure and temperature are under *Piping class*.

* A line drawn in several pieces needs each value only once: the other pieces show it in grey and use it. Pieces belong
  together when they have the same line number.
* Without a test pressure, the field and the line list show the least one after ASME B31.3 §345 (*min. 15*): 1.5 × design
  for water, corrected for the design temperature when the piping class has allowable stresses, and 1.1 × for air.
* **Check** reports operating conditions outside design, vacuum without a design value, a test that is too low or too high
  (also for class 150 / 300 / 600 flanges), and tracing without insulation or hotter than the design temperature.
* The line list in **Documents** has columns for all of it. The assistant understands *set the design pressure of line
  25-GL-101-S1 to 150 psig*.
* The app does not decide whether a line needs PWHT, and it does not lower the test pressure when the pipe would yield.

### Title block and border templates

**Sheets ▸ Title block templates…**, or *Template* under *Title block* in Properties:

* Choose *Standard*, *ISO style, 180 mm wide*, *Client and contractor* or *Strip along the bottom*, for this sheet or for all
  sheets. **For new projects** makes a template the start of every new drawing.
* **New template…**, **Adapt…** and **Edit** open the designer. Click a cell to set its caption, text, size and alignment, or
  put a logo in it. *Insert a field* adds values such as `{drawingNo}` or `{rev}` that are filled in from the drawing.
  Drag the lines to change widths and heights (whole millimetres). A cell at the end of a row can be several rows high.
* *Own fields* (contract no., client document no., …) appear in Properties and are shared by the sheets of a project.
* The revision table can go above or left of the block, with your own columns. The border can have its own margins (for
  example 20 mm on the left for filing), line width and centring marks.
* Keep one template for each client: **Export** and **Import…** move them to other computers. If a new block covers items,
  you are told how many. DXF files leave logos out (the format has no pictures).

### Clean layouts: smart placement and "Tidy up layout"

Items that the app adds to a drawing for you (Check fixes, assistant edits, review suggestions) look for room instead of
being dropped on top of what is already there:

* **Relief valves, vents, drains and instrument bubbles** go on a free nozzle or a clear spot: the body, its tag and its
  discharge must not touch another symbol (a PSV on an agitated reactor never sits on the agitator motor), a line, a label
  or the title block. A short branch is routed to them. Anything new that still lands on a symbol is moved to the nearest
  clear spot together with what hangs on it.
* **Check valves sit right at the pump discharge**, before any control valve. If a control valve is too close to the pump,
  the valves downstream slide along the line, or the pump steps back where its suction line has the straight run. The
  automatic layout (assistant drawings) leaves enough straight pipe after pumps for check valve, block valve and tee.
* **Bypasses next to a bend** are routed round the bend instead of being refused; block valves are added where they fit
  (the Check tab's *Add block & bypass* uses the same logic).
* **Parallel pumps:** the control valve and the flow loop go on the common header after the pumps join, not on one pump.
* **Long trains** in assistant drawings wrap onto two or more rows so the sheet is filled instead of growing to A1/A0.
* **Line-number labels** place themselves on the part and side of their line where they cover no symbol, valve, tag, text
  or other label, and move again when the drawing changes. A label you drag yourself stays where you put it.

**Tools ▸ Tidy up layout…** (`Alt+Shift+T`) re-draws an existing drawing — hand-drawn, imported or simply messy — with
the automatic layout engine. It keeps what the drawing *says*: equipment tags, descriptions, properties, colours, layers and
drawing scale, line numbers, line properties, stream data and stream numbers, in-line valves and their tags, instrument
loops and their signal lines. Relief valves, vents, drains, motors and other items the layout engine does not know stay
attached to their equipment and move with it; notes, texts and tables stay where they are. The dialog shows the drawing *now* and *tidied* side by side with
counts and a **Layout problems** figure (overlapping symbols, loose lines, items off the sheet) before → after, and an option
to wrap long trains onto several rows. **Tidy up** applies it as **one undo step** (`Ctrl+Z` brings the old layout back).
While an item it would move is locked, or is on a locked layer, it does not start and names the item.

## 4. Pipes and line types

| Line type | Drawn as | Typical use |
|---|---|---|
| Major / Minor Process | Thick / thin solid line | Process piping |
| Utility | Dash-dot | Utility lines |
| Pneumatic Signal | Line with double slashes | Instrument air signals |
| Hydraulic Signal | Line with small "L" marks | Hydraulic signals |
| Electric Signal | Dashed | 4–20 mA and similar |
| Capillary Tube | Line with crosses | Filled systems |
| EM / Sonic Signal | Wave | Guided electromagnetic or sonic signals |
| Software / Data Link | Line with small circles | Bus and software links |
| Mechanical Link | Line with dots | Shafts, mechanical links |
| Instrument / Process Connection | Thin solid | Impulse lines, sensor connections |
| Future Equipment | Long dashes | Planned equipment |

- **Choose the line type** in the toolbar drop-down next to the Pipe tool, or click a line type in the Lines section
  of the Components panel (that also starts the Pipe tool).
- **Draw:** click a port (or anywhere on the sheet), then click intermediate points or go straight to the target
  port. The route is drawn orthogonally with a short straight run out of every port. End on another pipe to make a
  tee. Double-click or press `Enter` to finish a free end; `Esc` cancels.
- **Signal ports:** starting from an instrument bubble or a valve actuator while a process line type is selected
  draws a signal line (the last signal type you used, otherwise Electric). Your process line type is restored
  afterwards.
- **Edit a pipe:** select it to show its handles. Drag a segment to shift it, drag a corner, or drag an end onto
  another port to reconnect it. Double-click a segment to add a bend; double-click a bend to remove it. The
  context menu has **Re-route**, **Straighten** and **Reverse direction**.
- **Line numbers and labels:** set the line number in Properties (the **Build** button composes one from sequence, size,
  spec and insulation). Labels are placed automatically on the longest free stretch; you can fix their position along
  the line. Flow arrows can be set at the start, end, both ends or the middle.
- **Crossings** get a small hop (arc) on the horizontal line. Choose Arc, Gap or None for the whole drawing in the
  drawing Properties.

## 5. History, versions and revisions

| Feature | How it works |
|---|---|
| **Undo / redo** | `Ctrl+Z` / `Ctrl+Y` (or `Ctrl+Shift+Z`). Every completed action is one step (up to 300 per session). The **History** tab lists the steps; click one to jump back or forward to it. |
| **Autosave** | Every change is saved to the browser storage within about a second. There is no "Save" button to forget. |
| **Project activity** | The History tab also keeps a permanent, searchable log: edits, versions, revisions, restores, imports, exports and component changes, with time stamps. It survives reloads and can be exported. |
| **Versions** | `Ctrl+S` (or **Save version**) saves a named snapshot with an optional note. Automatic versions are added every 10 minutes while you edit (hide them with *Show auto-saves*). In the **Versions** tab you can preview a version, **compare** it with the current drawing (added, removed and modified items are highlighted side by side) and **restore** it. A restore is undoable, and the state before it is kept as an automatic version. |
| **Revisions** | **File ▸ Issue revision** adds a row to the title-block revision table (rev letter, date, description, by / checked / approved), sets the title-block revision and saves a version flagged with that revision. |

## 6. Component Designer — your own symbols

Open it with **Designer** in the toolbar, **Tools ▸ Component designer** (`Ctrl+Shift+D`), or **+ ▸ New component**
in the Components panel.

1. Start from a blank box, a preset shape or a copy of any library symbol. SVG drawings and images can be imported too.
2. Draw with Line `L`, Polyline `P`, Rectangle `R`, Ellipse `E`, Circle `C`, Arc `A`, Polygon `G` and Text `T`.
   Select with `V`. Snap, grid size, undo/redo and zoom are in its own toolbar.
3. Add **ports** with the Port tool `O`: click on the outline. The direction follows the nearest edge, and offsets
   snap to the 10-unit grid so pipes meet the ports exactly.
4. In the **Symbol** tab, set the name, category, keywords, tag prefix, label position and behaviour: *Inline* (can
   be dropped onto a pipe), *Equipment* (listed in the equipment header, table and list) or *Instrument* (function +
   loop tag). Add custom properties if you need them.
5. Check the **Preview** tab, then **Save to library** (`Ctrl+S`).

The symbol appears under **My Components** in the palette and can be searched, placed and connected like any
built-in symbol. Editing it later (select an instance ▸ **Tools ▸ Edit selected symbol**, or the tile's menu) updates
every placed instance. Every project file that uses a custom symbol carries a copy of it, so the drawing opens
correctly on another computer. **Tools ▸ Export / Import component library** moves your whole library
(`pid-components.json`).

## 7. Import, export and backups

| Command | Result |
|---|---|
| **Export ▸ SVG** (`Ctrl+Shift+E`) | Vector drawing of the sheet, for CAD, documents or the web. |
| **Export ▸ PNG** | Raster image with a choice of resolution and background. |
| **File ▸ Print / Save as PDF** (`Ctrl+P`) | Print dialog sized to the sheet; choose *Save as PDF* as the printer for a PDF. |
| **File ▸ Export project file** (`Ctrl+E`) | `<project>.pid.json`: the drawing, its custom symbols and, if you choose, its versions and activity log. This is the backup format. |
| **File ▸ Import project file** | Opens a `.pid.json` (or a plain drawing JSON) as a **new** project; nothing existing is overwritten. |
| **File ▸ Reports** | Equipment list, line list, instrument index and valve list. Click a row to find the item on the sheet; copy the table or download it as CSV. |
| **File ▸ Export / Import ▸ DEXPI, DXF, 3D, underlay, backup** | Exchange with other engineering tools and CAD, and one-file backups of everything — see section 17. |

## 8. AI Assistant: describe a process, get a drawing

Open the **Assistant** tab in the right panel (toolbar **Assistant**, **Tools ▸ Assistant**, `Alt+A` or `Ctrl+Shift+A`).
Describe the process in plain words and press `Enter` (`Shift+Enter` starts a new line, `Esc` stops a request, `↑` recalls
your last message). The reply comes with a **preview card**: a thumbnail (click it to enlarge), the number of equipment
items, lines, instruments and in-line items, the sheet size, any warnings, and what was understood.

| Button | Effect |
|---|---|
| **Draw** / **Draw (replace)** | Replaces the drawing on the sheet with the new one. |
| **Add to drawing** | Keeps the drawing and adds the new items beside what they connect to. Edit commands ("add a pressure indicator on P-101") use this. |
| **Discard** | Drops the proposal (**Show again** brings it back). |

Drawing is **one undo step** (`AI: draw <title>` in the History tab), so `Ctrl+Z` takes it back completely. The card's
**Undo** link does the same. Nothing changes on the sheet until you press a button. The chat is saved with each project and
every request is written to the project activity log.

The layout follows P&ID practice: main flow left to right, pumps below the vessels they draw from, feed and product
connectors at the sheet edge, valves on the pipes in flow order, instrument bubbles beside what they measure with signal
lines to their control valves, automatic tags (`P-101`, `LIC-101`) and line numbers. The sheet grows from A3 up to A0 when
the process needs it.

### Two engines

The pill at the top of the panel shows which one is active. Click it or the gear for the settings.

* **Offline rules** (default, no internet, free). A rule-based reader for structured English. It works best with arrows
  and tags. These phrases work:

  | You write | You get |
  |---|---|
  | `Feed tank T-101 -> pump P-101 -> heater E-101 -> reactor R-101 -> product` | A chain of equipment with pipes, and connectors for *feed* / *product* |
  | `T-201 feeds pump P-201. P-201 feeds the reactor R-201.` | The same, as sentences (`feeds`, `then`, `into`, `pumped to`, `from X to Y`) |
  | `... with gate valve and check valve on the pump discharge` | Valves on that pipe, in that order (also `on the suction`, `between A and B`) |
  | `Buffer tank T-301 feeds two pumps in parallel, then a cooler` | P-301A/B with common suction and discharge (`duty/standby pumps` works too) |
  | `T-201 -> pump P-201 -> heater E-201. Two pumps in parallel.` · `pump P-201 with a standby` · `make P-202 duty/standby` | The named pump becomes a P-201A/B pair; its valves, connectors and instruments are repeated for each pump |
  | `Level control on T-101` · `Temperature control on R-101 using cooling water` · `pH control on the tank` | Transmitter, controller and control valve with signal lines; utility supply and return where stated |
  | `heater E-701 heated with steam` · `condenser` · `reboiler` | Steam / cooling-water connectors (a steam trap on the condensate) |
  | `LI on T-601, PI on P-601 discharge, LSH on T-602` · `high level alarm on T-901` | ISA-5.1 instruments by tag letters or words |
  | `Column top -> condenser -> reflux drum -> reflux pump -> column` | Port-aware connections (top, bottom, overhead, shell, tube, jacket, suction, discharge) |
  | `Title: Effluent neutralisation` | The title-block subtitle |
  | `Add a pressure indicator on P-101` · `add a filter after R-101` · `add a gate valve between T-101 and P-101` | Edits on the open drawing (**Add to drawing**) |

  Anything it could not read is listed under *Not understood* on the card. Synonyms are recognised (KO drum, aftercooler,
  bag filter, sump, CSTR, …). Use one sentence per idea.

* **Claude** (uses your own Anthropic API key, needs internet). Claude reads free-form descriptions ("a cooling water
  circuit with duty/standby pumps and a cooling tower"), asks a clarifying question when something important is missing
  (the suggested answers appear as buttons), and returns the same kind of preview card. If Claude's first plan has an
  error, it is sent back once to be corrected (the card says *Corrected*). If the network fails, the request falls back to
  the offline rules and says so.

### Changing the open drawing by chat

With a drawing open you can ask for changes in plain words. The reply is an **edit card**: the list of changes, a thumbnail
of the result, and a temporary highlight on the sheet (new items green, changed items amber, deleted items red). Hover the
card to see the highlight again, or press **Show**. **Apply** makes all changes as **one undo step** (`AI: …` in the
History tab); **Discard** drops them. A change that cannot be made (an unknown tag, no straight pipe for a bypass) is
listed with the reason and left out; the others still apply.

| You write (offline rules understand these; Claude understands free wording) | Change |
|---|---|
| `add a bypass with a globe valve around FV-101` (`… and block valves`) | Bypass line with valve around an in-line item; block valves for a control valve |
| `change P-101 to two pumps in parallel` · `make P-101 duty/standby` · `add a standby pump to P-101` | P-101A/B with common suction and discharge headers; the pump's own valves are repeated |
| `delete E-202` · `remove line P-1004` | Deletes it; the line through a deleted in-line item or exchanger is joined again (a feed or product connector at the end of the line stays) |
| `rename T-201 to TK-201` · `change the tag of E-201 to E-210` · `rename line P-1003 to P-2003` | New tag / line number |
| `move the cooler after the reactor` · `move E-201 between R-201 and E-202` | Takes the item out of its line (the line is joined) and puts it into the other one |
| `add a PSV on R-201 to flare` · `add a relief valve on T-201 venting to atmosphere, set at 3.5 barg` · `add a PSV on the P-101 discharge` | Relief valve on a free top nozzle of the vessel, or on a branch off the line, with a discharge flag. You are told when an edit lets another valve shut it off from the equipment it protects, unless that valve is described as `CSO`, `LO` or locked open |
| `set line P-1003 size to 4 inch` · `make line P-1002 DN80` · `set FV-101 to fail open` · `set the description of T-101 to feed tank` | Line or item properties |
| `add a flow meter on line P-1004` · `add a gate valve between T-101 and P-101` · `add a check valve on the P-101B discharge` · `add a gate valve on both sides of FV-101` | In-line item on an existing pipe (a valve for one pump of a parallel pair goes before the common header) |
| `connect T-101 to V-201 with a gate valve` · `add a line from V-201 to V-301` · `connect both tanks to V-301` | New line. When the two are connected already, the items go on that line |
| `add a drain on line P-1004 and a vent on T-101` · `add a sample point between R-201 and E-202` · `add a pressure gauge on line P-1003` | Drain, vent, sample point or gauge on a short branch off the line; a vent on a vessel goes on its top. "Outlet" is the product nozzle, not that of a jacket |

Several changes can go in one message (`make P-201 duty/standby and rename T-201 to TK-201`), and several items and places in
one sentence (`add a PSV and a drain on R-201 and V-201, set at 5 barg`). Words that the reader does not use, such as a
size for a valve, are listed under *Not understood*; the rest is done.

### Design review ("Review my P&ID")

**Tools ▸ Review my P&ID…** (`Alt+R`), the **Review** button in the Assistant or the Check panel, or simply typing
*review my P&ID* / *do a HAZOP* gives a review card:

* **Findings**, most severe first (high / medium / low), each with a category (safety, operability, maintainability,
  standards, HAZOP), what is wrong and why it matters, and a suggestion. Click a finding or a tag to select and zoom to it.
  **Apply suggestion** turns the suggested change into an edit card, so you preview it before anything changes.
* **What-if (HAZOP)** per main line: deviation, cause, consequence, safeguards shown on the drawing, recommendation.
* **Export report** ▸ *Print / Save as PDF* or *Download HTML*: a printable A4 report with the drawing, the findings table
  and the HAZOP table.

With a Claude key the review is written by Claude from the drawing summary and the drawing-check results. Without a key
(or when Claude cannot be reached) you get the **offline review**, clearly labelled: the drawing-check results explained in
plain language plus a built-in checklist (strainers and pressure gauges on pumps, spare pumps, level and high-level alarms
on vessels, temperature on reactors and heaters, control-valve fail positions, relief destinations, line sizes,
descriptions, compressor knock-out drums). Either way it is an aid for the design team, not a formal HAZOP.

### Adding your API key

1. Create an API key in your Anthropic Console account (**API keys**). It starts with `sk-ant-`. A key with a monthly
   spend limit is a good idea.
2. In the Assistant tab click the gear (or **Tools ▸ Assistant settings…**). Choose **Claude API**, paste the key (the eye
   button shows or hides it), choose a model and press **Test connection**. The test reads the model's details and costs
   nothing. Then **Save**.
3. To stop using Claude, choose **Offline rules only**, or press **Clear key** to remove the key from this browser.

| Model | Use | Price per million tokens (input / output) |
|---|---|---|
| Claude Sonnet 5.5 (default) | Good balance of quality and speed | $2 / $10 |
| Claude Opus 5.5 | Very capable, slower | $4 / $20 |
| Claude Fable 5.2 | Most capable, for large or difficult drawings | $8 / $40 |
| Claude Haiku 5.5 | Fastest and cheapest | $0.10 / $0.50 |

**Costs.** You pay Anthropic directly for what you use; the app adds no charge. A typical request sends about 5,000–10,000
input tokens (instructions, the symbol catalogue, the drawing summary and the recent chat) and gets 1,000–4,000 output
tokens back, so one drawing costs roughly 2–5 cents with Sonnet, 4–10 cents with Opus, 8–20 cents with Fable and well under
1 cent with Haiku.
The fixed instructions are cached, so follow-up requests cost less. Prices change; check Anthropic's pricing page and your
Console usage page.

**Privacy.**
* With no key, or with *Offline rules only*, nothing leaves your computer.
* With a key, each request sends **to api.anthropic.com only**: your message, up to the last 16 chat turns, and a text
  summary of the open drawing (equipment tags and types, instruments, in-line items, pipe connections, line numbers, sheet
  size and subtitle). Company and project names from the title block are not sent. Anthropic's commercial terms and data
  retention policy apply to that data.
* The key is stored in this browser profile only (localStorage `pid.ai`) and sent only in the `x-api-key` header to
  api.anthropic.com. It is never written to the chat history, the activity log or exported project files. Anyone who can
  use this browser profile can read it, so do not save a key on a shared computer.
* Because the app calls the API straight from the browser, the request carries Anthropic's
  `anthropic-dangerous-direct-browser-access` header. That is expected for a personal, single-user tool like this one.

## 9. 3D plant layout

Click **3D** in the **P&ID | 3D** switch above the sheet, or press `Alt+3` (`Ctrl+3` also works where the browser does not
use it for tab switching), or **View ▸ 3D plant layout**. The 3D view is generated from the P&ID: equipment becomes 3D
models (vessels with dished heads, tanks, drums on saddles, columns with platforms, exchangers, pumps with motors and
baseplates, compressors, reactors with agitator drives), placed on a plan from the P&ID positions, connected by pipes at
nozzle heights and over pipe-rack elevations. Valves sit on the pipes, instruments are small tagged boxes. Pipe colours
follow a BS 1710-style code (see the legend).

| Action | How |
|---|---|
| Orbit | Left drag |
| Pan | Right or middle drag |
| Zoom | Mouse wheel (zooms towards the cursor), `+` / `-`, or the zoom buttons |
| Focus an object | Double-click it |
| Fit / Iso / Top / Front / Side | Buttons in the 3D toolbar (top left) |
| Select | Click an object: the same item is selected in the P&ID (`Shift`/`Ctrl`+click adds). Selecting in the P&ID highlights it in 3D. |
| Display options | Labels, signal lines, insulation, pipe supports, shadows, ground grid (settings button) |
| Screenshot | Camera button: saves a PNG with labels |

The 3D view is read-only and updates by itself shortly after every change to the P&ID (including undo and AI drawings).
Switch back with **P&ID** or `Alt+3`. It needs WebGL; without it a message explains why the view cannot be shown.

## 10. Keyboard shortcuts

Shortcuts are ignored while you type in a field or while a dialog is open. **Help ▸ Keyboard shortcuts** (`?` or `F1`)
shows the full list in the app, including the keys that only work inside the simulation and the 3D view.

### Command palette (`Ctrl+K`)

You don't need to remember where a command lives. Press `Ctrl+K` (or `Ctrl+Shift+P`, or **Help ▸ Command palette…**),
type a few letters of any word in its name — *dxf*, *size lines*, *hazop*, *walk*, *sal* (initials of **S**ize **a**ll
**l**ines) — move with `↑` / `↓` and press `Enter`. Each row shows the command's menu group, its shortcut and a tick
when it is switched on; commands that cannot run right now (for example *Zoom to selection* with nothing selected) are
greyed. The commands you used most recently are listed first. The status bar shows the hint whenever it is idle.

| Keys | Action | Keys | Action |
|---|---|---|---|
| `Ctrl+Z` | Undo | `Ctrl+Y`, `Ctrl+Shift+Z` | Redo |
| `Ctrl+S` | Save version | `Alt+N` | New project |
| `Ctrl+O` | Projects | `Ctrl+E` | Export project file |
| `Ctrl+Shift+E` | Export SVG | `Ctrl+P` | Print / PDF |
| `Ctrl+X` / `C` / `V` / `D` | Cut / copy / paste / duplicate | `Delete`, `Backspace` | Delete |
| `Ctrl+A` | Select all | `Esc` | Deselect / back to Select |
| `F2` | Edit tag, text or line number | `R` / `Shift+R` | Rotate clockwise / counter-clockwise |
| `X` / `Y` | Flip horizontal / vertical | `Ctrl+]` / `Ctrl+[` | Bring forward / send backward |
| `Ctrl+Shift+]` / `Ctrl+Shift+[` | Bring to front / send to back | `Ctrl+L` / `Ctrl+Shift+L` | Lock / unlock |
| `Ctrl+F` | Find | `V` | Select tool |
| `H` | Pan tool | `L` | Pipe tool |
| `T` | Text | `B` / `E` / `Shift+L` | Rectangle / ellipse / line |
| `+` / `-` | Zoom in / out | `0`, `Shift+1` | Zoom to fit |
| `1` | Zoom 100 % | `Shift+2` | Zoom to selection |
| `G` / `Shift+G` | Grid / snap | `Space`+drag | Pan |
| Arrow keys | Nudge (with `Shift`: larger steps) | `/` | Search components |
| `Ctrl+B` | Components panel | `Ctrl+Shift+B` | Right panel |
| `Ctrl+Shift+D` | Component designer | `?`, `F1` | Shortcut list |
| `Alt+A`, `Ctrl+Shift+A` | Assistant tab | `Alt+3`, `Ctrl+3` | P&ID / 3D view |
| `Alt+K` | Check drawing (Check tab) | `Alt+R` | Review my P&ID |
| `Alt+Shift+T` | Tidy up layout | `Alt+M` | Process simulation on / off (section 13) |
| `Alt+Shift+N` | New sheet (section 14) | `Alt+PgUp` / `Alt+PgDn` | Previous / next sheet |
| `Alt+J` | Go to the linked off-page connector | `Ctrl+Shift+F` | Project navigator / find on every sheet |
| `Alt+Shift+C` | Process calcs (Calc tab, section 15) | `Alt+Shift+Z` | Size all lines |
| `Alt+Shift+V` | Hydraulic overlay on / off | `Alt+Shift+O` | Engineering documents (Document center) |
| `Alt+Shift+Y` | Instrument index | `Alt+Shift+L` | Line list |
| `Alt+Shift+H` | HAZOP worksheet | | |
| `Alt+Shift+X` | Export DEXPI / Proteus XML | `Alt+Shift+I` | Import DEXPI / Proteus XML |
| `Alt+Shift+D` | Export AutoCAD DXF | `Alt+Shift+K` | Back up all projects (.zip) |
| `Alt+Shift+U` | Trace underlay on / off | `Alt+L` | Layers panel |
| `Alt+Shift+F` | Compare versions on the sheet | `Alt+Shift+W` / `Alt+Shift+P` | 3D walkthrough / plot plan |
| `Alt+Shift+M` | Measure in 3D | `Alt+Shift+J` | 3D clash check |
| `Alt+Shift+Q` | Insert a control template | `Alt+Shift+E` | Explain this drawing |
| `Alt+Shift+A` | Attach an image / PDF to the Assistant | `Alt+Shift+S` | Dictate to the Assistant |
| `Ctrl+K`, `Ctrl+Shift+P` | Command palette | `Ctrl+Shift+S` | Save to file (section 12) |

While the simulation tool is active: `P` play / pause, `S` step, `,` / `.` slower / faster, `O` / `D` / `U` / `W`
operate / trace down / trace up / what-if, `Esc` back. In the 3D view: `W` walk (then `W` `A` `S` `D` / arrows to move,
`Enter` for mouse-look), `P` plot plan, `M` measure, `C` clash check, `X` x-ray, `K` section cut, `L` labels, `Esc` back.

On a Mac, `Cmd` works wherever `Ctrl` is listed.

## 11. Browser support

Current versions of **Chrome, Edge, Firefox and Safari** on desktop.

**Install as an app.** When the folder is served by a web server (GitHub Pages, an intranet server, or locally with
`node tests/serve.mjs`), Chrome and Edge offer **Install** in the address bar. The installed app opens in its own window,
works offline from the first visit, and opens `.pid.json` files from the desktop. Opened straight from disk (`file://`)
nothing changes: the app is already offline.

**Security.** The page allows scripts only from the app's own files and network requests only to the Claude API
(Content-Security-Policy). Text in imported drawings is always shown as text, never as markup. The app uses no plug-ins, frameworks or network
resources; the only network access is the optional Claude assistant (section 8), and the 3D view uses the bundled
three.js library (`vendor/three.min.js`, MIT licence) and needs WebGL. A window at least 1280 × 720 is recommended. Below 1100 px the right panel folds away automatically (and the
components panel below 760 px); open them again with `Ctrl+Shift+B` / `Ctrl+B`. Touch screens and pens are not specifically supported.

## 12. Where your data is stored, and how to back it up

- Projects, versions, the activity log and your component library are stored **in this browser on this computer**
  (IndexedDB database `pid-designer`). If IndexedDB is unavailable, the app falls back to `localStorage`, which holds
  less: fewer automatic versions and a shorter activity log. In a private window, data may last only for that session.
- The data belongs to the browser *profile* and to the location of the file. A different browser, profile or computer,
  or the same app opened from a different folder, starts empty.
- Clearing the browser's site data or history for local files **deletes your projects**.
- Two tabs can work at the same time; changes made in one tab are shown in the other.
- Your title block templates are stored in the same place. They are not part of the project backup: use **Export library…**
  in *Title block templates*. A drawing always contains the template it uses.
- **Help ▸ Storage and backup status…** shows where your projects are stored, how much space they use, whether the browser
  protects them from clean-up and when you last backed up. The app asks the browser to keep its storage, warns when it is
  over 80 % full, and reminds you to back up when projects have changed and the last backup is more than 14 days old.
- A stored drawing can get damaged, for example by a disk error. The app notices when you open the project and tells you.
  If only some items cannot be read, the drawing opens without them; otherwise its last version without damage opens. What
  was found is first kept as the version *Damaged drawing, as found*, unless the browser cannot read it at all. When there
  is nothing to recover from, nothing is changed. **Look for damage** in *Storage and backup status* checks every stored
  drawing and version. Saved versions (`Ctrl+S`) and backups are what makes recovery possible.

**Keep a project in a real file:** **File ▸ Save to file…** (`Ctrl+Shift+S`) links the open project to a `.pid.json` file
you choose — for example in a OneDrive, SharePoint or Git folder — and every change is then also written to that file.
**File ▸ Open file…** opens such a file and links it the same way. After the browser restarts it may ask for permission
again: until you click **Reconnect** in the message (or **File ▸ Reconnect to saved file**) changes are kept in the browser
only. This needs Chrome or Edge; other browsers download a copy instead. **File ▸ Stop saving to file** ends the link.

**Work on several computers, or with several people:**

1. On the first computer: **File ▸ Projects folder…** and choose a folder that the other computers can reach (OneDrive,
   SharePoint, a network drive). Every project gets a file there as soon as you change it; **Save all there now** does it for
   all projects at once.
2. On every other computer: **File ▸ Projects folder…** and choose the same folder. **File ▸ Open project…** then lists the
   projects in it that are not in this browser yet.
3. Work as usual. Before the app writes a file, and every few seconds, it looks for changes from the others and combines
   them with yours, item by item and field by field. How fast you see them depends on how fast the folder synchronizes.

For a single project, **File ▸ Save to file…** on one computer and **File ▸ Open file…** on the others do the same.

* When two people change the *same* value, a window shows both values and you choose. Nothing is written until then.
* Undo takes back only your own changes. What somebody else has worked on since then stays, and a message says so. Saved versions and issued revisions go along; the activity log stays on each
  computer, and so do pictures for tracing (an exported project file has them).
* When you open another project, your last changes are written to the file first. Something that needs an answer from you waits
  until the project is open again.
* A project that you made from a colleague's project file is asked about before it uses the colleague's file in the projects
  folder: **Combine**, or **Separate project** with a file of its own.
* If the file was replaced by an older or a different drawing, you are asked which one stays. The other one is kept under
  **Versions**. A damaged file is never written over.
* When a cloud folder has made a copy because two computers were offline, the copy is listed in **File ▸ Open project…**, and
  **Combine…** adds its changes.
* After a restart the browser asks once whether the app may write to the folder. Until you allow it, the save indicator shows
  **File not up to date**; click it.
* **File ▸ Shared file…** shows who changed the file last. Enter your name there so that the others see it.

**Without a shared folder** (works in every browser): export the project file (`Ctrl+E`), send it, let the other person
import and change it, and export it again. **File ▸ Import ▸ Changes from a copy of this project…** then adds the changes to
your drawing, also when you have gone on working.

**The app itself on another computer:** copy the whole app folder, for example on a USB stick, and open `index.html`.
Nothing has to be installed. Projects are kept per browser, so bring them along with the folder above or with a backup; a
project from a backup goes on with its shared file.

**Back up regularly:** **File ▸ Export ▸ Backup of all projects (.zip)** (`Alt+Shift+K`) saves every project, its
versions, activity log and trace underlays plus your component library and title block templates in one file (restore it with **File ▸ Import ▸
Restore backup**). You can also export single projects with **File ▸ Export project file** (`Ctrl+E`, include versions
and activity) and your symbols with **Tools ▸ Export component library**. To move to another computer or browser,
copy the app folder, open it there and import the files. **File ▸ Projects** (`Ctrl+O`) shows the storage used and
lets you open, rename, duplicate or delete projects.

## 13. Live process simulation

**View ▸ Process simulation**, the **Simulate** button in the toolbar or `Alt+M` turns the drawing into a running
plant. The simulation reads the drawing and keeps everything it changes — valve positions, pumps, levels, set points,
failures — in its own state: **the drawing is never modified** and nothing is saved with the project. Press `Alt+M`
again (or **Exit** in the simulation bar) to go back to drawing.

### What it does

- **Builds the network from the drawing:** process lines (signal lines are ignored), tees, every in-line item, equipment
  nozzles, off-page connectors and stream flags, vents and drains. Instruments are tied to what they measure through
  their process connection or signal lines, controllers to the control valves they drive (by signal line, else by loop
  number), level switches to the vessel nozzle they sit on.
- **Flow is animated** along live lines — moving dashes in the flow direction (dotted for gases), coloured by fluid
  (from the line's *Fluid* field, the connector text or the vessel service: water, steam, condensate, cooling water,
  air, nitrogen, gas, acid, caustic, oil, solvent, feed, product, drain …), with a flow arrow on longer runs and a
  faster animation for bigger flows. Lines that are full but not flowing are tinted, **dead legs** (no pressure, no
  flow) are greyed out and **blocked-in sections** between closed valves are hatched red (thermal-expansion warning).
- **Badges on the sheet:** closed valves (red, *CLOSED*), control-valve openings (`45 %`, *M* = manual), pumps
  (spinning green ring when running, *STOPPED*, *TRIPPED*, red pulsing *DEAD-HEADED* / *RUNNING DRY*), vessel levels
  (the vessel fills with liquid, a level gauge with the H / L trip points of its level switches, pressure for closed
  vessels), instrument readings and controller PV → SP, feeds (`IN 4.5 m³/h · 3.0 bar`) and products.
- **Dynamics:** vessels fill and drain over time, closed vessels build up gas pressure, jackets and heat exchangers
  heat or cool, pH follows acid / caustic dosing. Level, flow, pressure, temperature and pH controllers (`LIC`, `FIC`,
  `PIC`, `TIC`, `AIC` …) run as PI loops and stroke their valves (split range where one controller drives two valves);
  switches and alarms (`LSH`, `LAL`, `PSH` …) raise alarms and their interlocks stop pumps or drive valves to their fail
  position. Relief valves lift above their set pressure (`Set pressure` field, else 85 % of the strongest pump head).
- **Timeline:** play / pause (`P`), step (`S`), speeds 1× · 10× · 60× · 300× · 1200× real time (`,` / `.`), reset to
  the drawing defaults. The clock shows the simulated time.

### Operating the plant

With the simulation tool active (**Operate** in the simulation bar):

| Click on | Does |
|---|---|
| Hand valve, bleeder | opens / closes it (valves marked *NC* on the drawing start closed) |
| Pump, compressor, fan, or its motor | starts / stops it; spares (*B* of an *A/B* pair, "spare" / "standby" in the description) start stopped |
| Control valve | slider 0–100 %, Auto (its controller) / Manual, fail position (FO / FC) |
| Controller (`LIC`, `FIC` …) | set point, Auto / Manual, manual output, PI tuning (gain, integral time), live trend |
| Tank / vessel | level slider, **hold level** (infinite source / sink), pressure, temperature, pH, net in-flow, time to full / empty |
| Off-page connector / stream flag | **Source** / **Sink** / **Closed** and the supply pressure |
| Line | state, flow, pressure, fluid, temperature |

`Shift`+click a valve or pump shows its details instead of toggling it. Dragging pans the sheet; the mouse wheel
zooms as usual. Right-click any item or line for **Where does this flow go?**, **Where does this flow come from?**,
**What if this fails?**, **Inject failure now** and **Repair / reset**.

While the simulation runs you can still edit: press `V` (or pick any tool) and change the drawing — the network is
rebuilt within a moment and your valve positions, set points and levels carry over. **Operate** in the bar returns to
the simulation tool. The simulation tool itself never edits (`Delete`, `R`, `X`, `Y`, `Ctrl+X/V/D` are blocked).

### Trace and "What if this fails?"

- **Trace** (`D` = downstream, `U` = upstream, or the bar buttons, then click an item or line): the path is highlighted
  in magenta and the **Analysis** tab lists where the flow ends up (vessels, products, vents) with the share of the
  flow going to each, and the items it passes. If nothing flows there right now, it shows what is connected through
  open valves instead.
- **What if** (`W`, then click a valve, check valve, control valve, relief valve, pump, instrument, vessel or feed and
  pick a failure mode — stuck closed / open, air failure to FO / FC, trip, measurement fails low / high / frozen,
  controller output failure, supply lost, outlet blocked, vessel leak): the plant is run ahead twice from the current
  state, with and without the failure (10 min, 30 min or 2 h), and the consequences are listed — flows that stop or
  start, feeds and products that change, pumps that end up dead-headed or dry (and when), vessels that overflow or run
  empty, pressure and temperature changes, alarms, interlock trips, relief valves lifting, controllers that saturate.
  Affected lines are marked amber on the sheet. **Inject into live simulation** applies the failure to the running
  plant so you can watch it happen and try to recover; **Repair** puts the item back.

### The simulation panel

The panel on the right of the sheet (toggle it from the bar) has three tabs:

- **Plant** — counters (flowing / still / dead legs / blocked in / machines / alarms), the warning list (blocked-in
  sections, dead-heading, running dry, overflowing or empty vessels, high pressure, lifting relief valves, saturated
  controllers, instruments in alarm, failed items — click one to jump to it), vessels with live level bars, control
  loops with PV / SP / output and a trend, pumps with run switches, feeds and products with their role and flow,
  and a colour legend.
- **Events** — the event log with simulated time stamps: alarms and their clearing, interlock actions, relief valves,
  pumps dead-heading, operator actions and injected failures. Filter *All / Alarms / Operator*; export as CSV.
- **Analysis** — trace and what-if results.

In the **3D view** (`Alt+3`) the simulation colours the plant: flowing pipes in their fluid colour (pulsing while the
clock runs), still lines dimmed, dead legs grey and transparent, blocked-in lines red, running pumps green,
dead-headed or dry pumps red, open valves green and closed valves red.

**Good to know.** This is an operator-training style simulation for checking a P&ID's logic, not a design tool: flows
come from a linear pressure network (supply pressures, pump heads, vessel levels and gas pressure), not from pipe
sizes or real pump curves. Pump ratings are read from the equipment *Data* field when present (`FLOW: 12 m³/h`,
`HEAD: 30 m`, `DIFF. PRESSURE: 2.5 bar`) and vessel sizes from `CAPACITY: 25 m³` / `HEIGHT: 4 m`; otherwise typical
values are used. A drawing without feeds or products (connectors, stream flags, vents, drains) has nothing to push the
flow, so start there if nothing moves. Speed and panel visibility are remembered in this browser (`localStorage` key
`pid.sim`).

## 14. Multi-sheet projects

A project can hold several drawing sheets — like the tabs of a spreadsheet. The **sheet bar** under the canvas shows
one tab per sheet with its drawing number (`Sheet 2 · PID-001-002`). Older single-sheet projects open unchanged as a
project with one sheet; nothing is converted until you add a second sheet.

### Working with sheets

- **Add** — the `+` button at the end of the sheet bar, **Sheets ▸ New sheet** or `Alt+Shift+N`. The new sheet copies
  the paper size, frame and company / project / client of the current one, gets the next free drawing number
  (`PID-001` → `PID-002`) and an automatic sheet number (`2 OF 3`). Notes and revisions start empty.
- **Switch** — click a tab, `Alt+PgUp` / `Alt+PgDn`, the `≡` menu at the left of the bar or **Sheets ▸ Go to sheet**.
  Each sheet remembers its own zoom and scroll position; the project reopens on the sheet you used last.
- **Rename** — double-click a tab (or `F2` on a focused tab), type, `Enter`.
- **Reorder** — drag a tab left or right, or `Ctrl+Shift+←/→` on a focused tab, or **Move sheet left / right**.
  Automatic sheet numbers (`1 OF 3`) follow the new order; a sheet number you typed yourself is kept.
- **Duplicate / delete / properties** — right-click a tab. *Sheet properties* edits the tab name, drawing number,
  sheet number, title and subtitle in one dialog. Deleting asks first and unlinks connectors that pointed at it.
- Company, project and client typed in one title block follow on every sheet that had the same value.
- Tags and loop numbers are unique across the project: a new pump on sheet 3 gets the next number after every sheet.

Every structural step (add, duplicate, delete, rename, reorder, link) is one undo step. Undo / redo brings you to the
sheet the step changed. Switching sheets is navigation, not an edit — it never fills the undo history.

### Off-page connectors that know their partner

Off-page connectors (TO / FROM) and continuation arrows can be **linked** to their partner on another sheet:

1. Select the connector; in **Properties ▸ Sheet link** click **Link to sheet…** (or right-click ▸ *Link to connector
   on another sheet…*, or **Sheets ▸ Link off-page connector…**).
2. Pick the target sheet and the connector there — a likely partner (same stream text, opposite direction) is marked
   *Suggested* — or click **Create matching connector on that sheet** to place one at the sheet edge.
3. Both connectors now show `TO PID-002 (ZONE C4)` / `FROM PID-001 (ZONE B7)` and keep it up to date when you move
   them, renumber a drawing or reorder sheets.

**Double-click** a linked connector (or `Alt+J`) to jump to its partner: the other sheet opens and the partner is
selected and highlighted with a pulsing ring. `Alt`+double-click still edits the text. On a one-sheet project, *Continue
on new sheet…* adds a sheet with the matching connector in one go. Tabs with broken links show a small orange dot.

The **Check** tab has two project rules: *Off-page connectors linked across sheets* (unlinked connectors that refer to
a sheet of this project or have an obvious partner, links to deleted sheets / connectors, one-way links — most with a
one-click fix, plus mismatched direction or stream text) and *Tags unique across sheets*. Battery-limit connectors
(`TO BATTERY LIMIT`, other units' drawings) are not flagged.

### Project navigator, find and reports

- **Project navigator** (`Ctrl+Shift+F`, or click *Sheet n of m* at the right of the sheet bar) shows a card per sheet
  with a thumbnail, drawing number, size and counts. Type to **find on every sheet** — tags, line numbers, stream
  texts, descriptions and every property; click a result to open its sheet and select it. **Check all sheets** runs the
  drawing check on every sheet and shows the issue count on each card.
- **Project reports** (**Sheets ▸ Project reports…**; **File ▸ Reports…** opens them automatically in a multi-sheet
  project) — equipment list, line list, instrument index and valve list across all sheets with a *Sheet* column, plus
  a *Drawing index* and a *Sheet links* table. *Merge across sheets* lists a line that continues on several sheets
  (same line number) once, with its real start and end and the total length; equipment shown on two sheets appears
  once. Sort, filter, copy (tab-separated) or download CSV; click a row to go to the item.

### Printing and PDF

**Sheets ▸ Print all sheets / PDF…** (also **File ▸ Print** in a multi-sheet project) prints every sheet — or the ones you
tick — as one job, each page at its own paper size (an A1 and an A3 sheet in the same PDF), optionally starting with
a **drawing index** page. Choose *Save as PDF* as the printer to get one multi-page PDF of the whole project.
*Print this sheet…* in a tab's menu prints a single sheet. SVG / PNG export works on the visible sheet.

### 3D, AutoDraw, history and files

- The **3D view** shows the whole project: every sheet's plant side by side (**Sheets ▸ 3D view shows all sheets** turns
  this off). Clicking an item of another sheet opens that sheet.
- **AutoDraw / Assistant**: when a described process is too large for an A1 sheet, it is split automatically along the
  process flow onto as many A1 (or smaller) sheets as needed. Lines that cross between sheets end in linked off-page
  connectors that carry the same line number on both sheets; tags, loop numbers and line numbers stay unique. The
  whole result is one undo step. Turn this off with **Sheets ▸ AutoDraw splits large processes onto sheets**.
- **Versions, history, autosave, project export / import** (`.pid.json`) and **duplicate project** always contain all
  sheets. Restoring a version restores every sheet.

Data model (for developers): `doc.data.sheets = { v: 1, active, list: [{ id, name, sheet, items }] }`. The active sheet
lives in `doc.data.sheet` / `doc.data.items` as before (its list entry holds `null`), so every other module keeps
working on "the drawing". A document without `sheets` is a one-sheet project. Linked connectors store
`props.linkSheet` / `props.linkItem`. Code: `js/sheets.js` (model, tab bar, links, commands), `js/sheets-tools.js`
(navigator, project reports, multi-page print, Check rules, AutoDraw split), `css/sheets.css`.

---

## 15. Process data & engineering calculations

Every process and utility line can carry **stream data**, and the drawing turns it into a heat & material balance and a
set of first-pass engineering calculations. Open it with the **Calc** tab in the right panel (`Alt+Shift+C`), the
**Process** menu, or right-click a line or a piece of equipment.

> **All results are preliminary estimates** for early design, option studies and sanity checks. They are marked
> *PRELIMINARY ESTIMATE — NOT FOR CONSTRUCTION* on the sheet, in reports and on datasheets. Verify with detailed
> calculations, the piping class and vendor data before purchase or construction.

### Stream data

Select a line and fill in the **Stream data** section of the Calc tab:

- **Fluid** from the built-in library of 65 fluids (water, cooling water, steam, condensate, air, nitrogen, oxygen,
  hydrogen, CO₂, natural gas, ammonia (liquid and gas), chlorine, methanol, ethanol, IPA, acetone, toluene, benzene,
  xylene, hexane, crude oils, gasoline, kerosene, diesel, fuel oil, lube and thermal oil, LPG, sulphuric / hydrochloric /
  nitric / acetic acid, caustic soda, brines, glycols, fermentation broth, slurry …). *Auto* recognises the fluid from
  the line's fluid text or the service code in its line number (`50-PA-103-S1` → air, `25-LS-…` → steam).
- **Phase**, **flow** (mass kg/h, actual volume m³/h or normal gas volume Nm³/h — switching the basis keeps the flow),
  **pressure** and **temperature**.
- **Piping:** equivalent length (pipe + fittings, defaults per service in *Process ▸ Process settings…*), schedule,
  material (roughness) and service (sets the velocity / pressure-drop limits). Size comes from the line's *Size* field.
- **Fluid properties** (density, viscosity, heat capacity, molecular weight, vapour pressure, k) are estimated at the
  line's pressure and temperature; type a value to override any of them.

Data entered once **flows downstream**: through valves and in-line items (one line run), through tees (branches add or
subtract), across pumps, filters and each side of a heat exchanger or vessel jacket. Values carried over are shown in
blue; type your own value to override. A line piece can be numbered as a **stream** (*Stream no.*), or use
**Process ▸ Renumber streams…** to number every stream in flow order.

### On the sheet

- **Process ▸ Insert stream table** places a *Heat & material balance* table (stream numbers in diamonds; description,
  from / to, fluid, phase, mass and volume flow, P, T, density, viscosity, size, velocity …) in a free area of the sheet.
  It updates itself whenever data, sizes or units change. Select it to choose rows, streams, streams per band, title and
  footnote in the Calc tab. It prints and exports like the rest of the drawing.
- **Process ▸ Stream numbers on lines** adds a stream-number flag (diamond) to every numbered line; drag a flag to
  move it (a leader is drawn to the line). Flags follow when the line moves and are re-attached when a piece is deleted.
- **Hydraulic overlay** (`Alt+Shift+V`, gauge button in the Calc tab): every line is coloured by its velocity status —
  green within limits, blue low, amber high pressure drop, red too fast, grey no size / data — with velocity labels.

### Piping classes

A line's **Spec** field holds its piping class code (for example `A1`). **Process ▸ Piping classes…** lists the
project's classes: rating, material, corrosion allowance, schedule, end connections, temperature range, the
pressure–temperature limits and a valve code per valve type.

- **Starter classes** — A1 carbon steel 150#, B1 carbon steel 300#, S1 / S3 stainless 316 150# / 300#, P1 PVC-U PN10 and
  H1 hygienic tube — can be added in one click, or by picking the code in a line's Spec field. They are **typical
  examples with rounded limits**, marked *example*: replace them with your company's piping classes before relying on
  the results. **Import… / Export…** read and write the classes as `.json`, so one file can serve every project.
- Select a line: the **Piping class** section takes its **design pressure**, **design temperature** and **minimum design
  temperature**, and says at once whether they are within the class limits. The line list uses these values (and the
  hydrotest pressure, 1.5 × design) in place of the equipment's.
- **Wall thickness** (ASME B31.3 §304.1.2, eq. 3a): with a size and design pressure, the section shows the wall the
  line needs — pressure thickness plus corrosion allowance, divided by (1 − mill tolerance) — against the class's
  schedule, for example *Wall: 2.47 mm needed · Sch 40 = 6.02 mm ✓*. Hover it for the formula and the stress used. The
  starter steel classes carry **typical allowable stresses that have not been verified against ASME B31.3 Table A-1**:
  check them against your edition. Published values for 316/316L disagree, so the lower ones are used. Classes without a
  stress table (PVC, hygienic tube) are not checked, and neither are lines above 482 °C or with a schedule outside the
  pipe table — the app never guesses one.
- **Flange rating** (ASME B16.5): when a class has a rating of 150#, 300# or 600# and a flange material group (1.1 carbon
  steel, 2.2 stainless 316, 2.3 stainless 304L / 316L), its limits and the line's design conditions are also checked
  against the flange rating, up to about 450 °C. A 2 % margin allows for rounding between the psi and bar tables. The
  tables come from public web pages, not the standard itself. Classes you made before this check have no group: set it
  in the class editor to switch the check on.
- Select a valve: the section shows its class and **valve code** (for example `GA-A1` for a gate valve in A1).
- **Check** (`Alt+K`) adds six rules: *design conditions above class rating* (error), *pipe wall too thin* (error), *class limits above flange rating* (error), *spec break not shown* (two
  classes meet at a valve, fitting or branch without a Spec Break symbol), *piping class not defined* (with a one-click
  fix when a starter class has that code) and *valve type not in piping class*.

### Calculations

Select an item; the Calc tab shows its inputs (empty fields use the value in grey, taken from the connected lines and
equipment), big-number results, warnings, the **assumptions** used, and the **formulas with your numbers substituted**.

| Item | What is calculated |
|---|---|
| Line | velocity, Reynolds number, Darcy friction factor (Colebrook-White), Δp per 100 m and over the equivalent length (Darcy-Weisbach), ρv², erosional velocity (API RP 14E), status against the limits of the service, recommended size and a size comparison table |
| Pump | suction / discharge pressure from the source and destination vessels (operating pressure and liquid level set on the vessel), line friction, control valves and equipment Δp on the way, differential head, NPSH available (vs NPSHr), hydraulic and shaft power, standard motor size |
| Control valve | Kv / Cv at normal and maximum flow (IEC 60534 simplified, liquid and gas), choked flow / cavitation / flashing check, body size and travel (equal %) |
| Relief valve | required orifice area to API 520 Part I (gas critical / subcritical, saturated steam, liquid with viscosity correction), API 526 letter D…T and body, utilisation; relieving rate and set pressure default from the inlet line / protected vessel |
| Heat exchanger, jacket | duty of each side Q = ṁ·cp·ΔT (+ latent heat on condensing / evaporating sides), heat balance, LMTD, temperature cross, typical U and area (+20 %), utility estimate when only one side is known |
| Vessel, tee | mass balance in = out (per side for exchangers / jackets); a tee whose branches draw more than arrives is an error |

**Size all lines** (`Alt+Shift+Z`) lists every line with a flow, its current velocity and status and the recommended
nominal size (DN or NPS, per schedule) — too-fast and high-Δp lines are ticked; change any size and apply all in one
undo step (the size in line numbers such as `25-GL-101-S1` is updated too).

**Units:** the SI / US switch in the Calc tab (or *Process ▸ US units*) changes every input, result, table and report;
it is saved with the drawing.

### Results elsewhere

- **Check tab:** process rules *Line velocity*, *Line pressure drop*, *Line size missing*, *Mass balance*, *Stream phase*
  (flashing liquid, wet steam), *Pump NPSH / head*, *Control valve sizing*, *Relief valve sizing*, *Heat exchanger
  balance* and *Stream fluid*. Line size issues have a one-click *Resize to …* fix. They also feed the design review.
- **Properties panel:** a *Process data* section shows the key results of the selected line or equipment.
- **Datasheet of selection…** — a preliminary datasheet (HTML, print / PDF) of a line, pump, control valve, relief valve
  or exchanger. **Write results to item data** copies FLOW / HEAD / POWER / NPSHA (pumps), DUTY / AREA (exchangers),
  body size (control valves) and set pressure (relief valves) into the item's data fields, so they appear in the
  equipment header, equipment table and reports.
- **Calculation report…** — stream table, line sizing, pumps, valves, relief devices, exchangers, mass balance, warnings
  and the calculation basis, as HTML to download or print to PDF. **File ▸ Reports ▸ Stream Table (H&MB)** exports the
  streams as CSV.
- **Mass balance…** lists every equipment item and tee with in / out flows and the difference.

Data model (for developers): stream data lives in `pipe.props.proc` (the same object on every piece of a line run),
equipment inputs in `component.props.proc`, settings in `doc.settings.procdata = {units, sch, mat, lenSuction,
lenDischarge, lenLine}`; blocks `streamTable` / `streamFlag` are normal block items. Older drawings open unchanged; a
migration hook cleans damaged values. Code: `js/procdata-lib.js` (`PID.ProcCalc`, pure calculations and fluid
library), `js/procdata.js` (`PID.ProcData`, network analysis, blocks, Check rules, commands), `js/procdata-ui.js`
(`PID.ProcUI`, Calc tab, overlay, dialogs, reports) and `css/procdata.css`.

## 16. Engineering documents

**Documents** menu (or the **Documents** toolbar button, `Alt+Shift+O`) opens the *Document center*: the complete
engineering document package of the project, generated from every sheet of the drawing and its process data
(section 15), shown as printable paper and kept in step with the drawing.

| Document | Code | What is in it |
|---|---|---|
| Cover & document register | REG | Cover sheet (company, client, project, unit, reference P&IDs, revision history) and the register of every document with number, revision, date, status, pages and item count |
| Equipment datasheets | EDS | One sheet per equipment item: service, type, design code, design / operating P and T, fluids, material, insulation, performance (pump head, NPSH, power, exchanger duty when process data exist) and a nozzle schedule built from the ports and the connected lines (size, spec, line no., connected to, fluid) |
| Instrument index | IIX | ISA-style index: tag, loop, function, service, line / equipment, P&ID no., location, signal, I/O type, range, set points / alarms, remarks (fail positions, missing signal lines) |
| Instrument datasheets | IDS | One sheet per field instrument, control valve and relief valve, with process conditions from the stream data |
| Loop diagrams | LD | One loop sheet per control / monitoring / trip loop: an ISA-5.4 style diagram (field — junction box — control room) with transmitter → controller → final element, signal types, terminals, plus the loop data and wiring table (JB and cable numbers) |
| Valve list | VL | Every valve: type, size, line, service, spec, actuator, fail and normal position, operating P / T, Cv |
| Line list | LL | Line no., size, spec, fluid, phase, from / to, operating and design P / T, flow, insulation, test pressure |
| Tie-in list | TIL | Battery-limit connections, off-page connectors and tie-in points with direction, line data and status |
| HAZOP worksheet | HAZ | Nodes from the main lines and vessels; guide words NO / MORE / LESS / REVERSE / OTHER THAN with causes, consequences, safeguards (the instruments, relief and check valves actually drawn), severity × likelihood risk rank (colour coded, with a 5 × 5 risk matrix) and recommendations |

**Editing.** Click any cell or value and type: `Enter` moves down, `Tab` / `Shift+Tab` to the next / previous cell,
`Shift+Enter` adds a line, `Esc` cancels. Edited values are tinted with a blue corner mark and win over the generated
value even when the drawing changes; right-click a cell → *Revert to generated value*. Right-click a row to insert,
duplicate, exclude / restore or delete rows (HAZOP: *Add deviation to this node*) or to *Show on drawing*; datasheet and
loop pages have the same actions above each page. *Revert…* discards every manual change of a document. Every edit is
one undo step (`Ctrl+Z` / `Ctrl+Y` work inside the Document center too) and is saved with the project.

**Numbering and title blocks.** *Package settings…* sets company, client, project, project no., unit, the document
number prefix (numbers become `PREFIX-CODE-001`, e.g. `100-LL-001`), revision, issue date, status (PRE / IFR / IFA /
IFD / IFC / As built), prepared / checked / approved and the paper size. Empty fields use the drawing's title block.
Click the number chip next to a document's name to give that document its own number, revision, date or status.

**Print / Save as PDF** (`Ctrl+P` in the Document center) prints the open document, *Print package / PDF* the whole
package: every page has the title block (repeated on each page of long lists), an approval footer and "Page n of N";
lists are landscape, datasheets portrait — choose *Save as PDF* as the printer.

**Excel and CSV.** *Excel* writes a real .xlsx workbook (no add-ins or libraries needed) with a header block, styled
column headings, frozen panes, filters, print titles, page setup and header / footer; *Export package to Excel*
puts every document on its own worksheet. *CSV* exports the open document (datasheets: one row per item).

**HAZOP with Claude.** *Enrich with Claude* (HAZOP toolbar, or *Documents ▸ Enrich HAZOP with Claude…*) sends the
drawing summary and the worksheet to Claude with your own API key (Tools ▸ Assistant settings). Claude adds specific
causes, consequences, safeguards, recommendations, risk ranking and missing deviations; the additions arrive as one undo
step and the rows are marked *AI*. Without a key the worksheet stays fully usable — it is pre-filled offline.

Data model (for developers): everything is stored in `doc.settings.docs = {v, meta, edits, extra, hidden, ai}` —
`edits[type][rowKey][col]` (datasheets: `edits[type][itemKey][field]`, nozzle cells `noz:port:col`), user / Claude rows in
`extra[type]`, excluded rows / items in `hidden[type]`, package metadata in `meta`. Projects without it open unchanged; a
migration hook keeps it well-formed. Code: `js/docs-gen.js` (`PID.DocsGen`, pure generators), `js/docs-xlsx.js`
(`PID.XLSX`, zip + SpreadsheetML writer), `js/docs.js` (`PID.Docs`, Document center, editing, print, exports, Claude)
and `css/docs.css`.

## 17. Data exchange: DEXPI, DXF, 3D models, trace underlays and backups

Everything is under **File ▸ Export** (also the toolbar's **Export** button) and **File ▸ Import**. All of it works
offline, in the browser, with no plug-ins.

### DEXPI / Proteus XML (`Alt+Shift+X` export, `Alt+Shift+I` import)

**Export** writes the active sheet as a DEXPI 1.3 plant model in Proteus XML (ProteusPIDSchema 4.1), the neutral P&ID
exchange format read by AVEVA, Smart P&ID / SmartPlant, COMOS, Plant 3D and DEXPI tools:

| On the drawing | In the DEXPI file |
|---|---|
| Equipment (pumps, vessels, exchangers, columns …) | `<Equipment>` with its DEXPI class (CentrifugalPump, TubularHeatExchanger, Tank …), tag, description and one `<Nozzle>` per connected port |
| Process lines | `<PipingNetworkSystem>` per line number with `<PipingNetworkSegment>` per run: centre lines, the valves, fittings and in-line elements on it, tees, size / spec / fluid / insulation and `<Connection>` from / to nozzles or components |
| Off-page connectors and flags | `<PipeConnectorSymbol>` PipeOffPageConnector with its reference |
| Instruments | `<ProcessInstrumentationFunction>` (category, functions, number, location), the measuring line and signal lines (`InformationFlow`, electrical / pneumatic / …) and an `<InstrumentationLoopFunction>` per loop including its control valve |
| Title block | `<Drawing>` attributes (number, title, subtitle, revision, sheet …) |

The export dialog shows the counts before you save. **Include P&ID Designer attributes** (on by default) adds symbol,
orientation, label and line-style details in a separate attribute set so this app re-opens the file exactly; other
tools simply ignore them. **Import** reads DEXPI / Proteus files from any tool: equipment, nozzles, piping components,
connectors, instruments, signal lines and connections become symbols and connected lines. Choose **Keep file geometry**
(positions and centre lines from the file), **Lay out again** (AutoDraw places the equipment and routes every line from
the connections alone — for files without coordinates or with a poor layout) or **Automatic**, and open it as a new
project or in place of the current drawing. An export → import round trip reproduces every item and every connection.

### AutoCAD DXF (`Alt+Shift+D`)

An AutoCAD R12 ASCII DXF of the active sheet in millimetres, 1:1 on paper (the sheet's lower-left corner is 0,0). It
opens in AutoCAD, LibreCAD, DraftSight, BricsCAD, QCAD and most CAD viewers. One layer per item type: `PID-EQUIPMENT`,
`PID-VALVES`, `PID-INSTRUMENTS`, `PID-FITTINGS`, `PID-CONNECTORS`, `PID-SYMBOLS`, `PID-LINES-PROCESS`,
`PID-LINES-UTILITY`, `PID-LINES-SIGNAL`, `PID-TAGS`, `PID-LINE-NUMBERS`, `PID-SYMBOL-TEXT`, `PID-TEXT`, `PID-ANNOTATION`,
`PID-TABLES`, `PID-REVISION`, `PID-SHEET`, `PID-SHEET-TEXT`. Each layer of your own becomes a DXF layer too: *Phase 2* is
`PID-U-PHASE-2`. Layers that are hidden or do not print are left out, and the dialog says how many items. Options:

- **Symbols as blocks** (one BLOCK per symbol, inserted with rotation and mirroring; invisible TAG / SYMBOL /
  DESCRIPTION attributes for CAD data extraction) or **exploded geometry** (plain lines, arcs and polylines).
- Sheet frame, title block and legend on / off; process line widths as polyline widths; colour-coded layers (a fixed
  colour for each `PID-*` layer, for your own layers the CAD colour nearest to theirs).
- Line jumps, dashed signal lines (own line types per dash pattern), arrow heads and filled marks are kept; text uses
  Arial, upright and aligned as on the sheet.

Before saving, the dialog runs a structure check of the file (sections, tables, blocks, polyline / attribute sequences
and every layer, line type, text style and block reference) and lists the layers with their entity counts.

### 3D model: glTF, GLB and OBJ

**Export ▸ 3D model** saves the 3D plant layout (the same model as View ▸ 3D plant layout) as **glTF 2.0** (.gltf with
the data embedded), **binary glTF** (.glb, smallest) or **Wavefront OBJ + MTL** (zipped) — for Blender, SketchUp,
Navisworks, Unity, Unreal, three.js or any 3D viewer. Y up, metres. Each item is its own object named by its tag (P-101,
R-100, FV-201, line numbers), with its pivot at the item's footprint; materials keep the colours, metal and roughness of
the 3D view. Instrument signal lines can be included as line geometry. The files are written by the app itself (no
converter) and checked for consistency before download.

### Trace underlay: redraw an old P&ID (`Alt+Shift+U`)

**File ▸ Import ▸ Underlay to trace** places an existing drawing — SVG, PNG, JPG, WebP, GIF or BMP, e.g. a scanned or
exported old P&ID — under the sheet as a locked, semi-transparent background, so you can draw the new P&ID on top of it.

- It sits above the paper and below the grid and your drawing, never catches clicks and is **never exported or
  printed** (SVG, PNG, PDF, DXF, DEXPI and the 3D model leave it out).
- The **Underlay** chip at the bottom left of the canvas shows / hides it and opens its settings: opacity, colour
  (*Original*, *Grey* or *Blue ink* — dark lines turn blue so they are easy to tell from your own black lines), scale in
  percent, rotate by 90°, fit to the sheet or to the drawing frame, replace and remove.
- **Move / scale…** (also *View ▸ Trace underlay*) unlocks it: drag to move, drag a corner to scale (Alt = from the
  centre), arrow keys nudge (Shift ×10); Enter, Esc or a click outside locks it again.
- Each sheet of a project has its own underlay. It is saved with the project in this browser (not inside the drawing,
  so undo and project files stay small) and travels with the full backup below.

### Backup and restore of everything (`Alt+Shift+K`)

**File ▸ Export ▸ Backup of all projects (.zip)** writes one zip file with every project in this browser — all sheets,
saved versions and revisions, activity logs, trace underlays — and your component library, plus a `manifest.json` and
a `README.txt`. Each `projects/*.pid.json` inside can also be opened alone with *File ▸ Import ▸ Project file*.
**File ▸ Import ▸ Restore backup** lists the projects in a backup (projects that already exist here are marked); choose
which ones to restore and whether to add them as copies (nothing existing is touched) or replace the projects with the
same id. Components already in your library are kept. The zip reader / writer is built in (deflate where the browser
supports it, CRC-checked).

Code (for developers): `js/exchange.js` (`PID.Exchange`: commands, menus, dialogs, zip writer / reader, XML helpers,
backup / restore), `js/exchange-dexpi.js` (`PID.Exchange.DEXPI`: `build`, `parse`, `toDoc`, `topology`),
`js/exchange-dxf.js` (`PID.Exchange.DXF`: `build`, `validate`, `parse`), `js/exchange-3d.js` (`PID.Exchange.Model3D`:
`gltf`, `glb`, `obj`, `validateGLTF`), `js/exchange-underlay.js` (`PID.Underlay`) and `css/exchange.css`. No fields are
added to the drawing JSON; underlays live in the browser store under `underlay:<projectId>`.

## 18. Insight tools: visual version diff, revision clouds and 3D walkthrough

### Compare versions on the sheet (`Alt+Shift+F`)

**File ▸ Compare & revision clouds ▸ Compare versions on the sheet…** (or *Show changes on the sheet* in a version's
*More actions* menu in the Versions tab) overlays the differences between two states of the drawing directly on the
sheet:

- **From / To** can be the current drawing, any saved version or issued revision, or a project file (`.pid.json`);
  the swap button exchanges them. When *To* is not the current drawing it is shown read-only in place of the sheet.
- **Added** items are drawn green, **removed** items as red dashed ghosts, **changed** items orange (pure moves and
  reroutes dashed); unchanged items fade (*Fade unchanged*, *Ghosts* toggles). Click the colour chips to filter.
- The dock lists every change per tag with its property changes (before → after: tag, size, position, connections,
  data fields…). **N / P** (or ↓ / ↑) step through the changes; each step zooms to the change and pulses it. Click a
  change on the sheet to inspect it, double-click to edit the item, drag to pan, `Esc` closes.
- **Changes since last revision** compares the last issued revision with the current drawing in one click.

### Revision clouds and delta triangles

- **Cloud changes…** draws revision clouds with a delta triangle (revision code) around the current changes. Changes on
  layers that are hidden or do not print get no cloud; the dialog says how many. Items that print now and did not in the
  version you compare with, because their layer was switched on, get a cloud as well. The dock lists what a switched
  layer adds to or takes from the print under *Sheet, title block and layers*.
- **Issue revision with clouds…** (also in the compare dock) issues the next drawing revision — revision table row,
  title-block revision and a saved revision version — and clouds everything that changed since the previous revision
  (or the last saved version) in the same undo step; options: include moved items, remove clouds of earlier revisions.
- Clouds belong to the sheet: they print and export with it (SVG, PNG, PDF), are undoable and travel with versions.
  **Show revision clouds** hides them, **Remove revision clouds…** deletes them.

### 3D tour and movie

Press **Tour** beside **P&ID / 3D**. The camera flies round the plant and stops at up to eight pieces of equipment, with a
caption for each. `Space` pauses, the slider jumps to any moment, dragging the picture pauses and lets you look around, `Esc`
goes back to 3D. **Record movie** plays the tour once and saves it as a video (MP4, or WebM where the browser cannot make
MP4). Keep the window in front while it records. This works offline. It is not the **Guided tour** in the Help menu, which
explains the screen.

### 3D insight: walk, measure, clash check, plot plan

The insight bar at the top right of the 3D view (and **View ▸ 3D insight**) adds:

| Tool | Key in 3D | Command shortcut | What it does |
|---|---|---|---|
| Walk through | `W` | `Alt+Shift+W` | First-person walk at 1.7 m eye height: `W A S D` / arrows move, drag to look, `Q` / `E` turn, `Shift` runs, `Enter` locks the mouse for free look (crosshair; click selects what it points at). You cannot walk through equipment, rack columns or supports (stairs and ladders are ignored). The minimap (bottom right) shows the plant, your position and view cone — click it to walk there; double-click an item to walk up to it. |
| Plot plan | `P` | `Alt+Shift+P` | Top orthographic view with equipment footprints, centre lines, E / N coordinates, edge-to-edge spacing dimensions (red when below the minimum clearance), overall plot dimensions, pipe racks, north arrow and scale bar. Pan / zoom; **Export SVG** saves a titled plot plan drawing. |
| Measure | `M` | `Alt+Shift+M` | Click two points (surfaces or ground): distance plus horizontal / vertical components, several measurements, live rubber band. |
| Clash check | `C` | `Alt+Shift+J` | Pipes through equipment (own nozzle connections excluded), pipes through each other (tees excluded), overlapping equipment and spacing below the minimum clearance. Numbered markers in 3D; click a row (or a marker) to fly there and select both items in the P&ID; ↑ / ↓ step; CSV report. |
| X-ray | `X` | — | See-through equipment to check what is behind or inside. |
| Section cut | `K` | — | Cut plane along X, Z or at an elevation with a slider and a flip button. |
| Tag labels | `L` | — | Show / hide 3D labels. |
| Pipe racks & supports | — | — | Steel pipe racks (H-section columns, beam tiers, stringers, bracing, pedestals, pipe shoes) along elevated pipe corridors and T-post / stanchion supports elsewhere. Tall vessels get platforms and caged ladders, manual valves handwheels. |

The single-letter keys work while the 3D view has the focus; `Esc` closes the last opened tool (measure, section, clash
list) and then leaves walk / plot plan. Settings (minimap, minimum clearance, which clash checks run, steel on / off)
are remembered in this browser. None of the 3D tools change the drawing.

Code (for developers): `js/diff.js` (`PID.Diff`: `start`, `stop`, `compute`, `step`, `issueRevision`, `placeClouds`,
`cloudBoxes`; `sheet.revClouds = [{id, rev, x, y, w, h}]` and `sheet.showRevClouds` are normalised by a migrate hook,
old drawings open unchanged) with `css/diff.css`, and `js/walk3d.js` (`PID.Walk3D`: `setMode('walk' | 'plan' |
'orbit')`, `clashCheck`, `plotData`, `exportPlan`, `toggleMeasure`, `toggleXray`, `toggleSection`) with
`css/walk3d.css`, built on the plant data exposed by `js/view3d.js` (`_state().plant`: `pipes3`, `obstacles`).

## 19. AI tools: image / sketch to P&ID, voice, control templates, explain

Four additions to the Assistant and the palette. Everything is in **Tools ▸ AI tools**, **Insert ▸ Control template**,
the command palette and the right-click menus.

| Command | Shortcut | What it does |
|---|---|---|
| Image / PDF to P&ID… | `Alt+Shift+A` | Attach a photo, scan, screenshot or PDF to the Assistant; Claude redraws it as an editable P&ID |
| Sketch to P&ID… | — | Draw a rough sketch with the mouse / pen and send it the same way |
| Dictate to the Assistant | `Alt+Shift+S` | Speak instead of typing (microphone button in the message box) |
| Read replies aloud | — | Speaker button in the Assistant header |
| Explain this drawing | `Alt+Shift+E` | Plain-language walkthrough of the open sheet |
| Explain selected item | right-click ▸ **Explain this item** | What an item is, what it does and how it connects |
| Control template… | `Alt+Shift+Q` | Insert a control loop or station typical |

`Alt+Shift+A` and `Alt+Shift+S` also work while you are typing in the Assistant's message box.

### Image, PDF or sketch → editable P&ID

- In the **Assistant** tab, click the **paper clip** next to the message box and pick **Image or PDF…** — or paste an
  image with `Ctrl+V` in the message box, or drag a file onto the Assistant panel. PNG, JPG, WebP, GIF, BMP and PDF are
  accepted (export iPhone HEIC photos as JPG first). **Draw a sketch…** opens a sketch pad (pen, labels, eraser, undo):
  boxes for equipment, lines for pipes, circles for instruments, and label them (T-101, P-101, LIC …).
- The attachment shows above the message box with its size. The message is pre-filled with *Recreate this drawing as
  an editable P&ID* — change it if you like ("add this to the open drawing", "only the cooling water part", "use tag
  numbers 200+"), then press **Send**.
- **With a Claude API key** the image goes to Claude (large images are scaled to 1568 px; PDFs are sent as documents).
  Claude reads the equipment, tags, line numbers, valves and instrument bubbles and answers with the usual preview card:
  **Draw**, **Add to drawing** or **Discard**. Everything that is drawn is normal, editable P&ID content — one undo
  step. Assumptions (illegible text, ambiguous connections) are listed in the reply.
- **Without a key** the Assistant explains that reading images needs Claude and offers **Trace under the sheet**: the
  image is placed under the drawing as a locked, faded trace layer (see *Trace underlay* above) so you can redraw it by
  hand. The **Trace** button on the attachment does the same at any time; after Claude has redrawn an image,
  **Trace original under the sheet** lets you compare the result with the original.
- Only a small thumbnail is kept in the chat history; the full image stays in memory for this session and is sent
  nowhere except to api.anthropic.com, and only when you press Send with your own key.

### Voice

- Click the **microphone** in the message box (or `Alt+Shift+S`) and speak. The words appear in the message box as you
  speak; a red bar above it shows the live transcript, the **language** (English US / UK / India / Australia, Hindi,
  Marathi, Gujarati, Bengali, Tamil, Telugu, Kannada, Malayalam, Punjabi, Urdu, Arabic, German, Spanish, French,
  Italian, Dutch, Polish, Portuguese, Russian, Turkish, Swedish, Indonesian, Malay, Thai, Vietnamese, Chinese, Japanese,
  Korean), an **Auto-send** switch and **Done**. Right-click the microphone for the language list. Say "send it" at the
  end to send straight away; `Esc` stops.
- The offline rules understand English. With a Claude key you can dictate in any of the languages.
- **Spoken replies:** the speaker button in the Assistant header reads new replies aloud in the chosen language
  (right-click it for **Voice settings**: language, voice, speaking rate, auto-send). Explanations also get a
  **Read aloud** button.
- Dictation uses the browser's speech recognition (Chrome and Edge; it needs an internet connection and microphone
  permission there). In browsers without it the microphone button is not shown; if speech output is missing too, the
  speaker button is hidden.

### Control templates

The **Templates** section of the palette (and **Insert ▸ Control template**, `Alt+Shift+Q`) inserts ready-made
typicals, fully tagged and connected, as one undo step:

- **Control loops:** simple feedback (flow, temperature, pressure, level, analysis), cascade, split-range, ratio,
  feed-forward + feedback, override / selector.
- **Stations:** control valve station (block valves, bypass globe valve, drain), pump station (duty / standby pumps
  with suction strainers and valves, check valves, discharge pressure gauges), PSV station (inlet / outlet isolation,
  spare), steam trap station (strainer, trap, isolation, bypass, test valve), sample point.

Click a tile to insert it (on the selected line or equipment when that fits, else beside the drawing), drag it onto a
line, a vessel or empty space, or right-click it ▸ **Insert with options…**: the dialog shows a preview and lets you
choose the controlled variable, where the controllers sit (panel, DCS, field), the valve fail position and, for PSV
stations, the discharge destination and set pressure. In the Assistant, phrases such as *add a cascade
control on R-201 temperature*, *put a control valve station on line 50-P-101*, *add a duty/standby pump station to
P-101* or *add a PSV station to V-101* produce an edit card with a preview first.

### Explain this drawing / this item

- Ask *explain this drawing* (or *what does this P&ID show?*), press `Alt+Shift+E`, or right-click empty sheet space ▸
  **Explain this drawing**. The answer covers the main equipment and what each does, how the material flows (from the
  feeds through valves and equipment to the products), every control loop in words (what is measured, which controller,
  which valve moves and how it fails), protection (relief devices, alarms and trips, interlocks, check valves, fail-safe
  positions), utilities and open points (unconnected lines, missing tags and line numbers, checker findings).
- Right-click an item ▸ **Explain this item**, or ask *explain FV-101*, *what is P-100*, *explain 25-GL-102-S1* or
  *explain the selection*: the ISA-5.1 letters decoded (PDIC = pressure differential indicating controller), what the
  item does, where it sits, its loop and signals, its data and what the drawing checker says about it. Line numbers are
  decoded too (size, fluid code, sequence, piping class).
- This works offline. With a Claude key Claude writes a richer explanation from the same facts (falling back to the
  offline text when it cannot be reached). **Show on sheet** selects and zooms to the items mentioned.

Code (for developers): `js/ai/templates.js` (`PID.Templates`), `js/ai/explain.js` (`PID.Explain`: `drawing(doc)`,
`item(doc, id)`, `decodeFn`), `js/ai/vision.js` (`PID.Vision`: `attach`, `openSketch`, `placeUnderlay`; uses
`PID.AIClaude.toolCall({content})` with an image / document block and the `draw_pid` tool) and `js/ai/voice.js`
(`PID.Voice`: `start`, `stop`, `speak`, `settings`) with `css/aiplus.css`. They plug into the Assistant through
`PID.Chat.hooks` (handlers / renderers) and the `chat:build` event; started by the `AIPlus` module in `js/app.js`.
Nothing new is stored in the drawing JSON.

## 20. For developers: tests

```
npm install            # once: the test runner (Playwright); the app itself has no dependencies
npm run test:unit      # calculations, model migration, offline file list, model list — a few seconds, no browser
npm run test:e2e       # the app in a real browser (Edge locally, Chromium on CI)
```

Every push and pull request runs both on GitHub Actions (`.github/workflows/test.yml`). See ARCHITECTURE.md §17.

