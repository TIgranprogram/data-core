import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

// Без Inventor проверяем границу протокола VB ↔ API; транзакцию и редакции — серверными тестами.
const rule = readFileSync(new URL('./passport-images.iLogicVb', import.meta.url), 'utf8');
const pick = rule.match(/Function PickProductPlan[\s\S]*?End Function/)?.[0];
const upload = rule.match(/Function UploadPassportImages[\s\S]*?End Function/)?.[0];

test('после подтверждённого импорта открывается обновлённый экземпляр', () => {
  assert.match(rule, /Dim target As String = UploadPassportImages[\s\S]*?APP_BASE & target[\s\S]*?ProcessStartInfo\(productUrl\)/);
  assert.match(rule, /routes.Add\("#passports\?open=" & ApiId\(item\)\)/);
  assert.match(rule, /If routes.Count=1 Then Return routes\(0\)/);
  assert.doesNotMatch(rule, /#products\?bookFor=|HttpMethod\.Post, "passports/);
  assert.doesNotMatch(rule, /Ранее выданный паспорт сохранит прежний снимок/);
  assert.match(rule, /Номера сохранены\. Прежние данные — в истории редакций/);
});

test('при неизменной отправке учитываются пропуски и прежний контекст перед выбором карточки', () => {
  const target = rule.match(/Function PassportTarget[\s\S]*?End Function/)[0];
  const repeat = target.indexOf('If JsonString(saved,"status")="unchanged"');
  const registry = target.indexOf('"passports/by-order?productId="');
  const context = target.indexOf('JsonString(context,"contextToken")<>contextToken');
  const choice = target.indexOf('If routes.Count=1');
  assert.ok(repeat >= 0 && repeat < registry && registry < context && context < choice);
  assert.match(target, /excluded\.Add\(ApiId\(item\)\)/);
  assert.match(target, /If excluded\.Contains\(id\) Then Continue For/);
  assert.match(target, /routes\(pick\.SelectedIndex\)/);
});

test('из контекста формируется один комплект PNG с разметкой для бетонирования', () => {
  assert.ok(pick.includes('importPath & "-context"'));
  const uploadAt = upload.indexOf('Dim overviewId As String = UploadPng');
  const commitAt = upload.indexOf('Global.System.Net.Http.HttpMethod.Post, importPath, body');
  assert.ok(uploadAt > 0 && commitAt > uploadAt);
  assert.equal((upload.match(/UploadPng\(client,/g) || []).length, 4);
  assert.match(upload, /If supportCount>1 Then\s+stage = "Загрузка разметки ям"\s+images.Add\(New With \{.kind = "holes", .photoId = UploadPng\(client, holesPath\)/);
  assert.ok(upload.indexOf("Not plan.SupportsHoles") < uploadAt);
  for (const [kind, variable] of [['overview', 'overviewId'], ['dimensions', 'dimensionsId'], ['foundation', 'foundationId']]) {
    assert.ok(upload.includes(`New With {.kind = "${kind}", .photoId = ${variable}}`));
  }
  assert.ok(upload.includes('{"contextToken",contextToken}'));
  assert.ok(upload.includes('If concrete Then payload.Add("supportCount",supportCount)'));
  assert.ok(rule.includes("If feet.Count>1 Then MakePitLayout("));
  assert.doesNotMatch(upload, /AttachPassportImage|HttpMethod\.Delete|"PATCH"|payload\.Count = 0/);
  assert.doesNotMatch(rule, /Sub VerifyReadSlots|Function AttachPassportImage|Function DimensionsMatch/);
});

test('C325: буквы на осях разреза А–А, легенда без размеров и числа в данных изделия', () => {
  const cut = rule.match(/stage = "Габариты по разрезу"([\s\S]*?)stage = "Экспорт схемы установки в PNG"/)?.[1];
  assert.ok(cut);
  assert.match(cut, /AddArrowLine\(cutDims, tg, secLeft, dimY, secRight, dimY\)/);
  assert.match(cut, /AddArrowLine\(cutDims, tg, dimX, secBottom, dimX, secTop\)/);
  const notes = [...cut.matchAll(/^\s*(?:Dim legend As Inventor\.GeneralNote = )?SchemeNote\(cutNotes, tg, (.*), "([^"]+)", [\d.]+\)$/gm)];
  assert.deepEqual(notes.map(([, position, label]) => [position, label]), [
    ['secCenterX - 0.1, dimY + 0.55', 'Д'],
    ['dimX + 0.3, (secTop + secBottom) / 2 + 0.25', 'Ш'],
    ['secCenterX, labelY - 0.65', 'Д — длина сечения; Ш — ширина сечения'],
  ]);
  assert.doesNotMatch(cut, /MmLabel|section\.(?:Width|Height)\s*\/\s*section\.Scale/);
  assert.match(cut, /schemeLeft[^\r\n]*legendBounds\.MinPoint\.X/);
  assert.match(cut, /schemeRight[^\r\n]*legendBounds\.MaxPoint\.X/);
  assert.match(cut, /schemeBottom[^\r\n]*legendBounds\.MinPoint\.Y/);
  assert.match(rule, /section\.Label\.FormattedText = .*ScaleText\(section\.Scale\)/);
  assert.match(rule, /If depthMm > 0 Then SchemeNote\([^\r\n]*"Г"/);

  const dims = rule.match(/Function AddDimensions[\s\S]*?End Function/)?.[0];
  assert.ok(dims);
  assert.deepEqual([...dims.matchAll(/AddLabel\([^\r\n]*"([ДШВ])"\)/g)].map(([, label]) => label), ['Д', 'В', 'Ш']);
  assert.match(dims, /Return New Double\(\) \{RoundMm\(lengthMm\), RoundMm\(widthMm\), RoundMm\(heightMm\)\}/);
  assert.match(upload, /If writeSize Then confirmed.Add\("dimensions", New With \{\s+\.length = dimensions\(0\), \.width = dimensions\(1\), \.height = dimensions\(2\), \.unit = "мм"\}\)/);
});

test('C327: реальные размеры сечения уходят отдельно только с поддержкой сервера и согласием', () => {
  const cut = rule.match(/stage = "Габариты по разрезу"([\s\S]*?)stage = "Экспорт схемы установки в PNG"/)?.[1];
  const measurement = rule.match(/Function MeasureSection[\s\S]*?End Function/)?.[0];
  assert.ok(cut && measurement);
  assert.match(rule, /Dim sectionDimensions As Double\(\) = Nothing/);
  assert.equal((rule.match(/sectionDimensions = MeasureSection\(/g) || []).length, 1);
  assert.match(cut, /sectionDimensions = MeasureSection\(section.Width, section.Height, section.Scale\)/);
  assert.match(cut, /If Not online OrElse Not plan.SupportsSectionDimensions Then\s+Dim legend .+"Д — длина сечения; Ш — ширина сечения"/);
  assert.doesNotMatch(cut, /FormatMm|sectionDimensions\(/);
  assert.match(measurement, /Not Double.IsFinite\(scale\) OrElse scale <= 0 Then Return Nothing/);
  assert.match(measurement, /lengthMm As Double = RoundMm\(viewWidth \/ scale \* 10\)\s+Dim widthMm As Double = RoundMm\(viewHeight \/ scale \* 10\)/);
  assert.match(measurement, /Not Double.IsFinite\(lengthMm\) OrElse Not Double.IsFinite\(widthMm\) OrElse lengthMm <= 0 OrElse widthMm <= 0 Then Return Nothing/);
  assert.match(pick, /SupportsSectionDimensions=context.TryGetProperty\("supportsSectionDimensions",capability\) AndAlso capability.ValueKind=Global.System.Text.Json.JsonValueKind.True/);
  assert.match(upload, /Dim writeSection As Boolean = plan.SupportsSectionDimensions AndAlso sectionDimensions IsNot Nothing AndAlso\s+MessageBox.Show\([\s\S]*?FormatMm\(sectionDimensions\(0\)\)[\s\S]*?FormatMm\(sectionDimensions\(1\)\)[\s\S]*?MessageBoxDefaultButton.Button2\) = DialogResult.Yes/);
  assert.match(upload, /If writeSection Then confirmed.Add\("sectionDimensions", New With \{.length = sectionDimensions\(0\), .width = sectionDimensions\(1\)\}\)/);
});

test('только подтверждённые конечные числа, отказ ничего не очищает', () => {
  assert.match(upload, /Dim sizeKnown As Boolean = .*mm > 0 .*Not Double.IsInfinity\(mm\).*Not Double.IsNaN\(mm\)/);
  assert.match(upload, /Dim massKnown As Boolean = massKg > 0 .*Not Double.IsNaN\(massKg\)/);
  assert.match(upload, /Dim writeSize As Boolean = sizeKnown AndAlso\s+MessageBox.Show/);
  assert.match(upload, /Dim writeMass As Boolean = massKnown AndAlso\s+MessageBox.Show/);
  assert.match(upload, /Материалы всех деталей в Inventor проверены/);
  assert.match(upload, /"Масса изделия", MessageBoxButtons.YesNo, MessageBoxIcon.Warning,\s+MessageBoxDefaultButton.Button2/);
  assert.doesNotMatch(upload, /writeSizeAndMass/);
  assert.match(upload, /If writeSize Then confirmed.Add\("dimensions", New With \{\s+\.length = dimensions\(0\), \.width = dimensions\(1\), \.height = dimensions\(2\), \.unit = "мм"\}\)/);
  assert.match(upload, /If writeMass Then confirmed.Add\("weightKg", massKg\)/);
  assert.match(upload, /If writeDepth Then confirmed.Add\("foundationDepth", depthMm\)/);
  assert.match(upload, /Dim writeDepth As Boolean = depthApplicable AndAlso depthMm >= 0 .*Not Double.IsNaN\(depthMm\)/);
});

test('C241: явный выбор из контекста и отмена раньше любого upload', () => {
  const choose = rule.match(/Function ChooseInstallation[\s\S]*?End Function/)?.[0];
  assert.ok(pick.indexOf('ChooseInstallation(context)') > pick.indexOf('importPath & "-context"'));
  assert.match(pick, /If installation.ValueKind = Global.System.Text.Json.JsonValueKind.Undefined Then Return False/);
  assert.doesNotMatch(pick, /UploadPng/);
  assert.ok(rule.indexOf('If Not PickProductPlan') < rule.indexOf('Dim target As String = UploadPassportImages'));
  assert.match(choose, /variants.GetArrayLength\(\) = 0 Then Throw/);
  assert.match(choose, /Dim selected As Integer = -1/);
  assert.match(choose, /If String.Equals\(id, currentId, StringComparison.Ordinal\) Then selected = choices.Count - 1/);
  assert.match(choose, /selectBox.Items.Add\(name\)/); // Unicode-имя из ответа, не код/захардкоженный ID.
  assert.match(choose, /\.DropDownStyle = Global.System.Windows.Forms.ComboBoxStyle.DropDownList/);
  assert.match(choose, /\.Enabled = False/);
  assert.match(choose, /If dialog.ShowDialog\(\) <> DialogResult.OK OrElse selectBox.SelectedIndex < 0 Then Return Nothing/);
  assert.doesNotMatch(choose, /HttpMethod|UploadPng|[a-f0-9]{24}|SelectedIndex = 0/);
});

test('C241: тип третьего листа и применимость глубины берутся из выбранного профиля', () => {
  const choose = rule.match(/Function ChooseInstallation[\s\S]*?End Function/)?.[0];
  assert.match(choose, /kind <> "mounting" AndAlso kind <> "foundation"/);
  assert.match(choose, /Not item.TryGetProperty\("depthApplicable", depth\)/);
  assert.match(choose, /depth.ValueKind <> Global.System.Text.Json.JsonValueKind.True AndAlso depth.ValueKind <> Global.System.Text.Json.JsonValueKind.False/);
  assert.match(choose, /JsonString\(item, "thirdImportKind"\) = "mounting", "схема монтажа", "схема фундамента"/);
  assert.match(upload, /Dim depthApplicable As Boolean = installation.GetProperty\("depthApplicable"\).GetBoolean\(\)/);
  assert.match(upload, /confirmed.Add\("installationTypeId", installationId\)/);
  assert.match(upload, /Dim installationId As String = ApiId\(installation\)/);
  // AndAlso не открывает диалог глубины, когда профиль её исключает.
  assert.match(upload, /Dim writeDepth As Boolean = depthApplicable AndAlso[^\r\n]*AndAlso\s+MessageBox.Show/);
});

test('C241: конфликт останавливает импорт; неизменные JSON, файлы и выбор при сетевом повторе', () => {
  const retry = upload.slice(upload.indexOf('For attempt As Integer = 1 To 3'));
  assert.ok(upload.indexOf('Dim json As String = Global.System.Text.Json.JsonSerializer.Serialize(payload)') < upload.indexOf('For attempt As Integer = 1 To 3'));
  assert.match(retry, /Catch ex As InvalidOperationException When ex.Message.Contains\("HTTP 409"\)\s+Throw New InvalidOperationException/);
  assert.doesNotMatch(retry, /ChooseInstallation|confirmed.Add|UploadPng|passport-import-context|\.Serialize\(/);
  assert.equal((upload.match(/HttpMethod.Post, importPath, body/g) || []).length, 1);
});

test('повтор использует те же файлы; успех только после проверенного ответа', () => {
  const retry = upload.slice(upload.indexOf('For attempt As Integer = 1 To 3'));
  assert.doesNotMatch(retry, /UploadPng|\.Delete/);
  assert.match(retry, /New Global.System.Net.Http.StringContent\(json,/);
  assert.match(retry, /Catch ex As Global.System.Net.Http.HttpRequestException When attempt < 3/);
  assert.match(retry, /Catch ex As Global.System.Threading.Tasks.TaskCanceledException When attempt < 3/);
  assert.match(retry, /Return PassportTarget\(saved,productId,importSummary,client,contextToken\)/);
  const summary = rule.match(/Function PassportImportSummary[\s\S]*?End Function/)?.[0];
  assert.match(summary, /If status <> "applied" AndAlso status <> "unchanged" Then\s+Throw/);
  for (const key of ['issued', 'drafts', 'skipped', 'warnings']) assert.ok(summary.includes(`ImportArray(result, "${key}")`));
  assert.match(summary, /For Each warning/);
});


test('оба листа ограничивают длинную сторону PNG и сохраняют пропорции окна камеры', () => {
  const save = rule.match(/Sub SaveSheetPng\([\s\S]*?End Sub/)?.[0];
  assert.match(save, /pixelsPerCm As Double = 2400\.0 \/ Math\.Max\(boxW, boxH\)/);
  for (const [dimension, extent] of [['width', 'boxW'], ['height', 'boxH']]) {
    assert.ok(save.includes(`Dim ${dimension} As Integer = Math.Max(1, CInt(${extent} * pixelsPerCm))`));
  }
  assert.match(save, /SaveAsBitmapWithOptions\(path, width, height, TransparentPngOptions\(app\)\)/);
  assert.match(rule, /SaveSheetPng\(app, cam, .*"02_Габаритные размеры.png"\), boxW, boxH\)/);
  assert.match(rule, /SaveSheetPng\(app, sCam, .*"03_Схема установки.png"\), sBoxRight - sBoxLeft, sBoxTop - sBoxBottom\)/);
});

test('создание изделия из CAD начинается только после точного поиска и подтверждения формы', () => {
  const form = rule.match(/Function ChooseNewCard[\s\S]*?End Function/)[0];
  const save = rule.match(/Function SaveNewCard[\s\S]*?End Function/)[0];
  assert.ok(pick.indexOf('FindExactProduct(client,sku,productName)') < pick.indexOf('If productId Is Nothing Then'));
  assert.ok(pick.includes('If card Is Nothing Then Return False'));
  assert.match(form,/\.Text="Создать изделие"/);
  assert.match(form,/formValues\.GetProperty\("sections"\)/);
  assert.match(form,/formValues\.GetProperty\("groups"\)/);
  assert.doesNotMatch(form,/create\.Enabled[^\n]*group\.SelectedIndex/);
  assert.match(form,/If dialog.ShowDialog\(\)<>DialogResult.OK Then Return Nothing/);
  assert.ok(save.indexOf('FindExactProduct(client,card.Sku,existingName,True)') < save.indexOf('"photos/upload"'));
  assert.match(save,/\.photoIds=New String\(\)\{imageId\}/);
  assert.equal((save.match(/HttpMethod.Post,"showcase",body/g)||[]).length,1);
  assert.match(save,/JsonString\(cover,"id"\)<>imageId/);
  assert.doesNotMatch(save,/PATCH|HttpMethod\.Delete|For attempt/i);
});
