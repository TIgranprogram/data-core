Imports Inventor
Imports System.Collections.Generic
Imports System.Diagnostics
Imports System.IO
Imports System.Runtime.InteropServices

Module Regression
    <DllImport("user32.dll")>
    Private Function GetWindowThreadProcessId(window As IntPtr, ByRef processId As Integer) As Integer
    End Function

    ' Габариты тел задаются в сантиметрах Inventor. Низ при -395 мм, верх при +235 мм.
    Private Function Block(app As Inventor.Application, x0 As Double, x1 As Double, z0 As Double, z1 As Double, angle As Double) As SurfaceBody
        Dim tg = app.TransientGeometry, box = tg.CreateBox()
        box.MinPoint = tg.CreatePoint(x0, -39.5, z0)
        box.MaxPoint = tg.CreatePoint(x1, 23.5, z1)
        Dim solid = app.TransientBRep.CreateSolidBlock(box)
        Dim rotation = tg.CreateMatrix()
        rotation.SetToRotation(angle * Math.PI / 180, tg.CreateVector(0, 1, 0), tg.CreatePoint(0, 0, 0))
        app.TransientBRep.Transform(solid, rotation)
        Return solid
    End Function

    Private Function Bodies(app As Inventor.Application, shape As String, angle As Double) As List(Of SurfaceBody)
        Dim solids As New List(Of SurfaceBody)
        If shape = "H" OrElse shape = "C" Then
            Dim webStart = If(shape = "C", -3.7, -0.3)
            solids.Add(Block(app, -3.8, -3.2, -3.7, 3.7, angle))
            solids.Add(Block(app, -3.2, 3.2, webStart, webStart + 0.6, angle))
            solids.Add(Block(app, 3.2, 3.8, -3.7, 3.7, angle))
        ElseIf shape = "tube" Then
            Dim tg=app.TransientGeometry, brep=app.TransientBRep
            Dim start=tg.CreatePoint(-500,-39.5,0), finish=tg.CreatePoint(-500,23.5,0)
            Dim outer=brep.CreateSolidCylinderCone(start,finish,5.1,5.1,5.1)
            Dim inner=brep.CreateSolidCylinderCone(start,finish,4.5,4.5,4.5)
            brep.DoBoolean(outer,inner,BooleanTypeEnum.kBooleanTypeDifference)
            solids.Add(outer)
        Else
            solids.Add(Block(app, -4, 0, -4, 0, 0))
            If shape = "gap" Then solids.Add(Block(app, 0.002, 4.002, -4, 0, 0))
            If shape = "corner" Then solids.Add(Block(app, 0, 4, 0, 4, 0))
        End If
        Return solids
    End Function

    ' Из векторов самого IDW, на уровне чуть ниже земли: набор граней металла
    ' обязан совпасть с границами вырезов бетонной штриховки на том же уровне.
    Private Sub CheckSection(sheet As Sheet, expectedEdges As Integer)
        Dim metal As New SortedSet(Of Double), concrete As New SortedSet(Of Double)
        Dim mid = sheet.Width * 0.73, y = sheet.Height * 0.70 - 0.1
        For Each sk As DrawingSketch In sheet.Sketches
            Dim contacts = If(sk.SketchHatchRegions.Count = 0, metal, concrete)
            For Each edge As SketchLine In sk.SketchLines
                Dim a = edge.StartSketchPoint.Geometry, b = edge.EndSketchPoint.Geometry
                If Math.Abs(a.X - b.X) > 0.00001 OrElse Math.Abs(a.X - mid) > 1.5 Then Continue For
                If Math.Min(a.Y, b.Y) < y AndAlso Math.Max(a.Y, b.Y) > y Then contacts.Add(Math.Round(a.X, 4))
            Next
        Next
        If metal.Count <> expectedEdges OrElse Not metal.SetEquals(concrete) Then
            Throw New Exception("Грани металла и вырезы штриховки: " & String.Join(", ", metal) & " / " & String.Join(", ", concrete))
        End If
    End Sub

    Private Sub Check(app As Inventor.Application, rule As ThisRule, root As String, shape As String, angle As Double, expected As Integer)
        Dim label = shape & "-" & angle.ToString("0")
        Dim folder = System.IO.Path.Combine(root, label)
        Directory.CreateDirectory(folder)
        Dim depth As Double
        Dim count = rule.MakeDrawing(app, Bodies(app, shape, angle), 400, 500, 300, folder, True, depth)
        Dim drawing = DirectCast(app.ActiveDocument, DrawingDocument)
        Try
            If count <> expected OrElse depth <> 395 OrElse drawing.Sheets.Count <> expected Then Throw New Exception("Основания, глубина или число листов: " & label)
            If shape = "H" OrElse shape = "C" Then CheckSection(drawing.Sheets(1), If(shape = "H", 2, 4))
            If expected = 2 Then
                Dim circles = drawing.Sheets(2).Sketches.Cast(Of DrawingSketch)().Sum(Function(sk) sk.SketchCircles.Count)
                If circles <> 2 Then Throw New Exception("На разметке требуется две окружности.")
            End If
            For Each filename In {"04_Бетонирование.png", "04_Бетонирование.idw"}
                If New FileInfo(System.IO.Path.Combine(folder, filename)).Length = 0 Then Throw New Exception("Пустой файл " & filename)
            Next
            If System.IO.File.Exists(System.IO.Path.Combine(folder, "05_Разметка ям.png")) <> (expected > 1) Then Throw New Exception("Не совпал состав PNG.")
            Console.WriteLine($"PASS {label}: оснований {count}, глубина {depth} мм, листов {drawing.Sheets.Count}")
        Finally
            drawing.Close(True)
        End Try
    End Sub

    <STAThread>
    Sub Main(args As String())
        Dim prior = Process.GetProcessesByName("Inventor").Select(Function(p) p.Id).ToHashSet()
        Dim app = DirectCast(CreateObject("Inventor.Application"), Inventor.Application)
        Dim pid As Integer
        GetWindowThreadProcessId(New IntPtr(CLng(app.MainFrameHWND)), pid)
        If pid = 0 OrElse prior.Contains(pid) OrElse app.Documents.Count <> 0 Then Throw New Exception("Требуется новый пустой процесс Inventor.")
        Try
            app.SilentOperation = True
            Dim rule As New ThisRule With {.ThisApplication = app}
            For Each shape In {"H", "C"}
                For Each angle In {0, 90}
                    Check(app, rule, args(0), shape, angle, 1)
                Next
            Next
            Check(app, rule, args(0), "C", 37, 1)
            Check(app, rule, args(0), "single", 0, 1)
            Check(app, rule, args(0), "tube", 0, 1)
            Check(app, rule, args(0), "gap", 0, 2)
            Check(app, rule, args(0), "corner", 0, 2)
        Catch ex As Exception
            Console.Error.WriteLine(ex.ToString())
            System.Environment.ExitCode = 1
        Finally
            app.Quit()
        End Try
    End Sub
End Module
