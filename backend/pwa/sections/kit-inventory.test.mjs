import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import test from 'node:test';
import ts from '../../node_modules/typescript/lib/typescript.js';

const root = new URL('../ui/kit/', import.meta.url);
const names = line => line?.trim().split(/\s+/).filter(Boolean) || [];

// Запись вида «компоненты | часть общего блока | управление и утилиты | переэкспорт/фасад».
// Семейства и примеры сопоставлены в Crew KIT.md, фактический DOM проверяет kit-browser.test.mjs.
const inventory = {
  'atlas-map.js': 'atlasMap',
  'auto-more.js': 'autoMore | moreSentinel listPagination',
  'badges.js': 'badge status || SUPPLY_STATUS INVOICE_STATUS supplyKey STOCK_STATUS COST_CENTER PRIORITY DESIGN_STATUS ORDER_PRIORITY',
  'basics.js': 'fileButton select field textInput badge card actions clamp row headbar segmented link grp sku section stack scroll fieldRow stat stats pad toolbar boardStatic layout ||| button iconButton empty tabs hint tileGrid landing miniChart navList photoStrip',
  'blocks.js': 'hint tileGrid catalogShelves landing miniChart navList photoStrip',
  'board-drag.js': '| boardDrag',
  'board-partition.js': '| boardCheckbox paintBoardGroups',
  'board.js': 'mountBoard',
  'body-layer.js': '|| isTopBodyLayer mountBodyLayer',
  'busy.js': 'busyBlock failBlock busyBtn',
  'buttons.js': 'button iconButton',
  'card-gallery.js': 'gallery | cardPhotos',
  'card-menu.js': 'fillCardMenu',
  'card-parent.js': '| cardParent registerCardParent',
  'card-tabs.js': '| buildCardTabs',
  'card-view.js': '| cardViewLoader',
  'card.js': 'openCard | LAYOUTS',
  'catalogue-filter.js': '| catalogueFilter',
  'crumbs.js': '| crumbsEl | setCrumbs setCrumbTail',
  'dialog.js': 'modal confirmDlg || withConfirm',
  'drag.js': '| draggable | MOUSE_PX TOUCH_PX HOLD_MS dragStep isDragging justDragged afterDrag',
  'empty.js': 'empty | emptyState',
  'entity-panel.js': 'entityPanel',
  'errors.js': '|| errText isFailure actionText installGlobalErrors',
  'filter-panel.js': 'filterPanel',
  'filter.js': 'chipsFilter facetFilter stepFunnel || ftQuery ftParams | filter parseFt',
  'folder-tile.js': 'folderTile',
  'form-errors.js': '|| default',
  'form.js': 'buildForm | formSaveControl',
  'funnel.js': 'funnel',
  'gallery.js': 'carousel openZoom',
  'guide.js': 'cat unit chain flow want note toggle diagram steps source progress checklist beforeAfter ||| guide',
  'index.js': '||| fileButton select field textInput badge card actions clamp row headbar segmented link grp sku section stack scroll fieldRow stat stats pad toolbar boardStatic layout button iconButton empty tabs hint tileGrid landing miniChart navList photoStrip board table treeTable links panel entityPanel mobile catArt typeArt typeIconList modal confirmDlg withConfirm openPdfPreview toast toastError failBlock busyBlock errText mountList autoMore qtyInput folderTile srcBox srcLegend srcPaint targetPicker targetNote targetShort orderLines lineCode openCard pick enhanceSelect isLong attachCombo tagPick attachSuggest filter chipsFilter stepFunnel facetFilter parseFt ftQuery ftParams SUPPLY_STATUS INVOICE_STATUS STOCK_STATUS DESIGN_STATUS ORDER_PRIORITY PRIORITY supplyKey openPopMenu draggable afterDrag carousel uploadPhoto photoDrop sideForm sideNote openSide crumbTail buildForm similarBox searchBox readonlyGroup readonlyGroups photoField guide stageBar headStats funnel planner posPic posPicOf catalogShelves',
  'links.js': 'links',
  'list-chips.js': '| paintChips',
  'list-periods.js': '| paintPeriods | periodState',
  'list-rows.js': '| rowActions paintGallery paintRows emptyBlock | longPress',
  'list-tiles.js': '| optBtn paintTiles',
  'list-view.js': '|| listQuery viewStore listKeys',
  'list.js': 'mountList',
  'mark.js': '|| mark markEl',
  'mobile.js': 'bigButton screen choice tiles feed dateChoice qty textField error drill done scan || scanSupported | mobile catArt typeArt typeIconList',
  'panel.js': 'panel',
  'pdf-preview.js': 'openPdfPreview',
  'photos.js': 'photoField | photoDrop | uploadPhoto pasteTarget isPdf',
  'pick.js': 'pick tagPick | attachCombo enhanceSelect attachSuggest | isLong',
  'planner-axis.js': '| plannerAxis',
  'planner-bar.js': '| plannerBar',
  'planner-tree.js': '|| buildTree visible',
  'planner.js': 'planner || fitPx',
  'pop-menu.js': 'openPopMenu || moveMenuFocus closePopMenu isOpenFor',
  'pos-pic.js': 'posPic ||| posPicOf',
  'qty-input.js': 'qtyInput',
  'readonly.js': 'readonlyGroup ||| readonlyGroups',
  'recent-cards.js': 'recentCardsButton || recentRecorder',
  'registry.js': '| registryView',
  'screens/blocks.js': 'infoCard overviewGrid cardPhotoPanel nextCard boardCard positionsTable footerBar ||| warnCard',
  'screens/card.js': 'screenCard',
  'searchbox.js': 'searchBox',
  'selection-actions.js': '| selectionActions',
  'side-form.js': 'sideForm sideNote | noteField | openSide',
  'similar.js': 'similarBox',
  'src.js': 'srcBox srcLegend | srcPaint',
  'stage-bar.js': 'stageBar headStats',
  'stock-pic.js': 'pic',
  'table.js': 'table',
  'tabs.js': 'tabs',
  'target-picker.js': 'targetPicker targetNote targetShort || orderLines lineCode',
  'task-discussion.js': 'taskDiscussion',
  'task-photos.js': 'taskPhotos',
  'toast.js': 'toast toastError',
  'tree-table.js': 'treeTable',
  'warn-card.js': 'warnCard',
};

function exportNames(file, source) {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const exports = [];
  for (const node of tree.statements) {
    if (ts.isExportDeclaration(node)) {
      assert.ok(node.exportClause?.elements, 'Явно перечислите экспорт ' + node.getText(tree));
      exports.push(...node.exportClause.elements.map(element => element.name.text));
    } else if (ts.isExportAssignment(node) && !node.isExportEquals) {
      exports.push('default');
    } else if (node.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.ExportKeyword)) {
      if (ts.isVariableStatement(node)) exports.push(...node.declarationList.declarations.map(d => d.name.getText(tree)));
      else exports.push(node.name.getText(tree));
    }
  }
  return exports.sort();
}

test('Каждый экспорт и подкаталог kit классифицированы', async t => {
  const files = (await readdir(root, { recursive: true })).map(file => file.replaceAll('\\', '/')).sort();
  const code = files.filter(file => file.endsWith('.js'));
  assert.deepEqual(code, Object.keys(inventory).sort());
  const counts = [0, 0, 0, 0];
  for (const file of code) {
    const groups = inventory[file].split('|').map(names);
    groups.forEach((group, i) => { counts[i] += group.length; });
    const expected = groups.flat().sort();
    assert.equal(new Set(expected).size, expected.length, file);
    assert.deepEqual(exportNames(file, await readFile(new URL(file, root), 'utf8')), expected, file);
  }
  const css = files.filter(file => file.endsWith('.css'));
  assert.deepEqual(css, ['atlas-map.css', 'design-board.css', 'desk.css', 'kit.css', 'offer-editor.css', 'offer-position.css', 'registry.css', 'stage-bar.css', 'timeline.css']);
  t.diagnostic(`${code.length} JS, ${css.length} CSS, ${files.filter(file => file.endsWith('.test.mjs')).length} локальных тестов, ${names(inventory['index.js'].split('|')[3]).length} имён index.js`);
  t.diagnostic(`${counts.reduce((sum, count) => sum + count, 0)} экспортов по путям = ${counts.join(' + ')} (компонент, часть, управление, переэкспорт/фасад)`);
});
