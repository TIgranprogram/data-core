"""Собирает тестовую копию правила с локальными вводом/выводом и заданными ответами."""
import hashlib
import pathlib
import re
import sys

here = pathlib.Path(__file__).resolve().parent
repo = here.parents[4]
work = pathlib.Path(sys.argv[1]).resolve()
work.mkdir(exist_ok=False, parents=True)
src = (repo / "backend/pwa/ilogic/passport-images.iLogicVb").read_bytes()
text = src.decode("utf-8-sig").replace("\r\n", "\n")
digest = hashlib.sha256(text.encode()).hexdigest()
expected = (here / "rule.sha256").read_text().strip()
if digest != expected:
    raise ValueError("Проверьте адаптер к изменённому правилу")
text = re.sub(r'^AddReference.*\n', '', text, flags=re.M)
text = text.replace('Class ThisRule', 'Class ThisRule\nPublic ThisApplication As Inventor.Application', 1)
text = re.sub(r'Private Const (API|APP)_BASE As String = ".*?"', lambda m: 'Private ReadOnly '+m[1]+'_BASE As String = Runner.Origin & "/'+m[1].lower()+'/"', text)
text = re.sub(r'Dim key As String = Global.System.Environment.GetEnvironmentVariable\(.*?End If', 'Dim key As String = Global.System.Environment.GetEnvironmentVariable("C173_TEST_KEY")', text, count=1, flags=re.S)
text = text.replace('handler.AllowAutoRedirect = False', 'handler.AllowAutoRedirect = False\n        handler.UseProxy = False')
text = text.replace('MessageBox.Show(', 'Runner.Reply(')
text = text.replace('If form.ShowDialog()=WF.DialogResult.OK Then Return routes(pick.SelectedIndex)', 'If Runner.PickTestTarget(pick)=WF.DialogResult.OK Then Return routes(pick.SelectedIndex)')
text = text.replace('Dim target As String = UploadPassportImages', 'Runner.Dimensions=dimensions : Runner.Mass=massKg : Runner.Depth=depthMm' + '\n        Dim target As String = UploadPassportImages')
text = re.sub(r'Dim sku As String = Microsoft.VisualBasic.Interaction.InputBox\(.*?\.Trim\(\)', 'Dim sku As String = "C173-SYNTHETIC"', text, count=1, flags=re.S)
text = text.replace('ChooseInstallation(context)', 'context.GetProperty("installations").EnumerateArray().Single(Function(i) ApiId(i)=JsonString(context,"installationTypeId"))', 1)
text = text.replace('installationCode=LocalInstallation()', 'installationCode="CONCRETE_POSTS"')
text = text.replace('foundation=ReadSettings(low<0 AndAlso -low>2*Math.Max(0,high))', 'foundation=New Settings With {.Axis="XZ",.Side=400,.Depth=500,.Gravel=300,.RoundPit=True}')
text = re.sub(r'(?m)^    Dim folder=System.IO.Path.Combine\(Global.System.Environment.GetFolderPath.*$', '    Dim folder=Runner.OutputFolder', text, count=1)
text = text.replace('System.Diagnostics.Process.Start(New System.Diagnostics.ProcessStartInfo(productUrl) With {.UseShellExecute = True})','Runner.RecordTarget(productUrl)')
text = re.sub(r'(?m)^    System.Diagnostics.Process.Start\(.*$', "    ' Вывод остаётся в папке проверки.", text)
text = text.replace('Задайте машинный ключ kppd_… в переменной DATACORE_API_KEY.', 'Нужен временный ключ учебной базы.')
if any(s in text for s in ['https://', 'DATACORE_API_KEY', 'Process.Start(', 'DesktopDirectory']):
    raise ValueError('В копии осталось обращение к пользовательской среде')
(work/'Rule.vb').write_text('Imports System.Windows.Forms\nImports Inventor\n'+text, encoding='utf-8')
(work/'Runner.vb').write_bytes((here/'Runner.vb').read_bytes())
(work/'NuGet.Config').write_text('<configuration><packageSources><clear /></packageSources></configuration>')
(work/'Check.vbproj').write_text('<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net8.0-windows</TargetFramework><UseWindowsForms>true</UseWindowsForms><OutputType>Exe</OutputType><RootNamespace></RootNamespace><StartupObject>Runner</StartupObject></PropertyGroup><ItemGroup><Reference Include="Autodesk.Inventor.Interop"><HintPath>$(ProgramFiles)/Autodesk/Inventor 2027/Bin/Autodesk.Inventor.Interop.dll</HintPath></Reference></ItemGroup></Project>')
