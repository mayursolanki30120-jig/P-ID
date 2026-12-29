# P&ID Designer — Architecture & Module Contracts

A zero-dependency, offline, single-page web app for drawing Piping & Instrumentation Diagrams.
Open `index.html` directly from disk (file://) — **no build step, no ES modules, no CDN**.

Layout: **left** = component palette · **center** = drawing sheet · **right** = Properties / History / Versions tabs.
Features: ISA-5.1 / ISO 10628 style symbol library (~150 symbols), pipes & signal lines, sheet with border + title block +
revision table + auto legend, project manager, undo/redo, persistent versions & activity log, custom **Component Designer**,
SVG / PNG / Print-PDF / JSON export, CSV reports.

---------------------------------------------------------------------------------------------------------------------

## 0. Ground rules for every module

* Plain ES2020 JavaScript, **classic `<script>` tags**, everything under the global `window.PID` namespace.
  Each file is an IIFE: `(function (PID) { 'use strict'; ... PID.Foo = Foo; })(window.PID);`
* A module may only touch `PID.*` core APIs (core.js / model.js / render.js) **at load time**. Everything that needs
  other modules happens in its `init()` (called by app.js in a fixed order, see §11). Always guard optional
  dependencies: `if (PID.Export && PID.Export.svgString) ...`.
* No external network resources (fonts, CDNs, images). System font stack only.
* Each module owns its own files and **never edits another module's file**. Each UI module owns its own CSS file.
* World units = CSS px at 96 DPI at 100 % zoom (1 mm = 3.7795 units). Grid = 10 units.
* All user-visible mutations of the drawing go through the `Doc` API (§3) and every completed user action ends with
  exactly one `doc.commit(label)` (this is what creates an undo step + activity-log entry + autosave).
* Never use `alert/confirm/prompt` — use `PID.UI.*` dialogs.
* Keyboard shortcuts are dispatched centrally by app.js via `PID.Commands` (§2.5); modules register commands.
* Code style: 2-space indent, semicolons, single quotes, small focused functions, brief comments where non-obvious.

## 1. File layout & load order (index.html)

```
index.html
css/base.css        foundation  – tokens (light+dark), layout grid, buttons, inputs, tabs, modal, menu, toast
css/editor.css      editor      – canvas, overlay, handles, inline text editor
css/pipes.css       pipes       – pipe tool / handle styles (linked by index.html — create it, even if nearly empty)
css/palette.css     palette
css/properties.css  properties
css/history.css     history/projects/versions UI
css/designer.css    designer
css/app.css         app shell   – menubar, toolbar, statusbar, resizers, dialogs specific to shell
js/core.js          foundation  – PID namespace, utils, Emitter, bus, Geom, Symbols registry+renderer, LineTypes, SheetSizes, UI helpers, Commands, icons
js/model.js         foundation  – Doc class + item factories + tag numbering
js/render.js        foundation  – item → SVG rendering (components, pipes, text, shapes, blocks via Sheet)
js/symbols/valves.js
js/symbols/equipment.js
js/symbols/vessels.js
js/symbols/instruments.js
js/symbols/piping.js
js/sheet.js         sheet frame / title block / revision table / legend panel / equipment header / block items
js/store.js         IndexedDB persistence
js/history.js       undo/redo, history panel, versions, revisions, activity log
js/projects.js      project manager + project lifecycle
js/editor.js        canvas, viewport, selection, select/pan/place/text/shape tools, clipboard, context menu
js/pipes.js         pipe tool, routing, pipe editing handles, follow-on-move, inline insert/split, heal
js/palette.js
js/properties.js
js/designer.js      custom component designer
js/export.js        SVG/PNG/print/JSON/CSV reports
js/sample.js        sample projects (PID.Samples: 'bioreactor', 'storage-tank'; see §14)
vendor/three.min.js three.js r158 classic build (MIT, vendor/LICENSE) — only used by view3d.js        (see §15)
js/view3d.js        PID.View3D  – 3D plant layout generated from the doc (css/view3d.css)
js/ai/autodraw.js   PID.AutoDraw – topology JSON → laid-out doc items, one commit
js/ai/rules.js      PID.AIRules  – offline structured-English parser → topology
js/ai/claude.js     PID.AIClaude – Messages API client (user's own key) → topology / question / edit ops / review / text
js/ai/edit.js       PID.AIEdit   – edit ops on the open drawing: validate / dry-run preview / apply as one commit  (§15.7)
js/ai/review.js     PID.AIReview – design review (offline checklist + HAZOP rows, or Claude), report export      (§15.8)
js/chat.js          PID.Chat     – Assistant tab (css/chat.css)
js/lint.js          PID.Lint     – drawing checker, 'Check' tab (css/lint.css)                                    (§15.9)
js/app.js           bootstrap, menubar, toolbar, tabs, statusbar, shortcuts, theme
```
CSS order: base, editor, pipes, palette, properties, history, designer, app, **view3d, chat, lint**. This list shows the
foundation; the complete load order of the integrated product (every feature module) is in **§16.1**.

## 2. core.js

### 2.1 Basics
```js
PID.version = '1.1.0-test.1'
PID.uid(prefix='i') -> 'i_lq3k9x_4f2a'            // unique id
PID.clone(obj) -> deep clone (JSON-safe)
PID.debounce(fn, ms), PID.throttle(fn, ms)
PID.escapeHTML(s), PID.fmtDate(ts) -> '2026-10-21 14:05', PID.fmtRelative(ts) -> '5 min ago'
PID.clamp(v, a, b), PID.round(v, step=1)
PID.MM = 3.7795275591                              // units per mm
class PID.Emitter { on(evt, fn) -> unsubscribe fn; off(evt, fn); once(evt, fn); emit(evt, ...args) }
PID.bus = new PID.Emitter()                         // global event bus (see §12)
PID.app = { doc: null, project: null }              // filled at bootstrap / project open
PID.svgNS = 'http://www.w3.org/2000/svg'
PID.svg(tag, attrs={}, children=[]) -> SVGElement   // attrs with null/undefined skipped
```

### 2.2 Geometry — `PID.Geom`
```js
// 2x3 affine matrices as [a,b,c,d,e,f] (same meaning as SVG matrix())
identity(), multiply(m1, m2), translate(tx,ty), rotate(deg, cx=0, cy=0), scale(sx, sy=sx), invert(m), apply(m, x, y) -> {x,y}
toSVG(m) -> 'matrix(a,b,c,d,e,f)'
itemMatrix(item, def) -> matrix local-symbol -> world for a component:
     translate(x,y) · rotate(rot) · scale(scale*(flipX?-1:1), scale*(flipY?-1:1)) · translate(-w/2,-h/2)
rotateDir(dir, item) -> 'N'|'E'|'S'|'W'|'any'       // port direction after flip+rotation (rot multiples of 90; others rounded)
dirVector(dir) -> {x,y}                              // N = {0,-1}, E = {1,0} ...
bboxOfPoints(pts) -> {x,y,w,h}; unionBox(a,b); expandBox(b, pad); boxContains(b, pt); boxesIntersect(a,b)
dist(a,b); distToSegment(p,a,b) -> {d, t, x, y}       // projection info
segmentIntersection(a,b,c,d) -> {x,y,t,u} | null
snap(v, grid); snapPt(pt, grid)
simplifyPolyline(pts) -> pts without duplicates and collinear middle points
polylineLength(pts); pointAtLength(pts, len) -> {x,y,angle,seg}; longestSegment(pts) -> {i, a, b, len, horizontal, vertical}
parsePath(d) -> [{cmd, args}] absolute; transformPath(d, m) -> d (handles M L H V C S Q T A Z, abs+rel; arcs with uniform scale)
pathBBox(d) -> approx bbox (control-point hull is acceptable)
```

### 2.3 Symbols — `PID.Symbols`

**Symbol definition** (used identically for built-in and custom symbols, and by the Designer):
```js
{
  id: 'valve.gate',               // unique. Built-ins: '<group>.<name>'. Custom: 'custom.<uid>'
  name: 'Gate Valve',
  category: 'Valves',             // palette category (see order below)
  keywords: ['isolation','block'],
  w: 40, h: 20,                   // local box (0,0)-(w,h). Instance (x,y) = world position of box CENTER
  ports: [ {id:'in', x:0, y:10, dir:'W'}, {id:'out', x:40, y:10, dir:'E'} ],
        // dir: 'N'|'E'|'S'|'W'|'any' = direction a pipe leaves the port. kind?: 'process'|'signal'
        // RULE: port offset from box center (x - w/2, y - h/2) must be a multiple of 10 so ports land on the grid.
  inline: true,                   // 2-port in-line item (valve, fitting, inline meter) -> can be dropped onto a pipe to split it.
                                  // ports[0] = upstream (dir W), ports[1] = downstream (dir E), both at the SAME y (the pipe
                                  // centre line — not necessarily the box centre, e.g. actuated valves). Insertion aligns that line to the pipe.
  tagPrefix: 'V',                 // auto-tag prefix ('' = no tag). Tag format `${prefix}-${n}` (n starts at settings.tagStart=101)
  showTag: true,                  // default label visibility for new instances
  labelPos: 'bottom',             // default label position: 'bottom'|'top'|'left'|'right'
  equipment: true,                // listed in equipment header/table/equipment list (pumps, vessels, exchangers ...)
  instrument: true,               // instrument bubble: tag derived from props.fn + '-' + props.loop
  legend: 'Gate valve',           // text for auto legend (defaults to name)
  fields: [ {key:'nc', label:'Normally closed', type:'checkbox', default:false},
            {key:'size', label:'Size', type:'text', default:''},
            {key:'loc', label:'Location', type:'select', options:[['field','Field'],['panel','Main panel']], default:'field'} ],
        // field types: text | number | select | checkbox | textarea | color
  defaults: { fn: 'FIC' },        // default prop values (override field defaults) — used by presets
  shapes: [ ...primitives ],
  custom: true,                   // set by registerCustom
  author?, createdAt?, updatedAt?, description?
}
```
**Primitives** (all coordinates in the local box; numbers may be fractional):
```js
{t:'line', x1,y1,x2,y2}
{t:'rect', x,y,w,h, rx?}
{t:'circle', cx,cy,r}
{t:'ellipse', cx,cy,rx,ry}
{t:'polyline', pts:[[x,y],...]}
{t:'polygon', pts:[[x,y],...]}
{t:'path', d:'M0 0 L10 10 ...'}
{t:'arc', cx,cy,r, a0,a1}               // degrees, 0 = +x, clockwise (screen), drawn from a0 to a1
{t:'text', x,y, text:'M', size:10, anchor:'middle'|'start'|'end', bold?, italic?,
           bind?: 'tag'|'fn'|'loop'|'prop:<key>',   // dynamic text from instance (fn/loop are props)
           upright?: true}                           // default true: text stays upright when instance rotated/flipped
{t:'image', x,y,w,h, href:'data:image/png;base64,...'}
// common optional style keys on every primitive:
stroke: 'currentColor' (default) | 'none' | '#rrggbb'
fill:   'none' (default) | 'currentColor' | 'paper' (sheet white, use to mask lines behind) | '#rrggbb'
sw:     stroke width (default PID.Symbols.STROKE = 1.5)
dash:   '' | 'dashed' (6 3) | 'dotted' (1.5 2.5) | 'dashdot' (8 3 2 3) | raw dasharray string
opacity
when:   'key' (prop truthy) | '!key' (falsy) | 'key=value' | 'key!=value' | 'key=a|b' (any of)   // conditional render
```
Text primitives default `fill:'currentColor'`, `stroke:'none'`, font `Arial, Helvetica, sans-serif`.

**API**
```js
PID.Symbols.STROKE = 1.5
PID.Symbols.CATEGORIES = ['Valves','Actuated Valves','Relief & Regulators','Pumps','Compressors & Blowers','Drivers',
  'Heat Exchangers','Heating & Cooling','Vessels & Tanks','Columns & Reactors','Separators & Filters','Solids Handling',
  'Instruments','Primary Elements','Piping & Fittings','Connectors & Labels','My Components']
register(defOrArray)                 // built-ins; validates basic shape, warns (console.warn) on duplicates/bad ports
get(id) -> def | undefined;  has(id);  all() -> defs;  byCategory() -> [{name, symbols:[defs]}] in CATEGORIES order (+ unknown cats after)
registerCustom(def) -> def (custom:true, category defaults 'My Components'); removeCustom(id); customAll()
search(query) -> defs ranked (name, id, keywords, category)
renderInto(parentG, def, ctx) -> appends primitive elements into parentG (an SVG <g> already transformed by itemMatrix)
       ctx = { props:{}, tag:'', item?: componentItem }   // item used for upright text compensation
thumbnail(def, size=48, opts={padding:4, props}) -> '<svg ...>...</svg>' string, fitted & centred
portsWorld(item) -> [{id, x, y, dir, kind}]           // world coords, dir rotated
port(item, portId) -> {id,x,y,dir} | null
bboxWorld(item) -> {x,y,w,h}                          // transformed symbol box (no label)
evalWhen(when, props) -> bool
validate(def) -> [problems]
missing(id) -> placeholder def (dashed box with '?') used when a symbol is unknown
```

### 2.4 Line types — `PID.LineTypes`
Ordered object; each `{name, width, dash, deco, decoSpacing, color?, group:'process'|'signal'}`:
```
process      Major Process           width 2.5  solid
processMinor Minor Process           width 1.5  solid
utility      Utility                 width 1.5  dash '14 3 3 3'
pneumatic    Pneumatic Signal        width 1    deco 'hash2'  (two short slashes every ~40 units)
hydraulic    Hydraulic Signal        width 1    deco 'L'      (small "L" marks)
electric     Electric Signal         width 1    dash '7 4'
capillary    Capillary Tube          width 1    deco 'x'
electromagnetic Electromagnetic/Sonic width 1   deco 'wave'   (path is drawn as a sine wave)
software     Software / Data Link    width 1    deco 'circle' (small open circles)
mechanical   Mechanical Link         width 1    deco 'dot'    (small filled dots)
connection   Instrument / Process Connection width 1 solid
future       Future Equipment        width 1.5  dash '12 6'
```
`PID.LineTypes.order` = array of keys in the above order. `PID.LineTypes.preview(type, w=60, h=14) -> svg string`.

### 2.5 Commands — `PID.Commands`
```js
register(name, {label, run(args), shortcut?: 'Ctrl+Z' | ['Ctrl+Y','Ctrl+Shift+Z'], enabled?: () => bool,
                checked?: () => bool, icon?: 'undo', group?: 'edit'})
run(name, args) -> bool (false if missing/disabled);  get(name);  all();  has(name)
match(keyboardEvent) -> name | null     // 'Ctrl' matches ctrlKey OR metaKey; keys: 'Delete','Backspace','Escape','Enter',
                                         // 'ArrowUp', 'Shift+R', 'R', '+', '-', '0', '?', 'F2', 'Space' ...
format(shortcut) -> 'Ctrl+Z' display string
```
Command names (owner in brackets; menus reference these — missing ones render disabled):
```
[history]  edit.undo  edit.redo  file.saveVersion  history.issueRevision
[projects] file.new  file.open  file.rename  file.duplicate  file.close
[editor]   edit.cut edit.copy edit.paste edit.duplicate edit.delete edit.selectAll edit.deselect
           edit.rotateCW edit.rotateCCW edit.flipH edit.flipV edit.bringFront edit.sendBack edit.bringForward edit.sendBackward
           edit.alignLeft edit.alignCenter edit.alignRight edit.alignTop edit.alignMiddle edit.alignBottom
           edit.distributeH edit.distributeV edit.lock edit.unlock edit.renumber edit.find
           tool.select tool.pan tool.pipe tool.text tool.rect tool.ellipse tool.line
           view.zoomIn view.zoomOut view.zoomFit view.zoom100 view.zoomSelection view.toggleGrid view.toggleSnap view.toggleJumps
           insert.text insert.note insert.equipmentTable
[pipes]    pipe.reverse pipe.reroute pipe.straighten
[export]   file.exportSVG file.exportPNG file.exportJSON file.importJSON file.print file.reports
[designer] tools.designer tools.editSymbol tools.libraryExport tools.libraryImport
[app]      view.togglePalette view.toggleSidebar view.toggleTheme view.toggleLegend help.shortcuts help.about
```

### 2.6 UI helpers — `PID.UI`
```js
el(tag, attrs={}, ...children) -> HTMLElement   // attrs: class, style (string|object), dataset (object), on<Event> fns, other attrs
icon(name, size=16) -> svg string   // built-in stroke icon set (24x24 viewBox, currentColor). Names (at least):
  select pan pipe text rect ellipse line undo redo rotate-cw rotate-ccw flip-h flip-v trash copy paste cut duplicate
  zoom-in zoom-out fit grid magnet save folder folder-open file-plus download upload image printer history clock layers
  settings plus minus edit x check chevron-down chevron-right chevron-left search sun moon help pen-tool lock unlock
  align-left align-center align-right align-top align-middle align-bottom distribute-h distribute-v eye eye-off tag list
  table note component star more menu sidebar-left sidebar-right git-branch restore compare info alert
modal({title, body: Node|string, buttons:[{label, primary?, danger?, onClick?: () => (false to keep open)}],
       width=480, className, onClose, closeOnBackdrop=true}) -> {el, body, close()}
confirm(message, {title='Confirm', okLabel='OK', danger=false}) -> Promise<boolean>
prompt(message, value='', {title, placeholder, okLabel}) -> Promise<string|null>
form({title, fields:[{key,label,type,options,placeholder,required,rows}], values, okLabel}) -> Promise<values|null>
toast(message, {type:'info'|'success'|'warn'|'error', timeout=2500})
contextMenu(clientX, clientY, items) ; dropdown(anchorEl, items, {align:'left'})
     items: [{label, icon?, shortcut?, disabled?, checked?, danger?, onClick?, children?:items} | '-' ]
closeMenus()
download(filename, data: string|Blob, mime='text/plain')
pickFile(accept='.json') -> Promise<File|null>; readText(file) -> Promise<string>; readDataURL(file) -> Promise<string>
isTyping(event) -> true if focus is in input/textarea/select/contenteditable
```
Modals are mounted in `#modal-root`, menus in `#menu-root`, toasts in `#toast-root`.

## 3. model.js — `PID.Doc` and items

### 3.1 Document JSON (schema 1)
```js
{
  schema: 1,
  sheet: {
    size: 'A3', orientation: 'landscape', width: 1587, height: 1123,    // width/height derived from size unless size='Custom'
    showBorder: true, showZones: true, showTitleBlock: true, showLegend: false, showEquipmentHeader: false,
    titleBlock: { company:'', project:'', title:'PIPING & INSTRUMENT DIAGRAM', subtitle:'', drawingNo:'PID-001',
                  rev:'0', scale:'NTS', date:'YYYY-MM-DD', sheetNo:'1 OF 1', drawnBy:'', checkedBy:'', approvedBy:'', client:'' },
    revisions: [ {rev:'A', date:'2026-10-21', description:'ISSUED FOR REVIEW', by:'', checked:'', approved:''} ],
    abbreviations: [ ['FC','Fail Closed'], ['FO','Fail Open'], ['NC','Normally Closed'], ['NO','Normally Open'], ['SP','Set Point'], ['M','Motor'] ],
    notes: [ 'ALL DIMENSIONS IN MM UNLESS NOTED.' ]
  },
  settings: { gridSize: 10, snap: true, showGrid: true, lineJumps: 'arc' /* 'arc'|'gap'|'none' */, tagStart: 101,
              defaultLineType: 'process', wheel: 'zoom' /* 'zoom'|'pan' */, healOnDelete: true },
  items: [ ...items in z-order (first = bottom) ],
  customSymbols: { 'custom.xyz': def },   // defs of custom symbols used by items (written by toJSON)
  meta: { createdAt, updatedAt }
}
```
`PID.SheetSizes = { A4:[1123,794], A3:[1587,1123], A2:[2245,1587], A1:[3179,2245], A0:[4494,3179],
 'ANSI A':[1056,816], 'ANSI B':[1632,1056], 'ANSI C':[2112,1632], 'ANSI D':[3264,2112] }` (landscape w,h; portrait swaps). Lives in core.js.

### 3.2 Items
```js
// component
{ id, type:'component', symbol:'valve.gate', x, y, rot:0, flipX:false, flipY:false, scale:1,
  tag:'V-101', desc:'', showTag:true, showDesc:false, labelPos:'bottom', labelDx:0, labelDy:0,
  color:null /* null = black */, locked:false, props:{ ...field values } }
// pipe (process line or signal line)
{ id, type:'pipe', lineType:'process', points:[[x,y],...] /* >= 2, world */,
  from: {item:id, port:'out'} | null, to: {item:id, port:'in'} | null,
  arrow:'end' /* 'none'|'start'|'end'|'both'|'mid' — default 'end' for process lines, 'none' for signal lines (§13) */,
  lineNo:'', showLabel:true, labelPos:null /* null = automatic placement, number 0..1 = fraction of length */,
  color:null, width:null /* null = line type width */, locked:false,
  props:{ size:'', spec:'', fluid:'', insulation:'' } }
// text
{ id, type:'text', x, y, text:'NOTE', size:12, bold:false, italic:false, anchor:'start', rot:0, color:null, box:false, locked:false }
// annotation shape
{ id, type:'shape', shape:'rect'|'ellipse'|'line', x, y, w, h, dash:'dashdot', sw:1, fill:null, color:null, label:'', locked:false }
      // line: from (x,y) to (x+w, y+h)
// block (rendered by PID.Sheet.renderBlock)
{ id, type:'block', kind:'equipmentTable'|'note', x, y, w?, title:'', text:'', props:{}, locked:false }
```

### 3.3 Doc API
```js
const doc = new PID.Doc(json?)        // single instance for app lifetime: PID.app.doc
doc.data; doc.items; doc.sheet; doc.settings
doc.get(id); doc.has(id); doc.components(); doc.pipes(); doc.byType(t); doc.indexOf(id)
doc.add(itemOrItems) -> item(s)       // fills defaults, assigns id, auto-tag (component w/ tagPrefix & no tag), instrument loop
doc.addNew(itemOrItems) -> item(s)    // add() for what is new in the drawing: on the layer chosen for new items (section 20)
doc.update(id, patch) -> item         // shallow merge; patch.props merged into props; instrument tag re-derived
doc.updateMany([{id, patch}])
doc.remove(ids)                       // also nulls pipe from/to that referenced removed items
doc.reorder(ids, 'front'|'back'|'forward'|'backward')
doc.setSheet(patch)                   // deep-merges titleBlock; recomputes width/height from size/orientation
doc.setSettings(patch)
doc.load(json, reason='open')         // replace everything (open, undo/redo, restore); registers embedded customSymbols
doc.mark() -> back()                  // a try inside a step: back() takes it back, what the step did before stays to commit
doc.toJSON() -> deep clone incl. customSymbols for used custom symbols, meta.updatedAt
doc.commit(label) -> bool             // emits 'commit' {label} only if items/sheet/settings differ from the last commit/load
doc.dirty                             // true if changes since last commit
doc.connectedPipes(itemId) -> pipes whose from/to reference itemId
doc.nextTag(prefix) -> 'P-102';  doc.nextLoop() -> '103';  doc.findByTag(tag)
doc.bounds() -> bbox of all items (approx)
events (doc is an Emitter; also forwarded to PID.bus as 'doc:change' / 'doc:commit'):
  'change' {kind:'add'|'update'|'remove'|'reorder'|'sheet'|'settings'|'reset', ids:[...], reason?}
  'commit' {label}
```
Factories: `PID.Model.component(symbolId, x, y, overrides)`, `.pipe(points, lineType, overrides)`, `.text(x,y,text)`,
`.shape(kind,x,y,w,h)`, `.block(kind,x,y)`, `PID.Model.defaultDoc()`, `PID.Model.migrate(json)`.

## 4. render.js — `PID.Render`
Pure model → SVG. Item groups: `<g class="item item-<type>" data-id="<id>">`, group itself untransformed (so `getBBox()` is world).
```js
buildItem(item, doc) -> SVGGElement            // dispatch by type; unknown symbol -> placeholder
buildComponent(item) ; buildPipe(pipe, {jumps:[...]}={}) ; buildText(item) ; buildShape(item) ; buildBlock(item, doc)
// component group: <g class="sym" transform=itemMatrix> primitives </g> + <rect class="hit" bbox transparent>
//                  + <text class="label"> tag (and desc 2nd line) </text> (upright, outside the sym transform)
// pipe group: <path class="hit" stroke-width 12 transparent> + <path class="line"> + <g class="deco"> + <g class="arrows"> + <text class="label">
attach(layerG, doc)   // full render + keeps in sync by listening to doc 'change' (incremental by ids; pipes re-render
                      // when connected/crossing geometry changes; 'reset' re-renders all)
elementFor(id) -> SVGGElement ; bbox(id) -> world bbox via getBBox()
computeJumps(doc) -> Map pipeId -> [{seg, x, y}]  // horizontal segments hop over vertical segments of other pipes
                                                  // (+ map.crossings: Map pipeId -> [{seg,x,y}] all crossings, §13)
renderStatic(doc, targetG, {jumps:true})          // used by export: renders all items without attach/listeners (output / screen: §20)
```
Text: `font-family: Arial, Helvetica, sans-serif`. Colors: item.color || '#000'. Paper white. Set `color` on group; primitives use currentColor.

## 5. sheet.js — `PID.Sheet`
```js
render(doc, layerG)     // paper rect (+ drop shadow via CSS outside export), border frame, zone markers, title block,
                        // revision table, legend panel (auto from used symbols & line types + abbreviations + notes),
                        // equipment header strip (equipment tags + names across the top, like classic P&IDs)
attach(layerG, doc)     // render + re-render on 'sheet'|'reset'|'add'|'remove'|'update'(legend/header dependants, debounced)
renderBlock(item, doc) -> SVGGElement     // block items: equipmentTable (auto from equipment components), note
frame(doc) -> {x,y,w,h}                   // drawable frame rect inside border
```

## 6. editor.js — `PID.Editor`
Owns `svg#canvas` (inside `#canvas-wrap`) with layers `g#viewport > g#layer-sheet, g#layer-grid, g#layer-items, g#layer-overlay`.
```js
init()                 // finds #canvas-wrap, builds svg, attaches Render & Sheet, registers commands and tools
doc; view {x,y,zoom}; zoomTo(z, screenPt?); zoomFit(); zoomBy(f); panBy(dx,dy); screenToWorld(cx,cy); worldToScreen(x,y)
registerTool(name, tool); setTool(name, opts); tool (current name)
selection -> array of ids; select(ids, {add,toggle}); clearSelection(); selectedItems()
startPlacing(symbolId)               // place tool with ghost
dropSymbol(symbolId, clientX, clientY)
overlayLayer(key) -> <g>             // named sub-layer of overlay (cleared by owner)
px(n) -> n/zoom ; snap(pt, opts) -> {x,y, port?, pipe?} ; hitTest(clientX, clientY) -> target
setStatus(text) ; setCursor(css) ; redrawOverlay()
```
**Tool interface** (pipes.js registers 'pipe'):
```js
{ cursor:'crosshair', hint:'...', activate(opts), deactivate(),
  pointerDown(ev, ctx), pointerMove(ev, ctx), pointerUp(ev, ctx), dblClick(ev, ctx), keyDown(ev, ctx) -> bool }
ctx = { world:{x,y}, snapped:{x,y,port?,pipe?}, target:{kind:'item'|'handle'|'port'|'label'|'canvas', id?, item?, handle?, port?, el?},
        shift, alt, ctrl, button }
```

## 7. pipes.js — `PID.Pipes` / `PID.Route`
```js
PID.Route.ortho(a, aDir, b, bDir, opts) -> points   // orthogonal route incl. 20-unit stubs out of ports
PID.Pipes.drawHandles(layerG, pipe)                  // overlay handles with data-handle="v:<i>" | "s:<i>" | "end:0" | "end:1"
PID.Pipes.beginHandleDrag(pipeId, handle, ctx) -> {cursor, move(ctx), end(ctx), cancel()}   // end() commits
PID.Pipes.followComponents(ids, {exclude|skip}?)     // update connected pipe endpoints after component move/rotate (no commit)
PID.Pipes.findInlineTarget(componentLike, {locked}?) -> {pipeId, seg, x, y, horizontal} | null   // never a locked line; {locked: true}: only those
PID.Pipes.insertInline(componentId, target) -> {pipe1, pipe2} | false   // split pipe into two connected to in/out ports (no commit)
PID.Pipes.beforeDelete(ids, {quiet}?) -> removedPipeIds   // heal: join pipes around deleted inline components (if settings.healOnDelete); not locked ones
PID.Pipes.reverse(id), reroute(id), straighten(id) -> bool (no commit);  onDblClick(pipeId, ctx) -> bool (add/remove bend)
PID.Pipes.lineType (get/set), getLineType(), setLineType(type)   // emits 'linetype:change' only on a real change
```
See §14 for the full as-built pipes contract (tee connections, overlay layers, commands).

## 8. store.js / history.js / projects.js
```js
PID.Store: init() -> Promise; listProjects(); getProject(id); putProject(p); deleteProject(id);
           projectState(id) -> 'ok'|'missing'|'unreadable'; replaceProject(p) (writes without reading first)   // §17.6
           listVersions(projectId); getVersion(id); putVersion(v); deleteVersion(id);
           listActivity(projectId, {limit}); addActivity(projectId, kind, text, data?); clearActivity(projectId);
           listLibrary(); putLibrarySymbol(def); deleteLibrarySymbol(id); getMeta(key); setMeta(key, value); backend ('indexeddb'|'localstorage'|'memory')
     project record: {id, name, description, createdAt, updatedAt, thumb, doc}
     version record: {id, projectId, name, note, createdAt, auto:bool, revision:null|{rev,description,by,checked,approved,date}, doc, thumb, stats}
     activity record: {id, projectId, time, kind:'create'|'open'|'edit'|'version'|'restore'|'revision'|'export'|'import'|'rename'|'symbol', text, data}
PID.History: init(); undo(); redo(); canUndo(); canRedo(); entries(); jumpTo(index); reset(label); saveVersion(name, note);
             restoreVersion(id); compareVersion(id); issueRevision()
PID.Projects: init(); openInitial(); open(id); create({name, size, template}); showManager(); rename(); duplicate(); remove(id); current()
```

## 9. palette.js, properties.js, designer.js, export.js
```js
PID.Palette: init(); refresh(); setFilter(q)              // fills #palette; drag (dataTransfer 'application/x-pid-symbol') + click-to-place
PID.Properties: init(); refresh()                        // fills #props; edits via doc.update + commit
PID.Designer: init(); open(defOrNull, {mode:'new'|'edit'|'copy'}) -> Promise<def|null>
PID.Export: init(); svgString(docJSON, {thumbnail?, maxWidth?, background?}) -> string; exportSVG(); exportPNG(scale);
            print(); exportProject(); importProject(); reports()
PID.Samples: list() -> [{id, name, description, build() -> docJSON}]
```

## 10. index.html regions (fixed IDs)
```
#app
  header#topbar     > #brand, nav#menubar, #project-title, #topbar-right (#save-status, theme button)
  div#toolbar
  main#workspace    > aside#left-panel > #palette ; div#left-resizer
                    > section#center > div#canvas-wrap (svg#canvas created by editor) ; div#canvas-html-overlay ; div#zoom-controls
                    > div#right-resizer ; aside#right-panel > div#right-tabs (buttons data-tab="props|history|versions")
                                                            > div#props.tab-pane, div#history-panel.tab-pane, div#versions-panel.tab-pane
  footer#statusbar  > #status-hint, #status-cursor, #status-zoom, #status-sel, #status-count, #status-save
#modal-root  #menu-root  #toast-root
```

## 11. Bootstrap (app.js)
```
DOMContentLoaded ->
  await PID.Store.init()
  (await PID.Store.listLibrary()).forEach(PID.Symbols.registerCustom)
  PID.app.doc = new PID.Doc()
  PID.Editor.init(); PID.Pipes.init(); PID.History.init(); PID.Projects.init(); PID.Palette.init();
  PID.Properties.init(); PID.Designer.init(); PID.Export.init();
  App UI (menus, toolbar, tabs, statusbar, resizers, theme, shortcuts)
  await PID.Projects.openInitial()     // last project, else creates a sample project
```

## 12. Bus events
```
'doc:change' e  'doc:commit' e  'doc:loaded' {reason}
'selection:change' ids    'tool:change' {name, opts}   'view:change' {x,y,zoom}   'cursor:move' {x,y}
'status' text             'library:change'             'project:opened' project   'project:saved' {time}
'project:renamed' project 'history:change'             'versions:change'          'theme:change' theme
'linetype:change' type    'panel:show' tabName
'render:all' {layer}      (render.js, after a full re-render of an attached layer)
'sheet:render' {layer}    (sheet.js, after a live re-render of the attached sheet layer)
'history:save' {state:'idle'|'pending'|'saving'|'saved'|'error', time}   (history.js autosave state)
'projects:change' / 'versions:change' / 'activity:change' / 'library:stored' {..., remote?}  (store.js writes; remote:true
                          when the write came from another tab through BroadcastChannel)
'designer:open' {mode}    'designer:close' {symbolId|null}   (designer.js; the shell refreshes command states on both)
```

## 13. Foundation as built — details every module must know

The foundation code (core.js, model.js, render.js, base.css) is the reference. Where this list and §1–§12 differ,
this list is correct.

**Model / Doc**
* `new PID.Doc(json?, {silent?, bus?})` never emits from the constructor. Events reach `PID.bus` only while
  `PID.app.doc === doc` (or `{bus:true}`). `{silent:true}` docs never touch the bus and never register symbols — use them for
  previews / export / version compare. `doc.symbolDef(itemOrId)` resolves registry → embedded `customSymbols` → placeholder.
* `doc.add(itemOrItems, {index?})`: ids already in use get a new id, and pipe `from`/`to` inside the same batch are remapped
  to the new ids (paste/duplicate keeps connections). Pipe ends that reference neither a batch item nor an existing item → null.
* `doc.update` / `updateMany` emit nothing for a no-op patch; the 'update' change event carries `keys` (changed keys).
  Numeric strings are coerced (`{x:'130'}` → 130; pipe `width`/`labelPos` and block `w`: '' → null). A typed instrument
  tag ('FIC-102') is split into `props.fn` + `props.loop` unless the same patch sets fn/loop; the tag is always re-derived.
* `doc.remove(ids)` emits 'remove' and then an 'update' (keys ['from','to']) for pipes it disconnected.
* `doc.reorder` change event carries `mode`; returns false (no event) when the order does not change.
* `doc.commit(label)` returns false and emits nothing when the net state equals the last commit/load (move + move back).
* `doc.toJSON()` stamps `meta.updatedAt = now` on every call — compare `items`/`sheet`/`settings`, never whole snapshots.
* `doc.load(json, reason)` registers embedded custom symbols missing from the library (`library:change` per symbol), then
  emits 'change' {kind:'reset', reason} (+ bus 'doc:change', 'doc:loaded'). `dirty` is false afterwards. Inside a step
  that goes on, take a failed try back with `doc.mark()`: after `load` the commit no longer sees what the step did before.
* Extra: `doc.itemBounds(itemOrId)`, `doc.rev` (mutation counter), `doc.bounds()` is null for an empty drawing,
  `PID.Model.textBox(textItem)`, `PID.Model.componentLabel(item, def)`, `PID.Model.instrumentTag(fn, loop)`, `PID.Model.itemBBox(item, doc)`.
* Defaults: new sheets have `revisions: []` and today's date. `Model.pipe()` arrow: 'end' for process line types, 'none' for
  signal types. Pipe `labelPos: null` (automatic).

**Rendering**
* Text item: `(x, y)` is the anchor at the TOP of the first line (line height 1.25 × size); rotation is about (x, y).
* Pipe arrows sit ON the ends and point outwards: 'end' tip at the last point, 'start' tip at the first point,
  'both' = bidirectional, 'mid' = flow arrow (point order) at the middle of the longest segment.
* Automatic pipe labels (labelPos null) go to the middle of the widest stretch free of crossing pipes, arrow heads and the
  mid arrow, preferring the longest segment where the label fits; vertical runs read bottom-to-top, left of the line.
* Pipes made only of short segments still get one decoration mark (signal line types stay recognisable).
* `Render.attach(layer, doc, {hit})` returns `{layer, doc, detach(), renderAll(), rerender(id), elementFor(id), jumps()}`.
  Attaching again to the same layer detaches the previous renderer. Extra classes on item groups (e.g. 'selected') survive
  re-renders. `Render.buildPipe(pipe, {jumps, crossings, jumpMode, hit})`.
* Line labels on 'line' shapes sit above the line along its angle; rect/ellipse labels are centred.

**Symbols**
* Upright symbol text: start/end anchors swap when the instance is mirrored horizontally and become 'middle' when the local
  x axis is near vertical (rot ≈ 90/270). Prefer anchor 'middle' for text inside a symbol.
* Arc primitive: a1 > a0 sweeps clockwise, a1 < a0 counter-clockwise, |a1 − a0| ≥ 360 = full circle.
* A built-in registered without a category gets 'Other' (listed after CATEGORIES).
* Text primitives accept an optional `fit: <max width in local units>`: longer (bound) text is shrunk to fit, down to
  55 % of `size` (used by stream flags, off-page connectors, utility and continuation labels).
* Symbol flag `axisText: true` (off-page connectors, stream flags, sheet continuation): upright text runs along the
  symbol's long axis instead of horizontally, turned to read from the bottom or the right (ISO 128), and multi-row
  text keeps its row order at 90/180/270°.
* Instrument symbols (`instrument: true`) whose box is square and whose port set is symmetric are always drawn
  upright (render.js): rotation/flip only re-assigns the ports, so function letters stay above the loop number.
* Component labels of `inline` symbols rotated 90/270°: 'bottom'/'top' move beside the vertical line ('bottom' =
  the side opposite an actuator) instead of sitting on the pipe (`Model.componentLabel`).

**Commands / UI**
* `Commands.match`: 'Ctrl' = ctrlKey or metaKey; letters/digits/named keys require the exact Shift state; punctuation ignores
  Shift unless the shortcut says 'Shift+'; '+' also fires on the '=' key and NumpadAdd; '-' on NumpadSubtract; letters
  also match by `event.code` on non-Latin layouts. Preference: enabled before disabled, exact key before alias.
* Keys typed inside a modal never reach document/bubble listeners; while a modal is open, keys outside it are blocked too
  (Escape closes the top modal). app.js must still check `PID.UI.isModalOpen()` / `PID.UI.isTyping(e)` for listeners on
  `window` capture. Enter = primary button, except in textarea/contenteditable (Ctrl+Enter submits there) and on buttons.
* While a menu is open it receives all keys (type-ahead on printable characters); a Ctrl/Alt/Meta chord closes the menu and
  passes on. `contextMenu/dropdown(..., {onArrow(dir)})` lets the menubar move between top-level menus with ←/→.
* `UI.modal({body})`: a string body is HTML — pass a Node (or `PID.escapeHTML`) for user text.
* Icons: `<svg class="icon" data-icon="name">`. Also: `UI.fieldControl(field, value)`, `UI.normOptions`, `UI.topModal()`,
  `UI.closeAllModals()`, `UI.isModalOpen()`, `UI.isMenuOpen()`, `UI.menuAnchor()`, `UI.hasIcon`, `UI.registerIcon`.
* CSS: theme = `<html data-theme="light|dark">`; panels collapse with `#app.left-collapsed` / `#app.right-collapsed`, resize via
  `--left-w` / `--right-w`; tab panes are shown/hidden with the `hidden` attribute; tooltips via `data-tip` (+ `data-tip-pos`).

---------------------------------------------------------------------------------------------------------------------

## 14. Integrated product — module contracts as built

Written by integration after all modules were wired together and smoke-tested with real mouse/keyboard input. Where this
section and §1–§12 differ, this section (and the code) is correct.

**Bootstrap (app.js)** follows §11 exactly: `Store.init()` → `loadLibrary()` (stored custom symbols → `registerCustom`) →
`PID.app.doc = new PID.Doc()` → `init()` of Editor, Pipes, History, Projects, Palette, Properties, Designer, Export (each
step guarded: a failing or missing module is reported in a toast, never stops the boot) → menubar, toolbar, panels, tabs,
statusbar, zoom controls, top bar, keyboard → `Projects.openInitial()`. `PID.App.ready` is true afterwards.

**Commands / shortcuts as built** (no shortcut is owned twice; all are ignored while typing in a field or while a modal is
open — keys then go to the modal):
```
Ctrl+Z undo · Ctrl+Y / Ctrl+Shift+Z redo · Ctrl+S save version · Alt+N new project · Ctrl+O projects · Ctrl+E export project
Ctrl+Shift+E export SVG · Ctrl+P print · Ctrl+X/C/V/D cut/copy/paste/duplicate · Delete/Backspace delete · Ctrl+A select all
Esc deselect / back to Select · F2 edit tag/text/line no. · R / Shift+R rotate · X / Y flip · Ctrl+] / Ctrl+[ forward/backward
Ctrl+Shift+] / Ctrl+Shift+[ front/back · Ctrl+L / Ctrl+Shift+L lock/unlock · Ctrl+F find · V select · H pan · L pipe · T text
B rect · E ellipse · Shift+L line · + / - zoom · 0 or Shift+1 fit · 1 100 % · Shift+2 zoom to selection · G grid · Shift+G snap
Ctrl+B components panel · Ctrl+Shift+B right panel · ? / F1 shortcuts · / palette search · Ctrl+Shift+D component designer
```
Extra commands beyond §2.5: `edit.editLabel` (F2), `palette.search` ('/'), `help.quickstart`, `insert.offpage`,
`insert.instrument`, `insert.flag`. `tools.editSymbol` is enabled only while a component is selected (its `enabled()` gets
no args); the palette and properties call `PID.Designer.open(def, {mode})` directly. Menus show every command; ones that
do not apply are rendered disabled.

**Editor** (`PID.Editor`): `selection`, `tool`, `toolOpts`, `doc`, `view`, `svg`, `layers`, `dragging`, `editing` are getters
(not functions). `snap()` returns `{x, y, port?: {item, port, x, y, dir, kind}, pipe?: {id, seg, x, y}}`. Extra API:
`zoomToItems, fitBox(box, {margin, maxZoom}), revealBox, visibleBounds, viewCentre, getTool, isSelected, selectAll, drawPorts,
makeCtx, beginDrag, cancelDrag, follow, copy, cut, paste, duplicate, deleteSelection, rotate, flip, align, distribute, arrange,
setLocked, setLineType, renumberTags, openFind, closeFind, insertText, insertBlock, editItem, closeEditor, focus, handleKey(e)`.
* app.js calls `Editor.handleKey(e)` before `Commands.match(e)` (tool keys, Space-pan, arrow nudges, Esc during a drag).
* Pressing a port starts a line: `setTool('pipe', {startPort, lineType, pointerEvent, ctx, returnTo:'select'})`. A port of
  kind 'signal' (instrument bubbles, actuator 'sig', driver shafts) gets a signal line type when a process type is current:
  the last signal type the user picked, else Electric (Mechanical Link for `shaft*` ports); the user's line type is put back
  when the gesture ends.
* The view refits on doc load with reason 'open' | 'import' | 'new'; 'undo' | 'redo' | 'restore' keep the view. After
  Zoom-to-fit the view stays "fitted" until the user zooms or pans, so a window/panel resize refits it.
* Insert ▸ Note / Equipment table (no `at`) places the block on the nearest free grid spot inside the frame (clear of items,
  title block, revision table, legend and equipment header).
* Inline text editor: Enter commits single-line fields; text items and notes are multi-line — Ctrl+Enter or a click outside
  commits, Enter adds a line, Esc cancels (the status bar says so).
* Clipboard: localStorage 'pid.clipboard' (format 'pid-clipboard' v1, includes custom symbol defs and the names of the layers). HTML5 drops accept
  'application/x-pid-symbol' or text/plain 'pid-symbol:<id>'.

**Pipes** (`PID.Pipes`, `PID.Route`): tee connections are stored as `{item: <pipeId>, port: 'tee'}` (model.js keeps only
`{item, port}` ends). Overlay layers owned by pipes.js: 'pipe-tool', 'pipe-ports', 'pipe-edit', 'pipe-handles' (classes `pp-*`;
handles have `pointer-events` on although `#layer-overlay` is `pointer-events:none`). Commands `pipe.reverse`, `pipe.reroute`,
`pipe.straighten` take `{id}`/`{ids}` or act on the selection. Default arrow: 'end' for process-group types, 'none' for signal
types; `insertInline` gives both pieces automatic label positions. `Route.solve()` → `{points, cost, pen}`, `Route.elbow(a,b,'h'|'v')`.

**Sheet** (`PID.Sheet`): `render(doc, g, {shadow=true, paper=true, export})` (the paper rect has class 'paper sheet-paper' and
data-role 'paper'); `attach()` → `{layer, doc, render(), detach()}`; extra `layout(doc)` → `{paper, frame, titleBlock,
revisions, legend, header, k}`, `isaMeaning(fn)`, `legendData(doc)`, `headerData(doc)`. Equipment table blocks honour
`block.props.tags`: null/absent = all equipment, an array (even empty) = only those tags. Legend reads `def.legend`
(false = not listed); only `def.equipment` symbols appear in the header and table.

**Store / History / Projects**: Store adds `updateProject(id, patch, base)` (atomic merge; keeps `updatedAt` when the patch
has none), `updateVersion, updateActivity, countActivity, pruneAutoVersions, pruneActivity, estimate, freeSpace, close`,
`limits`, `docStats`. History: autosave 800 ms after a commit; `History.pending`, `saveState()`, `flush()` (also writes a
throttled thumbnail that is still waiting, without bumping the project's 'updated' time — Projects flushes before switching
and when the manager opens); `log(kind, text, data)`, `withoutActivity(fn)`, `versions()`, `activity()`, `makeThumb`,
`thumbSrc/thumbEl`, `issueRevision(values?)` (adds the revision row, sets title-block rev, commits, saves a version flagged
with the revision). The undo stack resets on doc 'change' {kind:'reset', reason:'open'|'new'}; 'restore'/'import' loads are
undoable. Projects: `openInitial()` tries the URL `#project=<id>`, this tab's project (sessionStorage), `lastProjectId`, the
most recent project, the 'bioreactor' sample, then a blank project; the inline title rename lives in `#project-title`.

**Palette / Properties**: Palette extra API `focusSearch, setView, getView, collapseAll, expandAll, isCollapsed, setCollapsed,
recent, addRecent, clearRecent, reveal(id), MIME`; line-type tiles are `.pal-lt[data-lt]`; symbol tiles `.pal-tile[data-sym]`;
Recent counts adds of 1–5 components. Properties: `current()` → `{mode, ids}`, `isaMeaning(fn)`; every field edit is one
undo step and the focused control is kept while typing; component moves/rotations go through `Pipes.followComponents`.

**Designer**: `open(defOrId|null, {mode})` → Promise<def|null>; `isOpen(), close(), save(asNew?), libraryExport(),
libraryImport(), importLibraryData(json), importSVGText(svg), addImageFromURL(url), transformShape(prim, m), _state()`.
Saving registers the symbol (`library:change`), stores it with `Store.putLibrarySymbol`, logs a 'symbol' activity and
re-renders placed instances; the definition is embedded in `doc.toJSON().customSymbols` for every used custom symbol.

**Export**: `svgString(docJSON, {thumbnail, maxWidth, background})` is also used for history/project thumbnails. Extra:
`buildSVG, pngBlob(docJSON, {scale, background, area}), printHTML, parseImport, reportData(doc) → {equipment, lines,
instruments, valves}, toCSV/toTSV, describeFunction, REPORTS, FORMAT ('pid-designer-project'), FORMAT_VERSION`. Project files
(`.pid.json`) can carry versions and the activity log; `importProject(fileOrObject)` always creates a NEW project.

**Samples** (`PID.Samples`, js/sample.js): `list()` → `[{id, name, description, build() → docJSON}]` (entries without an id
or a `build` function are ignored). Every entry appears as a template card in File ▸ New project; the entry with id
`'bioreactor'` is created and opened on first run (empty store). `build()` must return a fresh doc JSON (schema 1, §3.1)
each call; built-in symbol ids only, or embed custom defs under `customSymbols`. As built: `'bioreactor'` (reference 1/2:
glucose pumps P-100/101, sterile air, steam jacket, FIC/PIC/TIC/AIC/LIC loops, legend + equipment header, rev A) and
`'storage-tank'` (reference 5: T001 with nozzles, LSH/LAL, P001 with reducers, PSV back to the tank, PI, off-page
connectors, equipment data table). Pipe ends are computed from the real port positions at build time, so every pipe is
connected; `PID.Samples.get(id)` is an extra. `Projects.create()` keeps a template's own title-block project name.

**Sheet legend** (as built): instrument style rows are one per bubble *location* (field, main panel, DCS …), followed by
one row per function (FIC – FLOW INDICATING CONTROLLER …); symbol rows with the same legend text are listed once.

**Line list** (`Export.reportData(doc).lines`): pipe pieces joined end to end through two-port in-line components form one
line; a run with at most one distinct line number is one row (from/to = ends of the run, length = sum, `pieces` = count).
`reportData(doc, {pieces: true})` / `lineRows(d, {pieces: true})` lists every piece.

## 15. AI assistant and 3D plant layout

Added after §14. Load order (index.html): `… js/sample.js, vendor/three.min.js, js/view3d.js, js/ai/autodraw.js,
js/ai/rules.js, js/ai/claude.js, js/ai/edit.js, js/ai/review.js, js/chat.js, js/lint.js, js/app.js`. app.js `MODULES` ends
with `['3D view', 'View3D']`, `['Assistant', 'Chat']`, `['Drawing check', 'Lint']`, `['Design review', 'AIReview']`, so
`View3D.init()`, `Chat.init()`, `Lint.init()` (builds `#check-panel`) and `AIReview.init()` (adds its button to that panel)
run in that order after `Export.init()`. None of the new modules is required: every caller guards `PID.AutoDraw`,
`PID.AIClaude`, `PID.AIEdit`, `PID.AIReview`, `PID.Lint`, `PID.View3D`.

Right-panel tabs (app.js `TABS`): `props`, `history`, `versions`, `assistant` (`#assistant-panel`, built by chat.js), `check`
(`#check-panel`, built by lint.js; aliases `lint`, `issues`). Shortcuts owned by the AI / check modules: `Alt+A` /
`Ctrl+Shift+A` assistant, `Alt+K` check, `Alt+R` review, `Alt+3` / `Ctrl+3` 3D (no other command uses them).

```
text ──► PID.AIRules.parse (offline)  ─┐
                                       ├─► topology JSON ──► PID.AutoDraw.layout (preview, no change)
text ──► PID.AIClaude.request (Claude) ┘                    └► PID.AutoDraw.apply  ── one doc.commit('AI: draw <title>')
                                                                                         │
                                                    doc:change ──► PID.View3D (debounced rebuild, read-only)
```

### 15.1 Topology contract (shared by both AI paths and AutoDraw)

```
{ title?: string,
  equipment: [{ ref: 'T-101', kind: 'tank'|'vessel'|'drum'|'pump'|'compressor'|'heatExchanger'|'heater'|'cooler'|
                'condenser'|'reboiler'|'reactor'|'column'|'filter'|'separator'|'mixer'|… | exact symbol id ('tank.coneroof'),
                name?, service?, props? }],
  lines: [{ from: 'T-101' | {ref, port?} | 'P-101 discharge', to: …, lineType?: 'process'|'utility'|<LineTypes id>,
            fluid?, size?, lineNo?,
            inline?: [{ kind: 'gateValve'|'globeValve'|'ballValve'|'checkValve'|'controlValve'|'reducer'|'strainer'|
                        'flowMeter'|'orifice'|'steamTrap'|'psv'|'vent'|'drain'|… | symbol id, tag? }] }],
  instruments: [{ fn: 'LIC', loop?: '101', on: 'T-101' | {from, to} | lineNo | 'P-101 discharge',
                  loc?: 'field'|'panel'|'dcs', controls?: <control valve tag or equipment ref>,
                  transmitter?: false, signal?: <signal lineType> }],
  offPage?: [{ text: 'COOLING WATER', ref: 'FROM UTILITIES', dir: 'in'|'out', to|from: <ref>,
               place?: 'edge'|'local', lineType?, inline? }],
  edits?: [{ on: 'P-101', side: 'out'|'in', inline: [...] }        // put items onto an existing pipe run (append mode)
         | { pipes: [ids], inline: [...] }],                       //   or onto the first of these pipes that has room
  notes?: [string] }
```
* Port aliases on `{ref, port}`: real port names or `top, bottom, overhead, shell, tube, jacket, reflux, feed, suction,
  discharge, inlet, outlet`. `psv/vent/drain/gauge/sample point` in `inline` become short branches off the line.
* Refs are equipment tags; in append mode they may name components already on the drawing.
* Missing tags, loop numbers and line numbers (4-digit sequence, `P-1001`) are generated. A control valve named by
  `controls` is created on the measured line when it does not exist.

### 15.2 `PID.AutoDraw` (js/ai/autodraw.js)

`resolveSymbol(kindOrId) → id|null` (≈400 kinds/synonyms + exact ids; fuzzy), `kindExact(phrase)`,
`validate(topology, {existingDoc}) → {ok, errors, warnings}`,
`layout(topology, {mode:'replace'|'append', origin, existingDoc, legend, header}) → {ok, items, updates, sheet, report:
{text, equipment, lines, pipes, signals, instruments, inline, offPage, overlaps, sheet, warnings}, errors, warnings, title,
notes}` — pure, changes nothing (the chat uses it for previews),
`apply(topology, {mode, doc}) → layout result + {applied, ids}` — one `doc.commit('AI: draw <title>')`; replace clears the
drawing and sets sheet size / legend / header flags / title-block subtitle / notes (company and project fields are kept)
and zooms to fit; append places new equipment next to what it connects to and selects + zooms to it.
Also `instrumentSymbol(fn, loc)`, `regionsOf(sheet)` (frame areas to keep clear), `normalize()`; `debug = true` adds a debug
array to `layout()`.
Layout: equipment in flow layers left → right (recycles such as reflux / reboiler returns are broken first), nozzles chosen
by role, pumps under their suction vessel, shared nozzles become tees (parallel pumps get headers), `PID.Route.ortho`
routing with a pipe-overlap penalty, in-line items on straight runs in flow order (`PID.Pipes.insertInline` semantics: the
pipe is split and both pieces stay connected), edge connectors for feeds/products, utility connectors beside their nozzle,
instrument bubbles beside the measured item with pneumatic (field) or electric (panel/DCS) signal lines, everything
inside the frame clear of the title block, legend and equipment header; the sheet grows A3 → A2 → A1 → A0.

### 15.3 `PID.AIRules` (js/ai/rules.js)

`parse(text, {doc?, defaultUtilities?}) → {topology, understood: string[], unrecognised: string[], mode, errors?}`;
`examples` (5 prompts for the chat chips). `doc` defaults to `PID.app.doc`. Edit-like text (starts with add / install / put …,
or mentions tags without a flow word) is parsed against the open drawing and returns `mode: 'append'`; if such a text
still turns out to describe a new sheet it is parsed again as if the sheet were empty, so it never borrows equipment from
the open drawing. Untagged equipment is numbered after its tagged neighbour (`T-301 feeds two pumps` → P-301A/B).
`P-201 with a standby` / `two pumps in parallel` after a chain / `make P-202 duty/standby` turn the named pump into a group
(`Parser.finish()` → `makeGroup`). With a tagged drawing open, `parse()` first tries `parseEdit()` (§15.7, `mode: 'edit'`);
valves that an append result puts on the side of a pump in a parallel group (`AIEdit._helpers.inParallelGroup`) become
`insertInline` ops (`parallelPumpOps`, `mode: 'edit'`) so that they land before the common header; what else the text adds
follows as `{op:'add', topology}`.

### 15.4 `PID.AIClaude` (js/ai/claude.js)

Settings in localStorage **'pid.ai'** = `{apiKey, model, engine: 'auto'|'offline'}`; the key is typed by the user in the
settings dialog, never logged, never exported, and sent only as `x-api-key` to `https://api.anthropic.com`.
API: `settings() → {model, engine, hasKey}` (no key), `saveSettings`, `clearKey`, `hasKey`, `maskedKey`, `active()`,
`MODELS` (`claude-sonnet-5-5` default, `claude-opus-5-5`, `claude-haiku-5-5`), `modelLabel`,
`request(text, {history, currentDoc, signal, onProgress, model}) → {type:'topology'|'question'|'text', …}`,
`testConnection()` (GET /v1/models/{model}, no tokens), `systemPrompt()`, `catalog()`, `tools()`, `describeDoc(doc)`,
`AIError {code, status, message, hint, retryAfter, fallback}` with codes `no_key auth permission billing not_found
bad_request too_large rate_limit overloaded server network offline aborted refusal truncated bad_response`.
Request: streamed `POST /v1/messages`, headers `x-api-key`, `anthropic-version: 2023-06-01`,
`anthropic-dangerous-direct-browser-access: true`, `content-type`; tools `draw_pid` (input_schema = §15.1 + `mode`,
`summary`; `eager_input_streaming`) and `ask_user` ({question, options}); `tool_choice: auto` (Sonnet 5.5 / Opus 5.5 reject
a forced tool choice — the system prompt requires a tool call instead); `output_config.effort: 'medium'`; system prompt
(conventions + symbol catalogue from `PID.Symbols`) with `cache_control`; for Sonnet / Opus the server-side refusal fallback
(`anthropic-beta: server-side-fallback-2026-07-01`, `fallbacks: 'default'`). A 400 that names one of these optional
features retries once without them. The user turn carries `describeDoc()` of the open drawing plus up to 16 earlier turns.
A topology failing `AutoDraw.validate` is sent back once for repair. 529 is retried once; network / offline / 5xx fall
back to `AIRules`. Cancel = `AbortController` (`signal`).

### 15.5 `PID.Chat` (js/chat.js, css/chat.css)

4th right tab `data-tab="assistant"` / `#assistant-panel`. Commands `tools.assistant` (`Ctrl+Shift+A`, `Alt+A`; opens the
right panel if folded) and `tools.assistantSettings`; toolbar button and Tools menu items. API `init, open({focus}),
send(text), stop(), clear(), openSettings(), messages(), engine() → 'claude'|'offline', isBusy()`.
History per project in Store meta `'chat:<projectId>'` (localStorage `'pid.chat.<id>'` fallback), max 80 messages; switching
projects aborts a request in flight. Each prompt is logged with `History.log('edit', …)` (activity kind 'edit'). Preview cards call
`AutoDraw.layout`; Draw / Add to drawing call `AutoDraw.apply` with `mode` replace / append; the card tracks its undo
state through `History.entries()`.

### 15.6 `PID.View3D` (js/view3d.js, css/view3d.css)

`init, show, hide, toggle, isActive, rebuild, fit, setView('iso'|'top'|'front'|'side'), screenshot, stats(), benchmark(n),
screenPos(id)`. Commands `view.toggle3d` (`Ctrl+3`, `Alt+3` — Chrome may keep Ctrl+3 for tab switching) and `view.fit3d`;
while 3D is active it wraps `view.zoomIn/zoomOut/zoomFit/zoomSelection`. `.v3d-toggle` segmented control and `#view3d`
overlay inside `#center`; the WebGL renderer is created on first show. Reads the doc only (components with
`def.equipment`, pumps, valves, instruments; ports via `Symbols.portsWorld`; pipe ends incl. tees; `props.size/fluid/
insulation`, `lineNo`) and never mutates it. P&ID x → plan x, P&ID y → plan z (scaled, footprints pushed apart with 0.9 m
clearance), nozzle heights from port positions, pipes routed orthogonally over a rack elevation. Listens to `doc:change`
(rebuild after 220 ms), `doc:loaded`, `selection:change`, `theme:change`, `library:change`; emits `view3d:change {active}`.
Clicking selects with `PID.Editor.select`. Settings in localStorage `'pid.view3d'`. Renders on demand (60 fps on an
integrated GPU for the samples).

New bus event: `'view3d:change' {active}`. New localStorage keys: `'pid.ai'`, `'pid.view3d'`, `'pid.chat.<projectId>'`.

### 15.7 `PID.AIEdit` (js/ai/edit.js) — edits of the open drawing

Load order: `… js/ai/claude.js, js/ai/edit.js, js/ai/review.js, js/chat.js …`. Both AI paths produce **ops**:
```
{op:'add', topology}                       §15.1 fragment, AutoDraw append (refs may name existing tags)
{op:'connect', from, to, inline?, lineType?, fluid?, size?}
{op:'remove', tag} | {op:'remove', lineNo}  in-line items heal the line; equipment with one in / one out is bridged;
                                            its utility connectors, gauges and PSVs go with it (a feed / product
                                            off-page connector at the end of the main line stays and is joined)
{op:'rename', tag|lineNo, to}
{op:'set', tag|lineNo, props}               desc, fail (FO/FC/FL), setp, size (normalised 4" / DN100), spec, fluid, insulation, lineType …
{op:'insertInline', on, kind, tag?, props?} on = line number | 'TAG side' ('P-101 discharge') | {from, to}; a valve on the
                                            side of a pump in a parallel group goes before the common header tee
                                            (`headerStep`), or the op fails with "no room … before it joins the header".
                                            A drain, vent, gauge, sample point or relief valve (AutoDraw `goesOnBranch`)
                                            goes on a short branch off a horizontal piece (`placeBranchItems`); a vent on
                                            a vessel goes on its top. 'T-101 bottom' = its line at that nozzle; the line to a
                                            relief valve is never 'the outlet' (`sideLines`), and process nozzles come
                                            before those of a jacket (`AutoDraw._nozzleRank`)
{op:'bypass', around, kind='globeValve', blocks?}            block valves added automatically for control valves
{op:'replaceWithParallel', tag, count=2, standby=true}        P-101 -> P-101A/B, common headers (tee up to 84 units out on
                                            the first straight run), the pump's valves repeated on each new branch
{op:'reconnect', tag, after|before|between:[a,b]} | {op:'reconnect', line, end, to}
{op:'relief', on, kind='psv', to?:'FLARE'|'ATMOSPHERE'|text, tag?, set?}   any `relief.*` symbol; on a vessel with the
                                            Lint vessel.relief placement, or on a line (`on` as for insertInline); + a flag
{op:'checkFix', rule, items}                PID.Lint fix (pump.checkValve / cv.bypass / vessel.relief fall back to the ops above)
```
Aliases: delete, move, insert, parallel, psv, update, lintFix. API: `validate(ops,{doc})`, `preview(ops)` (dry run on the open
drawing, restored with `doc.load(snapshot,'undo')`; returns `{ok, changes:[{i, op, ok, text, kind, error}], warnings, errors,
diff:{added, removed, modified}, after, box, focus, label}`), `apply(ops,{label})` (one `doc.commit('AI: …')`; failing ops are
skipped, an op that throws midway is replayed without), `highlight(previewResult,{zoom, timeout})`, `highlightItems(ids)`,
`clearHighlight()` (editor overlay layer `'ai-edit'`, CSS in chat.css), `summarize(doc)` (drawing text for Claude: equipment,
line runs `P-1002: P-201.out -> FV-201 (control valve FC) -> E-201.tubeIn`, instrument loops, other items; no geometry),
`toolSchema()`, `describeOp(op)`. New overlaps caused by an op are reported as warnings (Lint `equip.overlap`).
Geometry ops use `PID.Pipes` and therefore need `doc === PID.app.doc`.
Relief valves: `reliefWays(doc)` lists for each one the equipment it is there for and the first valve in between that can be
shut (`canShut`: not one described as CSO / LO / locked open). `runOps` compares the lists before and after every op, whatever
the op is, and warns (`shutOff`) about each way that a valve closed. Every new tag of a request is taken once (`validate`).

Claude: tool `edit_drawing` ({summary, ops}) next to `draw_pid` and `ask_user`; `request()` returns `{type:'edit', ops, summary}`;
ops that fail `AIEdit.validate` get one repair round. Every request now sends `AIClaude.docContext(doc)` (= `summarize`).
Offline: `PID.AIRules.parseEdit(text,{doc})` (also called first by `parse()` when a tagged drawing is open) returns
`{mode:'edit', ops, understood, unrecognised, missing?}` for delete / rename / bypass / parallel / move / relief / set /
connect / insert-on-line / insert-between phrasings; other clauses of the same message become one `{op:'add', topology}`.
Sentences that add something are read by `EditParser.additions`: items × places, with what belongs to each (set pressure,
destination, tag, size). Every word is used or returned in `unrecognised`; a place that names nothing goes to `missing`;
an item for the general reader comes back as a sentence of its own. `EditParser.connect` gives `{op:'connect'}`, or the items
on `{from, to}` when a line is drawn already (`AIEdit._helpers.isConnected`).
Chat: message `kind:'edit'` `{edit:{ops, status:'pending'|'applied'|'discarded'|'failed', label, appliedAt, result}}`; the card
previews lazily (newest 6 cards; again after each `doc:commit`), auto-highlights a fresh card, Apply / Show / Discard, undo
state from `History.entries()`.

### 15.8 `PID.AIReview` (js/ai/review.js) — design review

`offline(doc)`, `run({engine, signal, onProgress, model})`, `normalize(reportReviewInput)`, `card(review, {onApply, onFocus,
onExport, onRerun})`, `focus(tags)`, `reportHTML(review)`, `printReport(review)` (hidden iframe, like `Export.print`),
`downloadReport(review)`, `analyze(doc)` (instruments and what they measure, main process runs). Review object:
`{v, source:'claude'|'offline', model?, time, title, drawingNo, summary, note?, stats, lint:{error,warning,info},
counts:{high,medium,low}, findings:[{id, severity, category, title, detail, items, suggestion, suggestedOps?}], hazop:[{line,
deviation, cause, consequence, safeguard, recommendation, items}]}`. Offline = Lint issues grouped per rule and explained
(`LINT_INFO`) + heuristic checklist + HAZOP rows per main line. Claude = `AIClaude.review({doc, lint})` with its own system
prompt and the single tool `report_review`; network / overload errors fall back to the offline review (labelled).
Command `tools.review` (`Alt+R`, Tools menu, Assistant head button, a **Review** button injected into `#check-panel .lint-head`).
`PID.Chat.review({text, engine})` posts the user turn and a `kind:'review'` message; typed requests matching
`Chat.isReviewRequest` ("review my P&ID", "do a HAZOP") go there too. `PID.Chat.proposeEdit(ops, info)` turns a suggestion into
an edit card. app.js `MODULES` gains `['Design review', 'AIReview']` after the Lint entry.

### 15.9 `PID.Lint` (js/lint.js, css/lint.css) — drawing check

Data-driven rule checker. A rule is `{id, title, description, severity: 'error'|'warning'|'info', safe?, check(ctx, add),
fix?(doc, issue), open?()}` (`open`: where a click on an issue without items leads); `check` reads a context built once per run (`buildCtx`: components with world ports, pipe attachments
per port, tees per host pipe, free pipe ends, sheet layout) and `fix` edits the doc **without committing**. Rules (17):
```
error    pipe.dangling* port.unconnected tag.duplicate* line.mismatch*
warning  pipe.lineNo* pump.checkValve pump.isolation vessel.relief cv.signal inst.loop* inst.unconnected loop.incomplete
         hx.side sheet.bounds equip.overlap offpage.text
info     cv.bypass                                                   (* = safe: the fix only changes data / connections)
```
* Pump rules walk the discharge / suction line through two-port in-line items (`walk`). Only valves **before** the point
  where a parallel pump's branch joins (`headerTee` / `ownItems`) count for that pump; fixes place valves there (never past a
  process branch tee; instrument impulse / signal tees are stepped over).
* `vessel.relief` fix: PSV on a free top nozzle, or teed off the overhead line where the spot is clear; `cv.bypass` fix:
  block valves + globe-valve bypass; `sheet.bounds` / `equip.overlap` fixes move items (attached small items follow).
  Geometry fixes use `PID.Pipes` and therefore need `doc === PID.app.doc`.

API: `run(doc?, {rules?, all?}) → issues` (pure; `doc` defaults to `PID.app.doc`), issue = `{id, rule, ruleTitle, severity,
message, items, fixable, safe, fixLabel, autoFix() → bool}` (`autoFix` = one commit `'Check: <fixLabel> (<tag>)'`),
`fix(issues, {doc, label}) → n` (one commit), `fixAllSafe(doc?) → n` (one commit `'Check: fix all safe issues'`, up to 3
extra passes), `restOf(issue, doc) → issue | null` (what a partial fix left), `summary(issues) → {error, warning, info, total, safe, fixable}`, `describe(doc?, max?)` (short text for the
chat / review), `rules()`, `setRule(id, on, {doc})`, `isEnabled(id, doc)`, `resetRules()`, `init()`, `open({focus, check})`,
`check()`, `focus(issueOrId)`, `last()` (issues of the last UI run), `setLive(bool)`, `isLive()`.
Storage: `doc.settings.lint = {rules: {ruleId: bool}}` (only rules that differ from their default; saved with the drawing,
undoable); localStorage `'pid.lint.live'` (`'0'` = live check off). Bus: emits `'lint:change' {issues, summary}` and
`'panel:show' 'check'`; listens to `doc:commit`, `doc:loaded`, `library:change`, `app:ready` (debounced re-check while live),
`selection:change`, `tab:change`, `layout:change`. UI: tab `data-tab="check"` with icon + badge
(full label when the panel is wide), severity counts, grouped issue list (click = select + zoom + pulsing ring in editor
overlay layer `'lint'`, hover = ring only, `↑`/`↓`/`Enter`), Fix per issue, **Fix all safe**, rules popover, Live check
toggle. Commands `tools.check` (`Alt+K`) and `tools.checkFixSafe`; Tools menu items; toolbar action `tools.check` with an
issue-count badge (`.lint-tb-badge`, attached via the toolbar button's `data-action`). CSS variable `--lint-rp-w` on
`:root` tracks the right-panel width.


### 15.10 Layout quality (js/quality.js) and Tidy up layout (js/tidy.js, css/quality.css)

Load order: `… js/chat.js, js/lint.js, js/quality.js, js/tidy.js, js/app.js`. Both are optional: every caller guards
`PID.Placement`, `PID.LabelLayout`, `PID.AutoDrawPlus`, `PID.Tidy`, and a hook that returns `undefined` leaves the caller's
own behaviour in place. Nothing in these modules commits except `Tidy.apply` (one `doc.commit('Tidy up layout')`).

* `PID.Placement` — `scene(doc)` (obstacle boxes / segments / sheet zones), `boxCost`, `reliefPlan(doc, vesselId)` /
  `addRelief` (PSV on a clear nozzle or a tee, body + tag + discharge clear of symbols such as an agitator motor; used by
  Lint `vessel.relief` and AIEdit `relief`), `flagRoute`, `makeRoom(doc, pipeId, nearId, symbol, {lead, gap, noMoveBack})`
  (check valve at a pump discharge: downstream items slide, or the pump steps back), `stationRoom(doc, cvId)`,
  `planBypass` / `bypassAround` (bypass routed round a bend; `teeSpots` relaxes its margins on short pieces),
  `bypassFeasible`, `blockAndBypass`, `bypassByEdit(doc, cvId)` (runs `AIEdit._helpers.ops.bypass` without commit,
  restores on failure; Lint `cv.bypass` fallback), `settle(doc, newIds, {drivers})` (new small items off other symbols).
* `PID.LabelLayout.compute(doc, jumps, {skip})` — positions of automatic line-number labels (`labelPos` null) for render.js;
  `doc.settings.autoLabels === false` turns it off.
* `PID.AutoDrawPlus` — AutoDraw hooks: `orderInline` (check valve first at a pump discharge), `parallelHeaders` /
  `assignHeaders` / `measureOn` (control valve and flow loop of parallel pumps on the common header), `wrapBands(plan)`
  (long trains on several rows; `layout(…, {noWrap:true})` disables it).
* AutoDraw also accepts `equipment[].scale` (0.5–3, drawn scale of the symbol) and, when in-line items do not fit, places
  them with tighter margins instead of dropping them.
* `PID.Tidy` — `extract(doc)` (drawing → §15.1 topology + id/tag maps; drivers without process nozzles, PSVs / vents /
  drains on nozzles stay as "kept" items that move with their host), `plan(doc, {wrap})` (AutoDraw layout mapped back onto
  the old ids so tags, props, colours and kept pipes survive; `keepData`: line data that AutoDraw does not know; `stats`, `warnings`, lost-tag guard), `apply(plan)` (kept pipe
  ends restored, a nozzle shared with a new line becomes a tee, temporary line numbers cleared or inherited from the header,
  `settle`, missing CV signal lines redrawn; one commit), `afterJSON(doc, plan)`, `score(docOrJson)` (layout problems:
  Lint `equip.overlap`, `pipe.dangling`, `sheet.bounds`, `port.unconnected`, `line.mismatch`), `open()` (preview modal,
  `.tidy-*` classes in css/quality.css). Command `tools.tidy` (`Alt+Shift+T`, Tools menu).

### 15.11 `PID.SimModel` / `PID.Sim` (js/sim-model.js, js/sim.js, css/sim.css) — live process simulation

Load order: `… js/tidy.js, js/sim-model.js, js/sim.js, js/app.js`; app.js `MODULES` ends with `['Simulation', 'Sim']`.
**Never mutates the doc**: all simulated values live in a state object keyed by item id (nothing in `doc.data`).
* `PID.SimModel` (pure, no DOM): `build(doc)` → network model (nodes = process ports / pipe stations, edges = pipe
  segments, tees, valves, check valves, CVs, pumps with head, relief valves, vessel nozzles, connector boundaries;
  `reservoirs`, `controllers`, `instruments`, `pumps`, `valves`, `connectors`, `segs` with world polylines);
  `initState(model, prev?)` (prev carries user choices over a rebuild); `step(model, state, dt)` (linear pressure
  network solved by PCG with an active set for one-way elements, fluid / T / pH propagation, PI controllers with
  probed action direction, alarms + interlocks, vessel level / pressure / temperature, pump dead-head / dry, events);
  `solve`, `analyze` → `{segs, pipes (state live|stagnant|isolated|blocked), warnings, counts}`, `trace(model, state,
  id, 'down'|'up')`, `failModes(model, id)`, `applyFailure`, `whatIf(model, state, id, mode, {horizon})` (runs cloned
  states ahead with / without the failure), `pumpStatus`, `instValue`, `fmtVal`, `fmtClock`, `lineName`, `FLUIDS`.
* `PID.Sim` (UI): `init, start, stop, toggle, isActive, play, pause, step, reset, setSpeed, setMode('interact'|'down'|
  'up'|'whatif'), trace(id, dir), whatIf(id, mode, horizon?), clear, focus(id), setDock, advance(secs), exportLog,
  operate(tagOrId, action, value)`. Commands `view.simulate` (`Alt+M`, View menu, toolbar action 'Simulate'),
  `sim.playPause`, `sim.step`, `sim.reset`, `sim.traceDown`, `sim.traceUp`, `sim.whatIf`, `sim.clear`, `sim.exportLog`.
  Editor tool `'sim'` (click = operate, drag = pan, right-click menu, keys P/S/,/./O/D/U/W/Esc handled in `keyDown`;
  editing keys are swallowed); editor overlay layer `'sim'`; `.sim-bar`, `.sim-dock`, `.sim-pop` inside `#center`
  (`#center.sim-on`, `.sim-dock-open`). Rebuilds (debounced) on `doc:change`; restarts on `doc:loaded` (reason open / new / import; undo keeps the state); stops on
  `project:opened`. 3D: recolours `View3D._state().plant.objects` meshes while active and restores `userData.baseMat`.
  Emits `'sim:change' {active}`. localStorage `'pid.sim'` (speed, dock open).

### 15.12 Multi-sheet projects (js/sheets.js, js/sheets-tools.js, css/sheets.css)

* Data: `doc.data.sheets = { v: 1, active: 'sh_…', list: [{ id, name, sheet, items }] }` (migrated / repaired by
  `Model.migrateSheets`; absent = one-sheet project). The **active** sheet lives in `doc.data.sheet` / `doc.data.items`
  and its list entry holds `null`, so modules that work on "the drawing" need no change. `doc.toJSON()` carries every
  sheet (custom symbols of all sheets included); `_signature()` includes `sheets`, so edits to other sheets commit.
* Switching = `doc.load(json, 'sheet')`; History ignores reason `'sheet'` (navigation, not an edit). Structural changes
  (add / delete / rename / move / link / AutoDraw split) are one commit each. After undo / redo the sheet whose content
  changed is shown. `doc.commit` is wrapped per document to refresh linked connector texts (`TO <dwg no.> (ZONE C4)`) and
  shared title-block fields; `doc.nextTag` / `nextLoop` look at every sheet.
* Links: connector props `linkSheet` / `linkItem` (symbols `conn.offpage.to|from`, `conn.continuation`).
  `PID.Sheets.partnerOf(doc, item, sheetId)` → `{sh, it, ok, problem}`.
* Hooks used by other modules: `Sheets.propsSection` (properties.js), `Sheets.contextItems` (editor.js context menu),
  `Sheets.plantDoc` / `select3D` (view3d.js), `Sheets.menuItems` (app.js 'Sheets' menu). `file.print` / `file.reports`
  are wrapped to cover all sheets when there are several; `PID.AutoDraw.apply` is wrapped to split processes that need
  more than A1 (`Sheets.splitTopology`). Check rules `sheets.links`, `sheets.tags` are pushed into `PID.Lint.RULES`.
* Bus: `'sheets:change' {active, reason}`. localStorage: `pid.sheets` (prefs), `pid.sheets.active.<projectId>`.

### 15.13 `PID.ProcCalc` / `PID.ProcData` / `PID.ProcUI` (js/procdata-lib.js, js/procdata.js, js/procdata-ui.js, css/procdata.css) — process data & engineering calculations

Load order: `… js/sheets.js, js/procdata-lib.js, js/procdata.js, js/procdata-ui.js, …, js/app.js`; app.js `MODULES` ends with
`['Process data', 'ProcData']` (ProcData.init calls ProcUI.init). All results are preliminary estimates.
* `PID.ProcCalc` (pure, no DOM, never touches a doc): fluid library `FLUIDS` (65, `matchFluid(text)`, `lineNoService`),
  `properties(fluid, T °C, P barg, overrides)`, `Units` (`to/from/unit/fmt`, SI ↔ US), pipe tables `SIZES` × `SCHEDULES`
  (`parseSize`, `pipeID`, `sizeLabel`), `friction` (Colebrook), `hydraulics`, `SERVICES` / `limits`, `sizeLine`, `pump`,
  `controlValve` (IEC 60534 simplified), `reliefValve` (API 520 + API 526 `ORIFICES`), `sideDuty`, `lmtd`, `U_TYPICAL`.
  Internal units: kg/h, m³/h, barg, bar, °C, kg/m³, cP, kJ/kg·K, m, mm, m/s, kW.
* `PID.ProcData`: `analyze(doc?)` (cached per `doc.rev`) → `{runs, runByPipe, comps, calcs, balance, issues, streams}`;
  a *run* is a chain of process-line pieces joined through two-port in-line items; flows propagate through tees and
  across two-port equipment / exchanger sides. Mutations (one commit each): `setStream(pipeId, patch)`,
  `setComp(id, patch)`, `applySizes(list)`, `renumber(opts)`, `showFlags(on)`, `insertStreamTable()`, `writeResults(ids?)`,
  `setCfg(patch)`. Storage: `pipe.props.proc` (same object on every piece of a run), `component.props.proc`,
  `doc.settings.procdata = {units, sch, mat, lenSuction, lenDischarge, lenLine}`; blocks `streamTable`
  (`props: {rows, streams, cols}`) and `streamFlag` (`props: {pipe, t}`, `x/y` = offset from the anchor on the line;
  `takeFlags` / `putFlags` move them to a line that Tidy draws anew), drawn by wrapping `PID.Sheet.renderBlock` and refreshed in place on `doc:change`. Migration via
  `PID.Model.migrateHooks` (cleans `props.proc`). Check rules `proc.*` are pushed into `PID.Lint.RULES` (line size fix),
  `PID.AIReview.LINT_INFO` gets their texts, `PID.Export.REPORTS` gets `'streams'` (Stream Table CSV).
* `PID.ProcUI`: tab `data-tab="calc"` / `#calc-panel` (app.js `TABS.calc`), `open()`, dialogs `sizeAllDialog`,
  `renumberDialog`, `balanceDialog`, `fluidLibrary`, `settingsDialog`, `report`, `datasheet(id)`, hydraulic overlay
  (editor overlay layer `'proc'`, `setOverlay`, localStorage `pid.proc.overlay`), hooks `menuItems(cmd)` (app.js
  'Process' menu), `contextItems(item)` (editor.js), `propsSection` / `blockPanel` (properties.js). Commands
  `proc.panel` (`Alt+Shift+C`), `proc.sizeAll` (`Alt+Shift+Z`), `proc.overlay` (`Alt+Shift+V`), `proc.streamTable`,
  `proc.streamFlags`, `proc.renumber`, `proc.units`, `proc.fluids`, `proc.report`, `proc.datasheet`, `proc.balance`,
  `proc.writeData`, `proc.settings`. Bus: emits `'proc:overlay' {on}`.

### 15.14 `PID.DocsGen` / `PID.XLSX` / `PID.Docs` (js/docs-gen.js, js/docs-xlsx.js, js/docs.js, css/docs.css) — engineering documents

* Load order: after `js/sheets-tools.js`, before `js/app.js`; init key `Docs` (after `ProcData`). Menu `documents`
  (`PID.Docs.menuItems(cmd)`), toolbar action `docs.open`, commands `docs.open`, `docs.<typeId>`, `docs.enrichHazop`,
  `docs.printAll`, `docs.exportXlsx`, `docs.settings` (group `docs`; shortcuts Alt+Shift+O / Y / L / H, only when free).
* `PID.DocsGen` is pure: `context(doc)` merges every sheet (ids of inactive sheets become `sheetId~id`) and runs
  `AIReview.analyze` + `ProcData.analyze` (guarded); `build(typeId, doc)` -> `{type, info, meta, columns, rows | items,
  cover, stats}` with the stored edits applied. Types: register, equipment, instruments, instDatasheets, loops, valves,
  lines, tieins, hazop. `loopSVG(item)` draws an ISA-5.4 loop sheet.
* Storage: `doc.settings.docs = {v:1, meta, edits, extra, hidden, ai}` written with `doc.setSettings` + one `commit`
  per user action (undo / history / autosave for free). Absent = nothing edited. A `PID.Model.migrateHooks` entry
  normalises it.
* `PID.XLSX.workbook({title, sheets})` -> Blob: stored ZIP (CRC-32) + SpreadsheetML (styles, merges, frozen panes,
  autofilter, print titles, page setup, header / footer). `PID.Docs.sheetSpec(typeId)` maps a document to a sheet spec.
* `PID.Docs.printHTML(typeIds)` -> standalone print document (paper CSS `DOC_CSS` shared with the on-screen preview,
  named `@page land` for landscape lists, page counters); `print()` prints it from a hidden iframe.
* Claude: `PID.AIClaude.toolCall({system, text, tool})` (generic one-tool call added to js/ai/claude.js) with tool
  `enrich_hazop`; results merge into the stored edits / extra rows as one commit. No key -> explanatory dialog only.

### 15.15 Data exchange (js/exchange*.js, css/exchange.css)

Load order: `… js/docs.js, js/exchange-dexpi.js, js/exchange-dxf.js, js/exchange-3d.js, js/exchange-underlay.js,
js/exchange.js, js/app.js`; app.js `MODULES` ends with `['Data exchange', 'Exchange']`. Every format module is optional
(commands disable themselves when one is missing; 3D also needs `THREE` and `View3D._buildPlant`). Nothing is added to the
doc JSON.
* `PID.Exchange` (exchange.js): commands `exchange.exportDEXPI` (`Alt+Shift+X`), `exchange.importDEXPI` (`Alt+Shift+I`),
  `exchange.exportDXF` (`Alt+Shift+D`), `exchange.export3D` / `exportGLTF` / `exportOBJ`, `exchange.backup`
  (`Alt+Shift+K`), `exchange.restore`; a shortcut another command already owns is dropped (also re-checked on
  `app:ready`). Menu hooks used by app.js: `exportMenuItems(cmd)` (appended to `exportItems()` — File ▸ Export and the
  toolbar Export dropdown) and `importMenuItems(cmd)` (File ▸ Import submenu, includes `file.importJSON`). Also `Zip`
  (`create(files, {compress})` → Blob, `read(blob)` → entries; stored / deflate-raw via CompressionStream, CRC-32, UTF-8
  names), `XML` (writer, `parse`, `kids`, `kid`), `buildBackup(opts)` / `collectBackup` / `readBackup(blob)` /
  `applyRestore(backup, {mode:'copy'|'replace', files, library})`, `importDEXPI({file|text, mode, layout, silent})`,
  `make3D(format, opts)`. Backup zip = `manifest.json` (format `pid-designer-backup` v1) + `projects/<name>.pid.json`
  (standard project files + `underlay`) + `library/components.json` + `README.txt`.
* `PID.Exchange.DEXPI` (exchange-dexpi.js): `build(doc, {extensions, annotations})` → `{xml, stats, warnings}` (Proteus
  4.1 / DEXPI 1.3; app details in GenericAttributes set `PIDDesigner`), `parse(xml)` → model, `toDoc(model, {layout:
  'file'|'autodraw'})` → `{doc, layout, stats, warnings}`, `topology(model)` (§15.1 topology for AutoDraw), `classOf(def)`,
  `symbolFor(cls, kind, hints)`.
* `PID.Exchange.DXF` (exchange-dxf.js): `build(docJSON, {symbols:'blocks'|'exploded', sheet, colors, widths,
  attributes})` → `{text, stats, layers, warnings}` — renders the sheet off screen (Sheet.render + Render.renderStatic) and
  walks the SVG with `getScreenCTM` / computed styles; `validate(text)` → `{ok, errors, warnings, counts}`; `parse(text)`.
* `PID.Exchange.Model3D` (exchange-3d.js): `gltf(root, {doc, signals, title})` → `{text, json, stats}`, `glb()` →
  `{glb: ArrayBuffer}`, `obj()` → `{obj, mtl}`, `validateGLTF(json, bin?)`, `parseGLB(ab)`; meshes are baked per item
  (`userData.itemId`) into one node per item named by tag.
* `PID.Underlay` (exchange-underlay.js): editor layer `g#layer-underlay` (inserted after `#layer-sheet`), overlay layer
  `'underlay'`, editor tool `'underlay'`, `.ul-chip` / `.ul-panel` inside `#center`. Store meta `underlay:<projectId>` =
  `{v:1, sheets:{<sheet id | 'main'>: {name, kind, mime, href, iw, ih, cx, cy, w, h, rot, opacity, visible, tint}}}`.
  Commands `underlay.import`, `underlay.toggle` (`Alt+Shift+U`), `underlay.adjust`, `underlay.panel`, `underlay.remove`;
  `menuItems(cmd)` is the View ▸ Trace underlay submenu. Listens to `project:opened`, `doc:loaded`, `view:change`,
  `tool:change`, `app:ready`.

### 15.16 Insight tools — `PID.Diff` (js/diff.js, css/diff.css) and `PID.Walk3D` (js/walk3d.js, css/walk3d.css)

* `PID.Diff`: `start({base, target})` (sides: `{kind:'current'|'version'|'revision'|'file', id}`), `stop()`, `step(±1)` /
  `next` / `prev`, `isActive()`, `result()` → `{changes, sheet, print, counts, A, B, same}`, `compute(a, b)` (pure),
  `issueRevision()` (passes `values.sheetPatch: {revClouds}` to `PID.History.issueRevision`, so clouds + revision are one
  undo step), `placeClouds` / `clearClouds` / `toggleClouds`, `menuItems(cmd)` (File ▸ Compare & revision clouds).
  Editor tool `'diff'`; entering it ends the simulation tool (and vice versa). Commands `diff.*` (`Alt+Shift+F`).
* `PID.Walk3D`: tools inside the 3D view in their own floating `.w3-bar` (top right of `.v3d`, which is a CSS container
  `v3d`). `setMode('orbit'|'walk'|'plan')`, `toggleMeasure/Clash/Xray/Section/Labels`, `clashes()`, `measurements()`,
  `plotData()`, `exportPlan()`, `menuItems(cmd)` (View ▸ 3D insight). Single-letter keys are handled in a capture-phase
  window listener only while the 3D view is active and focus is in it (never in text inputs). Commands `view3d.*`
  (`Alt+Shift+W/P/M/J`).

### 15.17 AI tools — `PID.Templates`, `PID.Explain`, `PID.Vision`, `PID.Voice` (js/ai/templates|explain|vision|voice.js, css/aiplus.css)

`PID.AIPlus` is a tiny registry (`parts: [[name, initFn]]`, `init()`), started by app.js `MODULES` entry `['AI tools',
'AIPlus']`; each file pushes its part. Chat integration goes only through `PID.Chat.hooks` (Vision `unshift`s its handler
so a pending attachment wins; Explain and Templates append) and `chat:build`. Claude calls use
`PID.AIClaude.toolCall({system, text|content, tool, …})`; without a key every part degrades to an offline answer
(templates and explain are fully offline; vision offers *Trace under the sheet* instead). Commands: `templates.*`
(`Alt+Shift+Q`), `ai.explainDrawing` (`Alt+Shift+E`), `ai.explainItem`, `ai.attachImage` (`Alt+Shift+A`), `ai.sketch`,
`ai.voice` (`Alt+Shift+S`), `ai.speakReplies`, `ai.voiceSettings`. Storage: localStorage `pid.voice`; chat messages may
carry `attach`, `vision`, `explain` (ignored by older code).

## 16. Integration (as integrated)

### 16.1 Complete load order

CSS: `base, editor, pipes, palette, properties, history, designer, app, view3d, chat, lint, quality, sim, sheets,
procdata, docs, exchange, aiplus, diff, walk3d, integ, guide`.

JS: `boot-theme` (in `<head>`), `core, tags-lib, layers-lib, model, render, symbols/*, sheet, store, history, projects, editor, pipes, palette, valvedata, headerlayout, properties, designer,
export, sample, vendor/three.min, view3d, ai/autodraw, ai/rules, ai/claude, ai/edit, ai/review, chat, lint, quality,
tidy, sim-model, sim, sheets, procdata-lib, procdata, procdata-ui, specs-lib, specs, tags, layers, sheets-tools, docs-gen,
docs-xlsx, docs, exchange-dexpi, exchange-dxf, exchange-3d, exchange-underlay, exchange, diff, walk3d, tour3d, filelink, health, pwa, ai/templates,
ai/explain, ai/vision, ai/voice, command-palette, guide, app, boot-watchdog`. index.html has no inline scripts (the
Content-Security-Policy meta allows scripts only from the app's own files); every new script must also be added to
`PRECACHE` in `sw.js` (tests/unit/pwa.test.mjs fails otherwise).

`app.js MODULES` init order: Editor, Pipes, History, Projects, Palette, Properties, Designer, Export, View3D, Chat, Lint,
AIReview, Sim, Sheets, ProcData, Tags, Layers, Specs, Docs, Exchange, Diff, Walk3D, AIPlus, FileLink, Health, Guide. A module that fails to initialise is reported in
a toast and listed in `PID.App.failures`; a missing one in `PID.App.missing`; the rest of the app keeps working.

### 16.2 Menus, toolbar, right panel

* Menu bar: File, Edit, View, Insert, **Sheets**, Tools, **Process**, **Documents**, Help. Feature submenus are always
  guarded (`PID.X && PID.X.menuItems ? … : []`) so a missing module simply drops its entries.
* Toolbar actions (right side): Assistant, Check, Simulate, Documents, Save version, Designer, Export. `layoutToolbar()`
  squeezes in three steps: `compact-minor` (labels of actions flagged `minor: true` — Save version, Designer — are
  hidden), then `compact` (all action labels hidden), then groups with `drop` move into the `⋯` overflow menu.
  1280 px shows every group; 1024 px uses the overflow menu.
* Right panel tabs: Properties, History, Versions, Assistant, Check, Calc. lint.js sets `lint-narrow` (≤ 420 px) /
  `lint-tight` (≤ 345 px) / `lint-tiny` on `#right-tabs`; in `lint-tight` the Assistant label
  (`.tab-assistant-label`, css/integ.css) is hidden like the Check and Calc labels, so all six tabs fit at the default
  312 px.

### 16.3 Shortcut ownership

Every shortcut is a `PID.Commands` shortcut except the mode keys (simulation tool, 3D view), which their modules handle
only while active. Modules that register late check that a shortcut is free first. Global shortcuts added by features:

| Keys | Command | Module |
|---|---|---|
| `Alt+Shift+T` | `tools.tidy` | tidy.js |
| `Alt+M` | `view.simulate` | sim.js |
| `Alt+L` | `view.layers` | layers.js |
| `Alt+Shift+N`, `Alt+PgUp/PgDn`, `Alt+J`, `Ctrl+Shift+F` | `sheets.add/prev/next/jump/navigator` | sheets.js |
| `Alt+Shift+C/Z/V` | `proc.panel/sizeAll/overlay` | procdata-ui.js |
| `Alt+Shift+O/Y/L/H` | `docs.open/instruments/lines/hazop` | docs.js |
| `Alt+Shift+X/I/D/K/U` | `exchange.exportDEXPI/importDEXPI/exportDXF/backup`, `underlay.toggle` | exchange*.js |
| `Alt+Shift+F` | `diff.compare` | diff.js |
| `Alt+Shift+W/P/M/J` | `view3d.walk/plotPlan/measure/clash` | walk3d.js |
| `Alt+Shift+Q/E/A/S` | `templates.open`, `ai.explainDrawing/attachImage/voice` | ai/*.js |
| `Ctrl+K`, `Ctrl+Shift+P` | `help.commandPalette` | command-palette.js |

Free for future use: `Alt+Shift+B/G/R`, `Ctrl+Shift+K`, `Ctrl+Alt+*`. The integration test asserts that no two commands
share a shortcut (`PID.Commands.all()`, formatted, lower-cased).

The Help ▸ Keyboard shortcuts dialog groups commands by `group` using `GROUP_NAMES` / `GROUP_ORDER` in app.js (file,
edit, tool, pipe, view, insert, sheets, history, tools, process, docs, sim, help) and appends two static groups
(`MODE_ROWS`) for the simulation and 3D keys. A new command group should get a name there.

### 16.4 Command palette — `PID.CommandPalette` (js/command-palette.js, styles in css/integ.css)

`open(query?)`, `close()`, `isOpen()`, `entries(query)` → `[{name, label, group, shortcut, enabled, checked, recent}]`.
Lists every registered command with a `run` function (not `hidden`), so a feature's commands appear automatically —
give them a clear `label` and `group`. Scoring: every typed word must match a word start / substring, or the initials of
the label. Recent commands: localStorage `pid.cmdk` (8). Uses `UI.modal` (class `cmdk-modal`), so keys never reach
global shortcuts while it is open; the chosen command runs after the palette has closed.

### 16.5 Modes that exclude each other

Editor tools `'sim'` (simulation), `'diff'` (compare overlay) and `'underlay'` (underlay adjust) are exclusive: starting
one ends the other. The 3D view can be opened during the simulation (pipes are coloured by the simulation); the compare
overlay ends when the 3D view opens. Opening a dialog (documents, tidy, navigator) keeps the simulation running. None
of these modes write to the document; the simulation, compare overlay and 3D view leave the undo history untouched.

### 16.6 Integration tests

Headless Chrome scenarios (real mouse / keyboard) cover: boot with zero console errors at 1600, 1280 and 1024 px; no
shortcut conflicts; menus fit the window; chat → Check fixes (PSV, check valve, isolation, bypass) → Tidy → simulation
(document unchanged); multi-sheet + navigator + all-sheet print + simulation on sheet 2 + Calc tab + documents + DEXPI /
DXF / xlsx export; process data with size-all and undo; an old (schema 1, pre-feature) project imported through File ▸
Import, used with every feature and reloaded; dark theme on simulation, Calc, documents, 3D and the shortcut list; mode
interplay (simulation × 3D × compare × documents × sheets × tidy × undo); a 300-item drawing; the command palette.

## 17. Phase 0 foundation (tests, storage, security, installable app)

### 17.1 Tests (`package.json`, `tests/`)
- `npm run test:unit` — Node's built-in runner, no dependencies. `tests/helpers/load.mjs` runs app scripts in a VM with a
  small DOM stub (`loadPID(...files)`, `FOUNDATION` = core, model, symbols). Suites: `procdata-lib` (golden values from
  API 520 worked examples, the Moody chart and hand calculations), `model-migrate` (fixtures in `tests/fixtures/`),
  `pwa` (precache list vs. index.html, manifest, CSP), `claude-models`.
- `npm run test:e2e` — Playwright, driving the app from `file://` like a user. Locally it uses the installed Edge
  (`PW_CHANNEL=chrome` for Chrome), on CI Playwright's Chromium. `tests/serve.mjs` serves the folder on port 4173 for the
  http(s)-only tests. On a path containing `&` call `node node_modules/@playwright/test/cli.js test` (npm's Windows shims
  break on `&`; the npm scripts already do this).
- `.github/workflows/test.yml` runs unit tests, a syntax check of every script and the browser tests on every push to
  main and every pull request.

### 17.2 Schema versions (`model.js`)
`Model.SCHEMA` is the current drawing schema; `Model.MIGRATIONS[n](json)` upgrades a schema-n document to n + 1 in
place and `migrate()` runs the chain before normalising. Raising `SCHEMA` needs the step and a fixture. A document from a
newer schema opens as well as possible, keeps unknown keys, and gets `meta.newerSchema`; File ▸ Import warns about it.
Optional feature data keeps using `Model.migrateHooks` (no schema bump).

### 17.3 `PID.FileLink` (js/filelink.js) and `PID.Folder` (js/folder.js)
Save to file / Open file with the File System Access API. The link (project id → `FileSystemFileHandle`) is kept in the
separate IndexedDB database `pid-filelinks`: `{projectId, handle, name, path?}`; `path` = its place in the projects folder,
`{off: true}` without a handle = the user has stopped saving this project. Every change (commit, undo, restore, new name,
saved version) is written 1.2 s later, at most every 3 s, in the normal project-file format; the versions in it are
differences (17.11). Before a write, every 5 s and on focus the file's time and size are compared with the last known ones;
a changed file goes through `PID.Share.take` first. That waits (`busy`) while something is half done, a window, menu or list is
open or a field has just been clicked. A line that is being drawn goes on after a change, and windows that show the drawing
anew after every change (`UI.modal({live: true})`: edit table, documents) stay open. A field left alone for a minute is entered
and gets the focus back. `finish()` (another project is opened, or this one is deleted) waits for nothing and asks nobody: what
needs an answer stays in the browser until the project is open again. After `close()` the beginning of the file is read again
to see whether the own state is in it. State 'paused' (`WHY`): no permission, not decided, damaged, another project, newer app, gone, folder; the save
indicator says "File not up to date", and a click on it does what the button of the message does.
Bus: `filelink:change` {state: 'none' | 'active' | 'paused', fileName, projectId}, `filelink:written`, `filelink:progress`.

`PID.Folder` keeps the handle of one folder (key `*folder` in the same database). A project without a link gets a file there
with its first change (`adopt`); one that has a file there already (same `shareId`) takes that. When the names differ and the
project has not read or written that file itself (`mine`), the user is asked first: two plants made from one standard file have
the same origin. A file in the folder is opened
through the folder's handle, so one permission is enough for all. `list()` reads only the beginning of each `.pid.json` (two
levels of subfolders) and gives the files with something that this browser does not have, among them the copies that a cloud
folder makes when two computers were offline. A renamed file is found again by its `shareId`.
Tests: `filelink.spec`, `folder.spec` (a folder shared by two browser contexts, and real handles from the browser's own file
system).

### 17.4 `PID.Health` (js/health.js)
Persistent-storage request, a warning above 80 % of the quota, and a backup reminder (projects changed since the last
backup and the backup older than 14 days; dismissing snoozes 3 days). `exchange.js` emits `backup:done` after a backup
download. Meta keys `health.lastBackup`, `health.firstSeen`, `health.snoozeUntil`. Command `help.storage`.

### 17.5 `PID.PWA` (js/pwa.js, sw.js, manifest.webmanifest, icons/)
Only over http(s): adds the manifest link and registers `sw.js` (network first, cache fallback, everything precached at
install). The manifest's `file_handlers` let the installed app open `.pid.json` files through `PID.FileLink.openHandle`.
On `file://` it does nothing.

### 17.5a `PID.Guide` (js/guide.js, css/guide.css)
Guided tour, command `help.tour` (Help menu and the welcome guide). `STEPS` lists `{id, title, text, targets, side, tab,
need}`: a step whose `need` command does not exist is left out, the first group of `targets` with something visible is
ringed, `{command}` in a text becomes that command's current shortcut. **Moving or renaming a part of the screen means
checking its step** (tests/e2e/guide.spec.mjs fails when a step finds nothing to ring). The tour never commits and never
writes preferences: panels open through `PID.App.peekPanel(side)` (returns the function that folds it again) and tabs
switch with `{persist: false}`. `#guide` (z-index 900) lies below dialogs, menus and toasts.

### 17.5b `PID.Tour3D`, nozzle headers, ball valve data
- `PID.Tour3D` (js/tour3d.js, styles in css/view3d.css): the **Tour** tab of the P&ID | 3D switch, a camera flight through the
  live plant (`View3D._state()`), and its movie (MediaRecorder on a canvas). Commands `view.tour3d`, `view.recordTour3d`. Not
  to be confused with `PID.Guide`, the tour of the screen.
- `item.nozzles` (core.js `itemNozzles`, `headerGeom`; normalised in model.js): sizes and flanges on built-in ports, extra
  nozzles, and headers whose branches are ports. `PID.HeaderLayout` (js/headerlayout.js) keeps the headers of one item clear
  of each other and finds the `fittings` standing on them, which move and are deleted with the equipment (editor.js
  `withFittings`). Items on a locked layer stay out of this (`PID.isLocked`), and what it draws is added with `doc.addNew`.
- `PID.ValveData` (js/valvedata.js): nominal ball valve dimensions for Properties, lists and datasheets.
- Tests: `tests/e2e/tour3d.spec.mjs`.

### 17.6 Recovery of damaged drawings
`Model.inspect(json, count)` → `{ok, broken, items, lost, problems}` looks at a stored drawing before `migrate()` makes the
best of it; `count` is `stats.items` of the record. `inspect(migrate(x)).ok` always holds, so a drawing is recovered once.
- `Projects.open()` inspects first. `rescue()` keeps the stored drawing as a version with `damaged: true`, then stores the
  newest version without damage (structure broken, or more than half of the items lost) or the drawing without the lost
  items. If the version cannot be kept, or nothing is readable, nothing is written. A record that cannot be read is tried
  again for 1.5 s first; it cannot be kept as a version, because that would need reading it.
- When `doc.load` throws, the project that was open stays open, so autosave cannot write into the wrong project.
- `Store`: when `getAll` fails, lists are read record by record; an unreadable project is listed as `{id, unreadable: true}`.
  A failing read no longer switches the backend when the database itself opens. Local-storage entries that are not valid
  JSON are kept.
- `Health.checkAll()` inspects every project and version; `Exchange.collectBackup()` returns `missing`.
Tests: `model-inspect` (unit), `recovery.spec` (browser).

### 17.7 Title block templates (`js/titleblock-lib.js`, `js/titleblock.js`)
- `sheet.tbTemplate` holds the whole template (data in mm on paper; format in the head of titleblock-lib.js). Absent or null =
  the standard block of sheet.js, drawn exactly as before. `Model.migrate` cleans it with `TitleBlockLib.normalize` (only
  `data:image/…;base64` logos up to 300 kB; reserved field keys refused).
- `TitleBlockLib.grid(t)` places the cells; `fixSpans` guarantees that they never overlap. `fill` resolves `{field}`.
- `Sheet.layout` uses `templateLayout` and returns `mm` (one template millimetre in drawing units); `Sheet.drawTemplate` draws.
  Values of own fields are ordinary keys of `sheet.titleBlock`; sheets.js shares them between sheets like the company.
- `PID.TitleBlocks`: `open()`, `design(t, onSave)`, `apply(t, {all})`, `library()`, `store(t)`, `defaultTemplate()` (used by
  `Projects.create`), `importFile(file)`. Library: Store meta key `titleblock.library`.
Tests: `titleblock-lib` (unit), `titleblock.spec` (browser).

### 17.8 Line data (`js/linedata-lib.js`, `js/linedata.js`)
- Fields in `pipe.props` (barg, °C, mm): `opP, opT, designP, designT, designTmin, designPmin, testP, testMedium (H|P|S), insThk,
  tracing (ST|ET|HW|SJ), traceT, pwht (Y|N)`; `LineDataLib.FIELDS` is the single list of names, units and options.
- `parse(key, value)` reads texts with units (null = unreadable); `Model.migrate` runs `normalize` on each pipe.
- `effective(pipe, pieces)` = own values, completed from pieces with the same line number; `merge(pieces)` = governing values.
- `requiredTest(data, cls)` (B31.3 §345) and `check(data, cls)` feed the panel, the rules `line.design`, `line.test`,
  `line.heat` and the line list (`docs-gen.js`, `linePieces`).
Tests: `linedata-lib` (unit), `linedata.spec` (browser).

### 17.9 Edit table (`js/grid-lib.js`, `js/grid.js`)
- `GridLib.table(ctx, view)` turns all sheets into columns and rows (views: lines, pieces, equipment, valves, instruments,
  other). Columns of symbols come from their `fields`; those of lines from `LineDataLib.FIELDS`. Cells are display texts.
- `GridLib.plan(ctx, table, edits)` checks texts and returns patches without touching the drawing; `Grid.apply(doc, patches,
  label)` writes them. Items on closed sheets go through a temporary silent `PID.Doc`, so that the model's rules apply there too.
- An edit whose text equals the shown text is no change; this makes copy, edit in Excel and paste back safe.
- `grid.js` keeps only the rows in view in the page (fixed height `ROW_H`). Keys are handled on the grid element, which holds
  the focus; a cell's input exists only while typing.
Tests: `grid-lib` (unit), `grid.spec` (browser).

### 17.10 Excel round trip (`js/excel-lib.js`, `js/excel.js`)
- `ExcelLib.spec` writes the tables of `GridLib` for `PID.XLSX` (styles `text`, `number`, `ro`; drop-down lists). Text cells have
  the Excel format *Text*, so that `1/2` does not become a date. The hidden sheet `_original` holds the exported texts.
- `ExcelLib.changes` compares three ways: Excel against the original (a change?), the original against the drawing (a
  conflict?). Rows are found by key, or by item ids when a line was renumbered; columns by heading, in the file's units.
- `Excel.readWorkbook` reads values from .xlsx (shared and inline strings, any namespace prefix). Limits on size, rows and
  unpacked data; documents with a DTD are refused. `Zip.read` has `only` and `max` for this and stops at the declared size.
- Applying goes through `GridLib.plan` and `Grid.apply`, as in the edit table.
Tests: `excel-lib` (unit), `excel.spec` (browser).

### 17.11 Shared projects (`js/merge-lines.js`, `js/merge-lib.js`, `js/share-lib.js`, `js/share.js`)
- A *state* is the drawing as it was written to a file: `{id, seen, doc}`. Its id is `<session>.<n>` (one session per tab), and
  `seen = {session: highest n}` says which states it contains. The project record holds `share {id, seen, file, gone}`, always
  stored in one step with the drawing. Store meta `share.<project id>` is the memory of states read and written (differences,
  up to 600 states or 8 MB).
- File: `project.shareId` (the same in all copies of a project) and `sync {v, id, seen, by, at}` before `doc`; after it `versions`
  (each as the difference from its neighbour), `gone` (keys of deleted versions) and `past` (the states before this one).
  Exported files and backups carry the same, so they can come back. A file from an older app gets its identity from its content.
- `Share.take` → `ShareLib.plan`: 'known' | 'old' (an earlier state was put back) | 'same' | 'merge' | 'apart'. The base is the
  newest state that both contain; when both have combined the same states separately, `MergeLib.common` combines the bases, and
  what was in conflict stays open in it. 'old' and 'apart' ask which drawing stays; the other one becomes a version.
- `MergeLib.merge(base, mine, theirs, choose)`: per field. Fields that only make sense together count as one (`GROUPS`,
  `INNER`: route, position, design pressure and temperature …); lists with an id / key / code / rev by element, notes line by
  line, line numbers by their parts. A deletion never wins over a change, nor over a new line connected to the item, without
  being chosen. `notes` names tags, loops,
  line and drawing numbers that both sides have given at the same time. Not merged: the open sheet, view settings, time stamps.
- Lines (`PID.MergeLines`): a valve cuts a line into two items, deleting it joins them, and Reverse turns one round. So before
  anything is compared, the same cuts, joins and directions are brought into all three versions (`straight`, `cut`, `join`), and
  afterwards every piece is hung where it belongs. A size or a route changed on one computer then meets the valve put in on
  another. Ends that a merge pulls off a nozzle or a branch are led there by the editor's own routing (`Pipes.follow`,
  `Pipes.followTee`; `heal`), also on sheets that are not open.
- `MergeLib.clean` brings closed sheets to the form open ones have; both sides of every comparison go through it.
- `History.rebase(json, fn)` keeps what came in for the undo steps before it; a step is brought up to date when somebody goes
  there, so undo takes back only what was done here. An item that somebody else has worked on since then stays, whole
  (`fn.stays`, a message says so).
- Restore with "Replace same projects" and import never replace anything before the new project is stored.
- Not in a linked file: the activity log, automatic versions and pictures for tracing.
Tests: `merge-lib`, `merge-lines` (the app's own editing functions on random drawings) and `share-lib` (computers with bad
networks, crashes and copies) as unit tests;
`share.spec`, `share-cases.spec` (several browser contexts with one file).

## 18. Piping classes (`js/specs-lib.js`, `js/specs.js`)

- `PID.SpecLib` is pure logic with no DOM: `STARTERS`, `normalizeClass`, `normalizeSettings`, `allowable(cls, T)`
  (linear interpolation in the P–T table, null outside it), `checkDesign(cls, {P, T, Tmin})`, `valveType(symbolId)`,
  `valveCode`, `wallCheck(cls, size, {P, T})` (B31.3 eq. 3a, W = 1, Y = 0.4; returns `ok: null` with a reason instead
  of guessing), `summary`. `flangeAllowable(cls, T)` and `flangeExcess(cls)`
  use the B16.5 table `FLANGE` by `cls.group` and the class parsed from `cls.rating`. Classes may carry `group`, `stress` [[°C, MPa]], `E` and `millTol` (%). Units are barg, °C and mm. Unit tests: `tests/unit/specs-lib.test.mjs`.
- `PID.Specs` holds the project's classes in `doc.settings.specs = {v: 1, classes}`. Lines keep the class code in
  `props.spec` (unchanged, so the line-number builder, DEXPI and the line list keep working) and design conditions in
  `props.designP / designT / designTmin` (SI; the panel converts for US units). Picking a starter code copies the class
  into the project (`adopt`), so a drawing never changes when the starter list does.
- Check rules `spec.unknown`, `spec.rating`, `spec.flange`, `spec.wall`, `spec.break`, `spec.valve` are pushed into `PID.Lint.RULES` at init (like
  ProcData's rules). `spec.unknown` has a fix (`adopt`).
- Properties calls `PID.Specs.propsSection(d, item, {section, row, numberInput, bind, act})` for lines and valves.
  The line-list generator (`designOfEnds` in docs-gen.js) prefers the line's own design values over the equipment's.
- Browser tests: `tests/e2e/specs.spec.mjs`.

## 19. Tag rules and registry (`js/tags-lib.js`, `js/tags.js`)

- `PID.TagLib` (pure; loaded before model.js) is the only place that decides a next number. Rules are in
  `doc.settings.tags = {v: 1, format, area, digits, keepDeleted, reserved, retired}`; without them numbering is
  `PREFIX-<highest + 1>`. `Doc.nextTag(prefix, {skip})` and `Doc.nextLoop({skip})` call it. New code that makes tags must
  use those, or test candidates with `TagLib.blocked` / `blockedLoop` (as paste, Renumber and AutoDraw do).
- `Doc.tagItems()` gives the items whose tags count; js/sheets.js overrides it to include every sheet.
- `Doc.commit()` emits `doc:precommit` on the bus while the document is dirty. `PID.Tags` uses it to add the tags of
  deleted items to `retired`, so the deletion and the list change are one undo step.
- Check rules: `tag.blocked`, `tag.format`. Tests: `tests/unit/tags-lib.test.mjs`, `tests/e2e/tags.spec.mjs`.

## 20. Layers (`js/layers-lib.js`, `js/layers.js`)

- `PID.LayerLib` (pure; loaded before model.js). Rules: `doc.settings.layers = {v: 1, auto: {<id>: {visible, locked, print,
  color}}, list: [{id, name, …same}]}`. `item.layer` (absent = automatic) names a layer; an unknown id falls back to the
  discipline layer from `autoLayer(item, doc)`, so deleting a layer never touches items, on any sheet.
- `states(doc)` → `Map id → layer state`, or null while all layers are in their default state (no cost then). The map is
  kept until `doc.rev`, the rules or the symbol library change: read it, never change it. `isHidden`, `layerLocked` and
  `isPrinted` use it. `library:change` counts because a custom symbol of another category moves its items to another
  discipline layer; the renderer, the selection and the panel follow at once.
- Drawing: render.js uses it for colour, the class `layer-hidden`, line jumps and line-number places (`computeLabels`
  option `skip`). `Render.renderStatic(…, {output: true})` leaves out what does not print, with the numbers where they are
  on the screen; `{screen: true}` leaves out only what is hidden. Every drawing that leaves the app is `output` (DXF,
  `Export.buildSVG`); every picture inside the app is `screen` (Compare, and `buildSVG` with `thumbnail` or `screen`).
  DEXPI and 3D files do not look at layers; their dialogs say so when one is hidden or does not print.
  `visibleBounds(doc)` and `printedBounds(doc)` measure what is shown and what is printed. The legend and the equipment
  header (sheet.js `printedItems`) list only printed items. What draws over items skips hidden ones: hover outline,
  hydraulic overlay, simulation (but not a trace or a what-if, which the user asked for).
- Revisions: `Diff.compute` does not count a switched layer as a change of its items. `result.print` = `{on, off}` holds the
  items that only one of the two versions prints; the dock and the dialogs name them. Clouds go around changes that print
  and around `print.on` (`cloudable`). `cloudsLeftOut(doc)`: clouds whose own layer keeps them off the paper; said by the
  dialogs, by the DXF export and by Check.
- **`PID.isLocked(item, doc)`** is the test for "may this be moved, reshaped or deleted?" (own lock or layer lock). A
  layer lock does not hold items added since the last commit (`doc.fresh`): a command must be able to route, cut and move
  what it draws. Code that keeps connected lines attached (`followComponents`, `syncTees`) tests only `item.locked`, so
  lines on a locked layer follow. Every other path that changes geometry must test it: Properties disables its fields
  (`unlockedOnly`), `Tidy.plan` refuses, a check fix returns false, AutoDraw does not cut the line. AI edits have a net
  under all operations: `runOps` compares the locked items before and after each one (`lockedItems`) and takes it back when
  one was changed. AutoDraw in the mode `replace` is the exception: it replaces the whole drawing.
- Items that replace others keep their layer: a line that is cut (pipes.js, AI `reconnect`, AutoDraw) and Tidy (`keepLooks`).
- A gesture that is cancelled puts back the branches of the lines it changed as well: `Pipes.withBranches(doc, ids)`, in the
  editor `plan.branches` (not in `plan.affected`, whose items are no targets for magnets and alignment).
- editor.js drops hidden items in `setSelection`, `snap`, magnets, the marquee, zoom to fit and find; pipes.js in its own
  snapping. **What is new in the drawing is added with `doc.addNew`** (it calls `LayerLib.onActive`), by tools, templates,
  check fixes and AI edits alike; plain `doc.add` is for copies, for pieces of a line that is cut and for whole drawings.
  AutoDraw does the same in the mode `append` (end of `realize`). A layer that is hidden or locked takes no new items
  (`takesNew`), and a copy of its items goes to the automatic layer. The clipboard carries the names of the layers, because
  another project has other ids.
- DXF: discipline layers keep the finer `PID-*` layers, user layers are `PID-U-<NAME>` (`dxfNames`), clouds `PID-REVISION`.
- `PID.Layers` is the panel (`view.layers`), the command `view.showAllLayers` and the Check rule `layer.output`. Its controls
  are made once and updated in place, so a click or a name being typed is never lost. The panel belongs to the drawing: it
  leaves the 3D view, and it is not offered while the simulation or Compare has its own panel in that place. It says once per action when new items
  land on a hidden or locked layer, and when a jump leads to a hidden item (`tellHidden`, called by `Editor.select`). The
  underlay row drives `PID.Underlay`, which emits `underlay:change`.
- Tests: `tests/unit/layers-lib.test.mjs`, `tests/e2e/layers.spec.mjs` (panel, pictures, output), `layers-edit.spec.mjs`
  (locks, hidden items while editing).
