Imports Inventor
Imports System.Diagnostics
Imports System.IO
Imports System.Runtime.InteropServices
Imports System.Windows.Forms

Module Runner
    Public OutputFolder As String
    Public Origin As String
    Public Dimensions As Double(), Mass As Double, Depth As Double
    Private Online As Boolean

    <DllImport("user32.dll")>
    Private Function GetWindowThreadProcessId(window As IntPtr, ByRef processId As Integer) As Integer
    End Function

    Public Function Reply(message As String) As DialogResult
        Throw New Exception(message)
    End Function
    Public Function Reply(message As String, title As String, ParamArray options() As Object) As DialogResult
        Select Case title
            Case "Ориентация габаритного листа", "Материалы изделия"
                Return DialogResult.No
            Case "Рисунки паспорта"
                Return If(Online, DialogResult.Yes, DialogResult.No)
            Case "Габариты и масса", "Глубина Г", "Подтвердите замену", "Подтвердите изделие"
                Return DialogResult.Yes
            Case "Картинки для паспорта", "Результат отправки"
                Return DialogResult.OK
            Case Else
                Throw New Exception("Неизвестный вопрос: " & title)
        End Select
    End Function

    Public Sub RecordTarget(url As String)
        If Not url.StartsWith(Origin & "/app/#", StringComparison.Ordinal) Then Throw New Exception("Маршрут за пределами теста")
        System.IO.File.WriteAllText(System.IO.Path.Combine(OutputFolder, "target.txt"), url)
    End Sub

    Public Function PickTestTarget(pick As ComboBox) As DialogResult
        Console.WriteLine("OPTIONS " & String.Join(" | ",pick.Items.Cast(Of String)()))
        pick.SelectedIndex=pick.Items.IndexOf("Паспорт № 174")
        If pick.SelectedIndex < 0 Then Throw New Exception("Нет подтверждённого тестового номера")
        Return DialogResult.OK
    End Function

    <STAThread>
    Public Sub Main(args As String())
        If args(0)="route" Then
            Origin="http://127.0.0.1:" & Integer.Parse(args(1)).ToString()
            Dim rule As New ThisRule
            Using result=System.Text.Json.JsonDocument.Parse(args(4)), client=rule.PassportClient()
                Console.WriteLine("TARGET " & rule.PassportTarget(result.RootElement,args(2),"Учебная отправка",client,args(3)))
            End Using
            Return
        End If
        OutputFolder = System.IO.Path.GetFullPath(args(0))
        If Directory.Exists(OutputFolder) Then Throw New Exception("Нужна новая папка")
        Directory.CreateDirectory(OutputFolder)
        Origin = "http://127.0.0.1:" & Integer.Parse(args(1)).ToString()
        Online = Global.System.Environment.GetEnvironmentVariable("C173_TEST_KEY") IsNot Nothing
        Dim existing = Process.GetProcessesByName("Inventor").Select(Function(p) p.Id).ToHashSet()
        Dim app = DirectCast(Activator.CreateInstance(Type.GetTypeFromProgID("Inventor.Application", True)), Inventor.Application)
        Dim pid As Integer
        GetWindowThreadProcessId(New IntPtr(CLng(app.MainFrameHWND)), pid)
        Dim ownedId As Integer, ownedStart As Long
        Dim priorAllowed = Integer.TryParse(Global.System.Environment.GetEnvironmentVariable("C173_OWN_PID"), ownedId) AndAlso
            Long.TryParse(Global.System.Environment.GetEnvironmentVariable("C173_OWN_START"), ownedStart) AndAlso pid=ownedId AndAlso
            Process.GetProcessById(pid).StartTime.ToUniversalTime().Ticks=ownedStart
        If pid = 0 OrElse (existing.Contains(pid) AndAlso Not priorAllowed) OrElse app.Documents.Count <> 0 Then Throw New Exception("Не получен отдельный пустой Inventor")
        Dim stage = "Две учебные опоры"
        Try
            app.SilentOperation = True
            Dim model = DirectCast(app.Documents.Add(DocumentTypeEnum.kPartDocumentObject), PartDocument)
            Dim tg = app.TransientGeometry
            For Each x As Double In {-20.0, 20.0}
                Dim box = tg.CreateBox()
                box.MinPoint = tg.CreatePoint(x, -39.5, -2)
                box.MaxPoint = tg.CreatePoint(x + 4, 23.5, 2)
                Dim features = model.ComponentDefinition.Features.NonParametricBaseFeatures
                Dim def = features.CreateDefinition(), bodies = app.TransientObjects.CreateObjectCollection()
                bodies.Add(app.TransientBRep.CreateSolidBlock(box))
                def.BRepEntities = bodies
                def.OutputType = BaseFeatureOutputTypeEnum.kSolidOutputType
                features.AddByDefinition(def)
            Next
            model.SaveAs(System.IO.Path.Combine(OutputFolder, "C173-SYNTHETIC.ipt"), False)
            Dim rule As New ThisRule With {.ThisApplication=app}
            rule.Prepare(app, model, stage)
            If Online Then
                Dim plan As New ThisRule.ImportPlan()
                If Not rule.PickProductPlan(model, plan, stage) Then Throw New Exception("Нет подтверждения учебной установки")
                Dim summary As String = ""
                Dim target = rule.UploadPassportImages(model, OutputFolder, Dimensions, Depth, Mass, stage, summary, System.IO.Path.Combine(OutputFolder,"04_Бетонирование.png"), plan, 2)
                System.IO.File.WriteAllText(System.IO.Path.Combine(OutputFolder,"repeat.txt"), target & vbLf & summary)
            End If
            For Each name In {"01_Общий вид.png", "02_Габаритные размеры.png", "04_Бетонирование.png", "05_Разметка ям.png"}
                If New FileInfo(System.IO.Path.Combine(OutputFolder, name)).Length < 100 Then Throw New Exception("Неполный файл " & name)
            Next
            Console.WriteLine("PASS две опоры, четыре PNG, Inventor " & app.SoftwareVersion.DisplayVersion)
        Catch ex As Exception
            Console.Error.WriteLine(stage & ": " & ex.ToString())
            Global.System.Environment.ExitCode = 1
        Finally
            app.Quit()
        End Try
    End Sub
End Module




