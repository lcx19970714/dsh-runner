using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.IO.Pipes;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Controls.Primitives;
using System.Windows.Input;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Media.Animation;
using System.Windows.Media.Effects;
using System.Windows.Shapes;
using System.Windows.Threading;
using Microsoft.Win32;

namespace DshRunnerOverlay
{
    public sealed class Item
    {
        public string commandId { get; set; }
        public string projectPath { get; set; }
        public string title { get; set; }
        public string status { get; set; }
        public bool enabled { get; set; }
        public bool runnerOnly { get; set; }
        public bool external { get; set; }
        public List<int> ports { get; set; }
        public ErrorInfo error { get; set; }
    }

    public sealed class ErrorInfo { public string code { get; set; } public string message { get; set; } }

    public sealed class Group
    {
        public string projectPath { get; set; }
        public string title { get; set; }
        public bool current { get; set; }
        public bool related { get; set; }
        public int running { get; set; }
        public int transitioning { get; set; }
        public int failed { get; set; }
        public List<Item> items { get; set; }
    }

    public sealed class Snapshot
    {
        public string type { get; set; }
        public bool enabled { get; set; }
        public string selectedProjectPath { get; set; }
        public PositionInfo windowPosition { get; set; }
        public List<Group> groups { get; set; }
    }

    public sealed class PositionInfo { public double x { get; set; } public double y { get; set; } }

    internal static class Program
    {
        [STAThread]
        private static void Main(string[] args)
        {
            if (args.Length != 2 || args[0].Length > 180 || args[0].IndexOfAny(new[] { '\\', '/', '\r', '\n' }) >= 0 ||
                args[1].Length != 48 || args[1].IndexOfAny(new[] { '\r', '\n', ' ' }) >= 0) return;
            var app = new Application { ShutdownMode = ShutdownMode.OnMainWindowClose };
            app.Run(new OverlayWindow(args[0], args[1]));
        }
    }

    internal sealed class Palette
    {
        public bool light;
        public Color surfaceTop, surfaceBottom, border, text, secondary, tertiary, hover, track, accent, green, orange, red;
        public SolidColorBrush B(Color c) { return new SolidColorBrush(c); }

        public static Palette Read()
        {
            bool light = true;
            try
            {
                object value = Registry.GetValue(@"HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize", "AppsUseLightTheme", 1);
                light = Convert.ToInt32(value, CultureInfo.InvariantCulture) != 0;
            }
            catch { light = true; }
            return light ? Light() : Dark();
        }

        private static Palette Light()
        {
            return new Palette {
                light = true, surfaceTop = Color.FromArgb(250, 255, 255, 255), surfaceBottom = Color.FromArgb(246, 247, 247, 250),
                border = Color.FromArgb(34, 0, 0, 0), text = Color.FromArgb(255, 29, 29, 31), secondary = Color.FromArgb(255, 93, 93, 99),
                tertiary = Color.FromArgb(255, 132, 132, 138), hover = Color.FromArgb(14, 0, 0, 0), track = Color.FromArgb(18, 0, 0, 0),
                accent = Color.FromArgb(255, 0, 113, 227), green = Color.FromArgb(255, 36, 161, 72), orange = Color.FromArgb(255, 201, 119, 0), red = Color.FromArgb(255, 215, 59, 48)
            };
        }

        private static Palette Dark()
        {
            return new Palette {
                light = false, surfaceTop = Color.FromArgb(250, 42, 42, 46), surfaceBottom = Color.FromArgb(247, 30, 30, 34),
                border = Color.FromArgb(42, 255, 255, 255), text = Color.FromArgb(255, 245, 245, 247), secondary = Color.FromArgb(255, 174, 174, 181),
                tertiary = Color.FromArgb(255, 134, 134, 141), hover = Color.FromArgb(22, 255, 255, 255), track = Color.FromArgb(24, 255, 255, 255),
                accent = Color.FromArgb(255, 74, 158, 255), green = Color.FromArgb(255, 71, 209, 131), orange = Color.FromArgb(255, 255, 172, 70), red = Color.FromArgb(255, 255, 112, 107)
            };
        }
    }

    internal sealed class OverlayWindow : Window
    {
        private const int GWL_EXSTYLE = -20, WS_EX_NOACTIVATE = 0x08000000, WS_EX_TOOLWINDOW = 0x00000080;
        private const double SurfaceWidth = 436, TopGap = 5;
        private const double MotionMilliseconds = 160;
        private const uint SWP_NOSIZE = 0x0001, SWP_NOZORDER = 0x0004, SWP_NOACTIVATE = 0x0010;
        private const int SM_CXDRAG = 68, SM_CYDRAG = 69;
        [StructLayout(LayoutKind.Sequential)] private struct NativePoint { public int X; public int Y; }
        [StructLayout(LayoutKind.Sequential)] private struct NativeRect { public int Left; public int Top; public int Right; public int Bottom; }
        [StructLayout(LayoutKind.Sequential)] private struct MonitorInfo { public int cbSize; public NativeRect rcMonitor; public NativeRect rcWork; public uint dwFlags; }
        [DllImport("user32.dll")] private static extern int GetWindowLong(IntPtr hWnd, int index);
        [DllImport("user32.dll")] private static extern int SetWindowLong(IntPtr hWnd, int index, int value);
        [DllImport("user32.dll")] private static extern bool GetCursorPos(out NativePoint point);
        [DllImport("user32.dll")] private static extern bool GetWindowRect(IntPtr hWnd, out NativeRect rect);
        [DllImport("user32.dll")] private static extern bool SetWindowPos(IntPtr hWnd, IntPtr insertAfter, int x, int y, int width, int height, uint flags);
        [DllImport("user32.dll")] private static extern IntPtr MonitorFromPoint(NativePoint point, uint flags);
        [DllImport("user32.dll")] private static extern bool GetMonitorInfo(IntPtr monitor, ref MonitorInfo info);
        [DllImport("user32.dll")] private static extern int GetSystemMetrics(int index);

        private readonly string pipeName;
        private readonly string token;
        private IntPtr hwnd;
        private NamedPipeClientStream pipe;
        private StreamWriter writer;
        private readonly object writeLock = new object();
        private readonly JavaScriptSerializer json = new JavaScriptSerializer();
        private readonly Timer collapseTimer;
        private readonly Timer pollTimer;
        private Snapshot snapshot = new Snapshot { groups = new List<Group>() };
        private Group selected;
        private string pendingProject;
        private string pendingSelectRequestId;
        private bool expanded, picker, closing;
        private bool dragCandidate, dragMoved, customPosition, positionRestored, revealed;
        private NativePoint dragStartCursor;
        private NativeRect dragStartWindow;
        private string errorText = "";
        private readonly HashSet<string> pendingRows = new HashSet<string>();
        private readonly Dictionary<string, string> pendingRequests = new Dictionary<string, string>();
        private readonly Dictionary<string, string> itemErrors = new Dictionary<string, string>();
        private string lastSnapshotLine = "";
        private int idleTicks;
        private Palette palette;
        private Border glass, capsule, capsuleMain;
        private StackPanel rootStack, panelStack, rowsStack, pickerStack;
        private TextBlock capProjectName, countText, summaryText, errorLabel, footerLabel;
        private Border errorBanner;
        private Button switchButton, toggleButton, exitButton;
        private FrameworkElement switchIcon, toggleChevron;
        private TranslateTransform panelSlide;
        private bool capsuleHover;
        private DateTime lastSignature = DateTime.MinValue;

        public OverlayWindow(string name, string authToken)
        {
            pipeName = name;
            token = authToken;
            palette = Palette.Read();
            Title = "DSH Runner · 桌面悬浮";
            WindowStyle = WindowStyle.None;
            AllowsTransparency = true;
            Background = Brushes.Transparent;
            Opacity = 0;
            ShowInTaskbar = false;
            ShowActivated = false;
            Topmost = true;
            ResizeMode = ResizeMode.NoResize;
            SizeToContent = SizeToContent.Height;
            Width = SurfaceWidth;
            Rect initialArea = SystemParameters.WorkArea;
            Left = initialArea.Left + (initialArea.Width - SurfaceWidth) / 2;
            Top = initialArea.Top + TopGap;
            FontFamily = new FontFamily("Segoe UI Variable Text, Segoe UI, Microsoft YaHei UI");
            TextOptions.SetTextFormattingMode(this, TextFormattingMode.Display);
            BuildSurface();
            SourceInitialized += OnSourceInitialized;
            Loaded += delegate { PositionWindow(false); ConnectHost(); };
            SystemParameters.StaticPropertyChanged += OnDisplaySettingsChanged;
            Closing += delegate {
                SystemParameters.StaticPropertyChanged -= OnDisplaySettingsChanged;
                try { if (pipe != null) pipe.Close(); } catch { }
            };
            collapseTimer = new Timer(delegate {
                glass.Dispatcher.BeginInvoke(new Action(delegate {
                    if (!expanded || picker || glass.IsMouseOver) return;
                    if (dragCandidate) { collapseTimer.Change(150, Timeout.Infinite); return; }
                    SetExpanded(false);
                }));
            }, null, Timeout.Infinite, Timeout.Infinite);
            pollTimer = new Timer(delegate {
                if (closing) return;
                if (expanded) { RequestSnapshot(); return; }
                idleTicks += 1;
                if (idleTicks >= 3) { idleTicks = 0; RequestSnapshot(); }
            }, null, 1000, 1000);
        }

        private void OnDisplaySettingsChanged(object sender, System.ComponentModel.PropertyChangedEventArgs e)
        {
            if (e.PropertyName == "WorkArea") Dispatcher.BeginInvoke(new Action(delegate { PositionWindow(true); }));
        }

        private void OnSourceInitialized(object sender, EventArgs e)
        {
            hwnd = new WindowInteropHelper(this).Handle;
            SetWindowLong(hwnd, GWL_EXSTYLE, GetWindowLong(hwnd, GWL_EXSTYLE) | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW);
        }

        private SolidColorBrush Brush(Color color) { return new SolidColorBrush(color); }

        // All icons share one 24-unit optical grid. Viewbox scales the path and
        // its stroke together, so small controls keep consistent visual weight.
        private FrameworkElement VectorIcon(string data, Brush fill, Brush stroke, double size, double thickness = 1.9)
        {
            var shape = new System.Windows.Shapes.Path { Data = Geometry.Parse(data), Fill = fill ?? Brushes.Transparent, Stroke = stroke ?? Brushes.Transparent, StrokeThickness = stroke == null ? 0 : thickness,
                StrokeStartLineCap = PenLineCap.Round, StrokeEndLineCap = PenLineCap.Round, StrokeLineJoin = PenLineJoin.Round,
                SnapsToDevicePixels = false };
            var canvas = new Canvas { Width = 24, Height = 24 };
            canvas.Children.Add(shape);
            return new Viewbox { Width = size, Height = size, Stretch = Stretch.Uniform, Child = canvas, SnapsToDevicePixels = false };
        }

        private void BuildSurface()
        {
            glass = new Border {
                Margin = new Thickness(12), CornerRadius = new CornerRadius(24), BorderThickness = new Thickness(1),
                Background = new LinearGradientBrush(palette.surfaceTop, palette.surfaceBottom, 90), BorderBrush = Brush(palette.border),
                Effect = new DropShadowEffect { BlurRadius = 22, ShadowDepth = 4, Direction = 270, Opacity = palette.light ? 0.18 : 0.34, Color = Colors.Black },
                SnapsToDevicePixels = true
            };
            RenderOptions.SetBitmapScalingMode(glass, BitmapScalingMode.HighQuality);
            rootStack = new StackPanel();
            glass.Child = rootStack;
            Content = glass;
            glass.MouseEnter += delegate { collapseTimer.Change(Timeout.Infinite, Timeout.Infinite); };
            glass.MouseLeave += delegate { if (expanded) collapseTimer.Change(650, Timeout.Infinite); };

            // One persistent project bar is the only place that names the active
            // project. Expanding reveals its commands or the list of other projects.
            capsule = new Border { Height = 40, CornerRadius = new CornerRadius(19), Background = Brushes.Transparent, Padding = new Thickness(5, 0, 5, 0) };
            var capGrid = new Grid();
            capGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            capGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
            capGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
            capsuleMain = new Border { CornerRadius = new CornerRadius(18), Background = Brushes.Transparent, Cursor = Cursors.Hand, Padding = new Thickness(7, 0, 5, 0) };
            capsuleMain.MouseEnter += delegate { capsuleHover = true; UpdateCapsuleVisual(); };
            capsuleMain.MouseLeave += delegate { capsuleHover = false; UpdateCapsuleVisual(); };
            capsuleMain.MouseLeftButtonDown += OnDragStart;
            capsuleMain.MouseMove += OnDragMove;
            capsuleMain.MouseLeftButtonUp += OnDragEnd;
            capsuleMain.LostMouseCapture += delegate { dragCandidate = false; capsuleMain.Cursor = Cursors.Hand; };
            AutomationProperties.SetName(capsuleMain, "当前项目");
            capGrid.Children.Add(capsuleMain);
            var barGrid = new Grid();
            barGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(22) });
            barGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            barGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
            barGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(16) });
            var brandFill = new LinearGradientBrush { StartPoint = new Point(0.08, 0), EndPoint = new Point(0.92, 1) };
            brandFill.GradientStops.Add(new GradientStop(palette.light ? Color.FromRgb(37, 155, 255) : Color.FromRgb(92, 181, 255), 0));
            brandFill.GradientStops.Add(new GradientStop(palette.light ? Color.FromRgb(0, 102, 226) : Color.FromRgb(29, 126, 245), 1));
            var brand = new Border { Width = 22, Height = 22, CornerRadius = new CornerRadius(7), Background = brandFill, BorderThickness = new Thickness(1),
                BorderBrush = Brush(Color.FromArgb(76, 255, 255, 255)), VerticalAlignment = VerticalAlignment.Center,
                Effect = new DropShadowEffect { BlurRadius = 5, ShadowDepth = 1, Direction = 270, Opacity = palette.light ? 0.20 : 0.28, Color = Color.FromRgb(0, 88, 218) } };
            brand.Child = VectorIcon("M 5.8,6.8 L 11.1,12 L 5.8,17.2 M 13.3,17.2 H 18.5", null, Brushes.White, 18, 2.65);
            barGrid.Children.Add(brand);
            capProjectName = new TextBlock { Foreground = Brush(palette.text), FontSize = 12.5, FontWeight = FontWeights.SemiBold, VerticalAlignment = VerticalAlignment.Center, TextTrimming = TextTrimming.CharacterEllipsis, HorizontalAlignment = HorizontalAlignment.Left, Margin = new Thickness(7, 0, 8, 0) };
            Grid.SetColumn(capProjectName, 1); barGrid.Children.Add(capProjectName);
            countText = new TextBlock { Foreground = Brush(palette.secondary), FontSize = 11, FontWeight = FontWeights.Medium, VerticalAlignment = VerticalAlignment.Center, Margin = new Thickness(0, 0, 3, 0) };
            Grid.SetColumn(countText, 2); barGrid.Children.Add(countText);
            var grip = new StackPanel { Orientation = Orientation.Horizontal, HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center, Cursor = Cursors.SizeAll, ToolTip = "按住拖动悬浮栏" };
            for (int column = 0; column < 2; column++)
            {
                var dots = new StackPanel { Margin = new Thickness(column == 0 ? 0 : 2.6, 0, 0, 0) };
                for (int row = 0; row < 3; row++)
                    dots.Children.Add(new Ellipse { Width = 2.4, Height = 2.4, Fill = Brush(palette.tertiary), Opacity = .62, Margin = new Thickness(0, row == 0 ? 0 : 1.6, 0, 0) });
                grip.Children.Add(dots);
            }
            Grid.SetColumn(grip, 3); barGrid.Children.Add(grip);
            capsuleMain.Child = barGrid;
            toggleChevron = VectorIcon("M 6.5,9.25 L 12,14.75 L 17.5,9.25", null, Brush(palette.tertiary), 14, 2.15);
            toggleChevron.VerticalAlignment = VerticalAlignment.Center; toggleChevron.HorizontalAlignment = HorizontalAlignment.Center;
            toggleChevron.RenderTransformOrigin = new Point(.5, .5); toggleChevron.RenderTransform = new RotateTransform(0);
            switchIcon = VectorIcon("M 8.5,4 L 4.5,8 L 8.5,12 M 4.5,8 H 19.5 M 15.5,12 L 19.5,16 L 15.5,20 M 19.5,16 H 4.5", null, Brush(palette.secondary), 13, 2.15);
            switchButton = IconButton(switchIcon, "切换项目", true, palette.hover);
            Grid.SetColumn(switchButton, 1); capGrid.Children.Add(switchButton);
            switchButton.Click += delegate {
                if (picker) SetExpanded(false);
                else if (!expanded) SetExpanded(true, true);
                else { picker = true; Render(); }
            };
            toggleButton = IconButton(toggleChevron, "展开快捷运行", true, palette.hover);
            Grid.SetColumn(toggleButton, 2); capGrid.Children.Add(toggleButton);
            toggleButton.Click += delegate { SetExpanded(!expanded); };
            capsule.Child = capGrid;
            rootStack.Children.Add(capsule);

            panelSlide = new TranslateTransform(0, 0);
            panelStack = new StackPanel { Margin = new Thickness(8, 0, 8, 8), Visibility = Visibility.Collapsed, RenderTransform = panelSlide };
            rootStack.Children.Add(panelStack);
            var divider = new Border { Height = 1, Background = Brush(Color.FromArgb(24, palette.light ? (byte)0 : (byte)255, palette.light ? (byte)0 : (byte)255, palette.light ? (byte)0 : (byte)255)), Margin = new Thickness(4, 0, 4, 8) };
            panelStack.Children.Add(divider);

            summaryText = new TextBlock { Foreground = Brush(palette.secondary), FontSize = 10.4, Margin = new Thickness(10, 0, 10, 5), TextTrimming = TextTrimming.CharacterEllipsis };
            panelStack.Children.Add(summaryText);

            errorBanner = new Border { CornerRadius = new CornerRadius(10), Background = Brush(Color.FromArgb(22, palette.red.R, palette.red.G, palette.red.B)), Margin = new Thickness(2, 2, 2, 7), Padding = new Thickness(9, 6, 9, 6), Visibility = Visibility.Collapsed };
            errorLabel = new TextBlock { Foreground = Brush(palette.red), FontSize = 10.5, TextWrapping = TextWrapping.Wrap };
            errorBanner.Child = errorLabel; panelStack.Children.Add(errorBanner);

            rowsStack = new StackPanel { Margin = new Thickness(0, 2, 0, 4) };
            var scroll = new ScrollViewer { VerticalScrollBarVisibility = ScrollBarVisibility.Hidden, HorizontalScrollBarVisibility = ScrollBarVisibility.Disabled,
                MaxHeight = 292, CanContentScroll = false, Focusable = false, Content = rowsStack };
            panelStack.Children.Add(scroll);

            pickerStack = new StackPanel { Visibility = Visibility.Collapsed };
            panelStack.Children.Add(pickerStack);

            var footer = new Grid { Margin = new Thickness(6, 5, 4, 0) };
            footer.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            footer.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
            footerLabel = new TextBlock { Text = "本机运行器", FontSize = 10, Foreground = Brush(palette.tertiary), VerticalAlignment = VerticalAlignment.Center };
            footer.Children.Add(footerLabel);
            exitButton = MakeFlatButton("退出悬浮栏", palette.tertiary, 10.2, new Thickness(8, 4, 7, 4));
            exitButton.MouseEnter += delegate { exitButton.Foreground = Brush(palette.red); };
            exitButton.MouseLeave += delegate { exitButton.Foreground = Brush(palette.tertiary); };
            exitButton.Click += delegate { CloseOverlay(); };
            Grid.SetColumn(exitButton, 1); footer.Children.Add(exitButton);
            panelStack.Children.Add(footer);
        }

        private static SolidColorBrush Tint(Color color, int alpha)
        {
            return new SolidColorBrush(Color.FromArgb((byte)alpha, color.R, color.G, color.B));
        }

        private static void RotateTo(UIElement element, double angle, bool animate)
        {
            var rotation = (RotateTransform)element.RenderTransform;
            if (!animate)
            {
                rotation.BeginAnimation(RotateTransform.AngleProperty, null);
                rotation.Angle = angle;
                return;
            }
            rotation.BeginAnimation(RotateTransform.AngleProperty, new DoubleAnimation(angle, TimeSpan.FromMilliseconds(MotionMilliseconds))
            {
                EasingFunction = new CubicEase { EasingMode = EasingMode.EaseOut }
            });
        }

        private Button MakeFlatButton(string text, Color foreground, double size, Thickness padding)
        {
            var button = new Button { Content = text, Foreground = Brush(foreground), FontSize = size, Padding = padding, Background = Brushes.Transparent, BorderThickness = new Thickness(0), Cursor = Cursors.Hand, Focusable = false };
            button.Template = FlatTemplate();
            return button;
        }

        private static ControlTemplate FlatTemplate()
        {
            var template = new ControlTemplate(typeof(Button));
            var border = new FrameworkElementFactory(typeof(Border)); border.Name = "chrome"; border.SetValue(Border.BackgroundProperty, Brushes.Transparent); border.SetValue(Border.CornerRadiusProperty, new CornerRadius(8));
            var content = new FrameworkElementFactory(typeof(ContentPresenter)); content.SetValue(FrameworkElement.HorizontalAlignmentProperty, HorizontalAlignment.Center); content.SetValue(FrameworkElement.VerticalAlignmentProperty, VerticalAlignment.Center);
            border.AppendChild(content); template.VisualTree = border;
            return template;
        }

        private static ControlTemplate PickerButtonTemplate()
        {
            // The row owns hover styling. Keeping Button's system template here
            // would paint its default blue hover chrome behind transparent rows.
            var template = new ControlTemplate(typeof(Button));
            var presenter = new FrameworkElementFactory(typeof(ContentPresenter));
            presenter.SetValue(FrameworkElement.HorizontalAlignmentProperty, HorizontalAlignment.Stretch);
            presenter.SetValue(FrameworkElement.VerticalAlignmentProperty, VerticalAlignment.Stretch);
            template.VisualTree = presenter;
            return template;
        }

        private Button ActionButton(string icon, string tip, Color color, bool enabled)
        {
            FrameworkElement iconPath;
            if (icon == "restart")
                iconPath = VectorIcon("M 20.4,12 A 8.4,8.4 0 1 1 18.05,6.05 L 21,9 M 21,3.6 V 9 H 15.6", null, Brush(color), 16, 2.05);
            else if (icon == "play")
                iconPath = VectorIcon("M 8.4,5.5 L 18.1,11.35 C 18.85,11.8 18.85,12.2 18.1,12.65 L 8.4,18.5 C 7.65,18.95 7,18.55 7,17.7 L 7,6.3 C 7,5.45 7.65,5.05 8.4,5.5 Z", Brush(color), Brush(color), 16, 1.35);
            else
                iconPath = VectorIcon("M 7.2,6 H 16.8 C 17.46,6 18,6.54 18,7.2 V 16.8 C 18,17.46 17.46,18 16.8,18 H 7.2 C 6.54,18 6,17.46 6,16.8 V 7.2 C 6,6.54 6.54,6 7.2,6 Z", Brush(color), null, 15);
            Color hoverColor = palette.hover;
            if (color == palette.accent) hoverColor = Color.FromArgb(palette.light ? (byte)24 : (byte)34, palette.accent.R, palette.accent.G, palette.accent.B);
            else if (color == palette.red) hoverColor = Color.FromArgb(palette.light ? (byte)22 : (byte)30, palette.red.R, palette.red.G, palette.red.B);
            return IconButton(iconPath, tip, enabled, hoverColor);
        }

        private Button IconButton(FrameworkElement iconPath, string tip, bool enabled, Color hoverColor)
        {
            iconPath.HorizontalAlignment = HorizontalAlignment.Center; iconPath.VerticalAlignment = VerticalAlignment.Center;
            var b = new Button { Content = iconPath, Width = 28, Height = 28, Padding = new Thickness(0), Background = Brushes.Transparent, BorderThickness = new Thickness(0), IsEnabled = enabled, Cursor = Cursors.Hand, Focusable = false };
            var template = new ControlTemplate(typeof(Button));
            var border = new FrameworkElementFactory(typeof(Border)); border.Name = "chrome"; border.SetValue(Border.BackgroundProperty, Brushes.Transparent); border.SetValue(Border.CornerRadiusProperty, new CornerRadius(14));
            var cp = new FrameworkElementFactory(typeof(ContentPresenter)); cp.SetValue(FrameworkElement.HorizontalAlignmentProperty, HorizontalAlignment.Center); cp.SetValue(FrameworkElement.VerticalAlignmentProperty, VerticalAlignment.Center);
            border.AppendChild(cp); template.VisualTree = border;
            var hover = new Trigger { Property = UIElement.IsMouseOverProperty, Value = true };
            hover.Setters.Add(new Setter(Border.BackgroundProperty, Brush(hoverColor), "chrome"));
            template.Triggers.Add(hover);
            var disabled = new Trigger { Property = UIElement.IsEnabledProperty, Value = false };
            disabled.Setters.Add(new Setter(UIElement.OpacityProperty, .3));
            template.Triggers.Add(disabled);
            b.Template = template; ToolTipService.SetToolTip(b, tip);
            AutomationProperties.SetName(b, tip);
            return b;
        }

        private static bool IsRunningStatus(string status)
        {
            return status == "queued" || status == "starting" || status == "running" || status == "stopping" || status == "stop-failed";
        }

        private static string StatusText(string status)
        {
            switch (status)
            {
                case "running": return "运行中"; case "queued": return "排队中"; case "starting": return "启动中"; case "stopping": return "停止中";
                case "stopped": return "已停止"; case "exited": return "已退出"; case "failed": return "启动失败"; case "stop-failed": return "停止未确认";
                case "external": return "外部占用"; default: return "未运行";
            }
        }

        private Color StatusColor(string status)
        {
            if (status == "running") return palette.green;
            if (status == "failed" || status == "exited" || status == "stop-failed") return palette.red;
            if (status == "queued" || status == "starting" || status == "stopping" || status == "external") return palette.orange;
            return palette.tertiary;
        }

        private void UpdateCapsuleVisual()
        {
            if (capsuleMain == null) return;
            capsuleMain.Background = capsuleHover ? Brush(palette.hover) : Brushes.Transparent;
        }

        private static void SetIconStroke(FrameworkElement icon, Brush brush)
        {
            var canvas = (Canvas)((Viewbox)icon).Child;
            ((System.Windows.Shapes.Path)canvas.Children[0]).Stroke = brush;
        }

        private void Render()
        {
            if (glass == null) return;
            Group group = selected;
            if (group == null)
            {
                capProjectName.Text = "DSH Runner"; countText.Text = "无项目";
                summaryText.Text = ""; rowsStack.Children.Clear();
                ToolTipService.SetToolTip(capsuleMain, expanded ? (picker ? "点击返回项目命令" : "点击收起项目命令") : "点击展开项目命令");
            }
            else
            {
                capProjectName.Text = group.title ?? "";
                countText.Text = group.running + " / " + (group.items == null ? 0 : group.items.Count);
                var summary = new List<string>();
                if (group.running > 0) summary.Add(group.running + " 运行中");
                if (group.transitioning > 0) summary.Add(group.transitioning + " 处理中");
                if (group.failed > 0) summary.Add(group.failed + " 异常");
                summaryText.Text = summary.Count > 0 ? string.Join(" · ", summary.ToArray()) : "全部停止";
                summaryText.Foreground = group.failed > 0 ? Brush(palette.red) : group.transitioning > 0 ? Brush(palette.orange) : group.running > 0 ? Brush(palette.green) : Brush(palette.secondary);
                ToolTipService.SetToolTip(capsuleMain, (group.title ?? "") + "\n" + (group.projectPath ?? "") + "\n" +
                    (!expanded ? "点击展开项目命令" : picker ? "点击返回项目命令" : "点击收起项目命令"));
                RenderActions(group);
            }
            errorBanner.Visibility = string.IsNullOrEmpty(errorText) ? Visibility.Collapsed : Visibility.Visible;
            errorLabel.Text = errorText;
            if (picker) { RenderPicker(); pickerStack.Visibility = Visibility.Visible; rowsStack.Visibility = Visibility.Collapsed; }
            else { pickerStack.Visibility = Visibility.Collapsed; rowsStack.Visibility = Visibility.Visible; }
            summaryText.Visibility = picker ? Visibility.Collapsed : Visibility.Visible;
            UpdateCapsuleVisual();
            SetIconStroke(switchIcon, picker ? Brush(palette.accent) : Brush(palette.secondary));
            string toggleTip = expanded ? "收起悬浮栏" : "展开快捷运行";
            string switchTip = picker ? "关闭项目列表" : "切换项目";
            ToolTipService.SetToolTip(switchButton, switchTip);
            AutomationProperties.SetName(switchButton, switchTip);
            ToolTipService.SetToolTip(toggleButton, toggleTip);
            AutomationProperties.SetName(toggleButton, toggleTip);
            exitButton.Visibility = Visibility.Visible;
            footerLabel.Text = picker ? "选择将自动记住 · 滚轮查看更多" : "本机运行器";
        }

        private void RenderActions(Group group)
        {
            rowsStack.Children.Clear();
            List<Item> items = group.items ?? new List<Item>();
            if (items.Count == 0)
            {
                var empty = new StackPanel { Margin = new Thickness(16, 18, 16, 22), HorizontalAlignment = HorizontalAlignment.Center };
                var badge = new Border { Width = 36, Height = 36, CornerRadius = new CornerRadius(18), Background = Brush(palette.track), HorizontalAlignment = HorizontalAlignment.Center, Margin = new Thickness(0, 0, 0, 10) };
                badge.Child = VectorIcon("M 8.4,5.5 L 18.1,11.35 C 18.85,11.8 18.85,12.2 18.1,12.65 L 8.4,18.5 C 7.65,18.95 7,18.55 7,17.7 L 7,6.3 C 7,5.45 7.65,5.05 8.4,5.5 Z", Brush(palette.tertiary), null, 15);
                empty.Children.Add(badge);
                empty.Children.Add(new TextBlock { Text = "当前项目没有可启动命令", FontSize = 12, Foreground = Brush(palette.secondary), HorizontalAlignment = HorizontalAlignment.Center });
                empty.Children.Add(new TextBlock { Text = "在 DSH 的「运行 → 管理命令」中添加", FontSize = 10.3, Foreground = Brush(palette.tertiary), HorizontalAlignment = HorizontalAlignment.Center, Margin = new Thickness(0, 4, 0, 0) });
                rowsStack.Children.Add(empty); return;
            }
            foreach (Item item in items) rowsStack.Children.Add(BuildRow(item));
        }

        private UIElement BuildRow(Item item)
        {
            string status = item.status ?? "idle";
            bool active = IsRunningStatus(status);
            bool external = item.external || status == "external";
            string rowKey = RowKey(item.projectPath, item.commandId);
            bool pending = pendingRows.Contains(rowKey);
            bool canStart = item.enabled && !item.runnerOnly && !external && !active && !pending;
            bool canStop = !external && active && status != "stopping" && !pending;
            bool canRestart = item.enabled && !item.runnerOnly && !external && (status == "running" || status == "starting") && !pending;
            var row = new Border { CornerRadius = new CornerRadius(11), Padding = new Thickness(9, 6, 5, 6), Margin = new Thickness(0, 1, 0, 1), Background = Brushes.Transparent };
            row.MouseEnter += delegate { row.Background = Brush(palette.hover); };
            row.MouseLeave += delegate { row.Background = Brushes.Transparent; };
            row.Cursor = Cursors.Hand;
            ToolTipService.SetToolTip(row, "双击打开运行面板查看「" + (item.title ?? item.commandId) + "」的运行日志");
            row.MouseLeftButtonDown += delegate(object sender, MouseButtonEventArgs args) {
                DependencyObject source = args.OriginalSource as DependencyObject;
                if (source != null && IsInsideButton(source)) return;
                if (args.ChangedButton == MouseButton.Left && args.ClickCount == 2)
                {
                    SendNavigate(item);
                    args.Handled = true;
                }
            };
            var grid = new Grid();
            grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(17) });
            grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            grid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
            grid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
            Color color = StatusColor(status);
            var dot = new Ellipse { Width = 7, Height = 7, Fill = Brush(color), VerticalAlignment = VerticalAlignment.Top, Margin = new Thickness(1, 6, 0, 0) };
            grid.Children.Add(dot);
            var text = new StackPanel { Margin = new Thickness(0, 0, 8, 0), VerticalAlignment = VerticalAlignment.Center };
            var name = new TextBlock { Text = item.title ?? item.commandId, Foreground = Brush(palette.text), FontSize = 11.8, FontWeight = FontWeights.Medium, TextWrapping = TextWrapping.Wrap, MaxHeight = 34, LineHeight = 16.5, LineStackingStrategy = LineStackingStrategy.BlockLineHeight };
            ToolTipService.SetToolTip(name, (item.title ?? "") + "\n双击打开运行面板查看日志");
            text.Children.Add(name);
            if (item.ports != null && item.ports.Count > 0) text.Children.Add(new TextBlock { Text = string.Join("  ", item.ports.ConvertAll(p => ":" + p.ToString(CultureInfo.InvariantCulture)).ToArray()), Foreground = Brush(palette.tertiary), FontSize = 9.8, Margin = new Thickness(0, 1, 0, 0) });
            string rowError = itemErrors.ContainsKey(rowKey) ? itemErrors[rowKey] : (item.error != null ? item.error.message : "");
            if (!string.IsNullOrEmpty(rowError)) text.Children.Add(new TextBlock { Text = rowError, Foreground = Brush(palette.red), FontSize = 9.5, TextWrapping = TextWrapping.Wrap, MaxHeight = 28, Margin = new Thickness(0, 2, 0, 0), ToolTip = rowError });
            Grid.SetColumn(text, 1); grid.Children.Add(text);
            var state = new TextBlock { Text = pending ? "提交中…" : StatusText(status), Foreground = pending ? Brush(palette.orange) : Brush(color), FontSize = 10.1, VerticalAlignment = VerticalAlignment.Center, Margin = new Thickness(0, 0, 4, 0), MaxWidth = 72, TextTrimming = TextTrimming.CharacterEllipsis };
            if (!pending && (status == "running" || status == "idle" || status == "stopped")) state.Foreground = Brush(palette.secondary);
            Grid.SetColumn(state, 2); grid.Children.Add(state);
            var actions = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
            if (canRestart) { var b = ActionButton("restart", "重新启动 " + (item.title ?? ""), palette.secondary, true); b.Click += delegate { SendAction("restart", item); }; actions.Children.Add(b); }
            if (canStop) { var b = ActionButton("stop", (status == "stop-failed" ? "重试停止 " : "停止 ") + (item.title ?? ""), status == "stop-failed" ? palette.red : palette.secondary, true); b.Click += delegate { SendAction("stop", item); }; actions.Children.Add(b); }
            if (canStart) { var b = ActionButton("play", "启动 " + (item.title ?? ""), palette.accent, true); b.Click += delegate { SendAction("start", item); }; actions.Children.Add(b); }
            if (!canStart && !canStop && !canRestart) actions.Children.Add(new Border { Width = 28, Height = 28 });
            Grid.SetColumn(actions, 3); grid.Children.Add(actions);
            row.Child = grid; return row;
        }

        private static bool IsInsideButton(DependencyObject source)
        {
            while (source != null)
            {
                if (source is Button) return true;
                source = source is Visual ? VisualTreeHelper.GetParent(source) : LogicalTreeHelper.GetParent(source);
            }
            return false;
        }

        private void RenderPicker()
        {
            pickerStack.Children.Clear();
            pickerStack.Children.Add(new TextBlock { Text = "其他项目", Foreground = Brush(palette.tertiary), FontSize = 10.2, FontWeight = FontWeights.SemiBold, Margin = new Thickness(10, 4, 10, 5) });
            var host = new StackPanel { Margin = new Thickness(0, 0, 0, 4) };
            List<Group> groups = snapshot.groups ?? new List<Group>();
            int alternatives = 0;
            foreach (Group g in groups)
            {
                // The active project already owns the header. Listing it again here
                // creates a redundant third label and a misleading selected state.
                if (selected != null && Normalize(selected.projectPath) == Normalize(g.projectPath)) continue;
                alternatives += 1;
                Group captured = g;
                var b = new Button { Background = Brushes.Transparent, BorderThickness = new Thickness(0), Padding = new Thickness(0), Cursor = Cursors.Hand, Focusable = false, HorizontalContentAlignment = HorizontalAlignment.Stretch, Margin = new Thickness(0, 1, 0, 1) };
                b.Template = PickerButtonTemplate();
                var row = new Border { CornerRadius = new CornerRadius(11), Padding = new Thickness(10, 7, 10, 7), Background = Brushes.Transparent };
                var grid = new Grid(); grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) }); grid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
                var lines = new StackPanel();
                var titleLine = new StackPanel { Orientation = Orientation.Horizontal };
                var titleText = new TextBlock { Text = g.title ?? "", Foreground = Brush(palette.text), FontSize = 11.7, FontWeight = FontWeights.Medium, MaxWidth = 238, TextTrimming = TextTrimming.CharacterEllipsis };
                titleLine.Children.Add(titleText);
                if (g.related) titleLine.Children.Add(new TextBlock { Text = "  关联", Foreground = Brush(palette.tertiary), FontSize = 9.5, VerticalAlignment = VerticalAlignment.Center });
                lines.Children.Add(titleLine);
                lines.Children.Add(new TextBlock { Text = g.projectPath ?? "", Foreground = Brush(palette.tertiary), FontSize = 9.7, TextTrimming = TextTrimming.CharacterEllipsis, Margin = new Thickness(0, 2, 0, 0) });
                grid.Children.Add(lines);
                var count = new TextBlock { Text = g.running + " / " + (g.items == null ? 0 : g.items.Count), Foreground = g.running > 0 ? Brush(palette.green) : Brush(palette.tertiary), FontSize = 10.2, VerticalAlignment = VerticalAlignment.Center, Margin = new Thickness(8, 0, 2, 0) };
                Grid.SetColumn(count, 1); grid.Children.Add(count);
                row.Child = grid; b.Content = row;
                b.MouseEnter += delegate { row.Background = Brush(palette.hover); };
                b.MouseLeave += delegate { row.Background = Brushes.Transparent; };
                b.Click += delegate { ChooseProject(captured); };
                host.Children.Add(b);
            }
            if (alternatives == 0)
            {
                pickerStack.Children.Add(new TextBlock { Text = "还没有其他项目可切换", Foreground = Brush(palette.secondary), FontSize = 11.3, HorizontalAlignment = HorizontalAlignment.Center, Margin = new Thickness(16, 18, 16, 22) });
                return;
            }
            var scroll = new ScrollViewer { MaxHeight = 300, VerticalScrollBarVisibility = ScrollBarVisibility.Hidden, HorizontalScrollBarVisibility = ScrollBarVisibility.Disabled, Content = host, Focusable = false };
            pickerStack.Children.Add(scroll);
        }

        private void ChooseProject(Group group)
        {
            if (group == null) return;
            if (selected != null && Normalize(selected.projectPath) == Normalize(group.projectPath) &&
                (pendingProject == null || Normalize(pendingProject) == Normalize(group.projectPath)))
            {
                picker = false; Render(); return;
            }
            pendingProject = group.projectPath ?? "";
            selected = group; picker = false; errorText = "";
            string requestId = Guid.NewGuid().ToString("N");
            if (pendingSelectRequestId != null) pendingRequests.Remove(pendingSelectRequestId);
            pendingSelectRequestId = requestId;
            pendingRequests[requestId] = "__select__";
            try { SendLine(new Dictionary<string, object> { { "type", "selectProject" }, { "requestId", requestId }, { "projectPath", pendingProject } }); }
            catch
            {
                pendingRequests.Remove(requestId);
                pendingSelectRequestId = null;
                pendingProject = null;
                selected = FindGroup(snapshot.selectedProjectPath) ?? selected;
                errorText = "无法连接 DSH，请确认 DSH 仍在运行。";
            }
            Render();
        }

        private static string RowKey(string projectPath, string commandId)
        {
            return Normalize(projectPath) + "|" + (commandId ?? "");
        }

        private static string Normalize(string path)
        {
            return (path ?? "").Trim().Replace('/', '\\').TrimEnd('\\').ToLowerInvariant();
        }

        private void SetExpanded(bool value, bool openSwitcher = false)
        {
            if (expanded == value)
            {
                if (value && openSwitcher && !picker) { picker = true; Render(); }
                return;
            }
            if (value && (snapshot.groups == null || snapshot.groups.Count == 0)) errorText = "还没有可用的启动配置，请先在 DSH 中管理命令。";
            expanded = value; picker = value && openSwitcher;
            glass.CornerRadius = new CornerRadius(expanded ? 26 : 24);
            panelStack.Visibility = expanded ? Visibility.Visible : Visibility.Collapsed;
            if (expanded)
            {
                var ease = new CubicEase { EasingMode = EasingMode.EaseOut };
                panelSlide.BeginAnimation(TranslateTransform.YProperty, new DoubleAnimation(-7, 0, TimeSpan.FromMilliseconds(180)) { EasingFunction = ease });
                panelStack.BeginAnimation(UIElement.OpacityProperty, new DoubleAnimation(0, 1, TimeSpan.FromMilliseconds(MotionMilliseconds)) { EasingFunction = ease });
                RotateTo(toggleChevron, 180, true);
            }
            else
            {
                panelSlide.BeginAnimation(TranslateTransform.YProperty, null); panelSlide.Y = 0;
                panelStack.BeginAnimation(UIElement.OpacityProperty, null);
                RotateTo(toggleChevron, 0, true);
                collapseTimer.Change(Timeout.Infinite, Timeout.Infinite); picker = false;
            }
            Render();
            // Re-evaluate the measured height after revealing or hiding the card.
            SizeToContent = SizeToContent.Manual;
            SizeToContent = SizeToContent.Height;
            UpdateLayout();
            idleTicks = 0;
            PositionWindow(true); RequestSnapshot();
        }

        private NativeRect CurrentWindowRect()
        {
            NativeRect rect;
            GetWindowRect(hwnd, out rect);
            return rect;
        }

        private NativeRect MonitorWorkArea(NativePoint reference)
        {
            IntPtr monitor = MonitorFromPoint(reference, 2);
            MonitorInfo info = new MonitorInfo();
            info.cbSize = Marshal.SizeOf(typeof(MonitorInfo));
            if (monitor != IntPtr.Zero && GetMonitorInfo(monitor, ref info)) return info.rcWork;
            Rect area = SystemParameters.WorkArea;
            return new NativeRect { Left = (int)Math.Round(area.Left), Top = (int)Math.Round(area.Top), Right = (int)Math.Round(area.Right), Bottom = (int)Math.Round(area.Bottom) };
        }

        private NativePoint ConstrainToMonitor(int x, int y, int width, int height, NativePoint reference)
        {
            NativeRect work = MonitorWorkArea(reference);
            int visibleWidth = Math.Min(120, width);
            int visibleHeight = expanded ? Math.Min(height, work.Bottom - work.Top) : Math.Min(66, height);
            int minX = work.Left - width + visibleWidth;
            int maxX = work.Right - visibleWidth;
            int maxY = work.Bottom - visibleHeight;
            int clampedX = Math.Max(minX, Math.Min(maxX, x));
            int clampedY = Math.Max(work.Top, Math.Min(maxY, y));
            return new NativePoint { X = clampedX, Y = clampedY };
        }

        private void MoveWindowTo(int x, int y)
        {
            if (hwnd == IntPtr.Zero) return;
            SetWindowPos(hwnd, IntPtr.Zero, x, y, 0, 0, SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE);
        }

        private void PositionWindow(bool persistCorrection)
        {
            if (hwnd == IntPtr.Zero) return;
            if (!customPosition)
            {
                Rect area = SystemParameters.WorkArea;
                Left = area.Left + (area.Width - Width) / 2;
                Top = area.Top + TopGap;
                return;
            }
            NativeRect rect = CurrentWindowRect();
            int width = Math.Max(1, rect.Right - rect.Left);
            int height = Math.Max(1, rect.Bottom - rect.Top);
            NativePoint reference = new NativePoint { X = rect.Left + width / 2, Y = rect.Top + Math.Min(height / 2, 80) };
            NativePoint target = ConstrainToMonitor(rect.Left, rect.Top, width, height, reference);
            bool corrected = target.X != rect.Left || target.Y != rect.Top;
            if (corrected) MoveWindowTo(target.X, target.Y);
            if (customPosition && corrected && persistCorrection) PersistWindowPosition(target.X, target.Y);
        }

        private void PersistWindowPosition(int x, int y)
        {
            if (closing || writer == null) return;
            try { SendLine(new Dictionary<string, object> { { "type", "windowMoved" }, { "requestId", Guid.NewGuid().ToString("N") }, { "x", x }, { "y", y } }); }
            catch { }
        }

        private void OnDragStart(object sender, MouseButtonEventArgs e)
        {
            if (e.ChangedButton != MouseButton.Left || hwnd == IntPtr.Zero) return;
            NativePoint cursor;
            if (!GetCursorPos(out cursor)) return;
            dragCandidate = true; dragMoved = false;
            dragStartCursor = cursor;
            dragStartWindow = CurrentWindowRect();
            capsuleMain.CaptureMouse();
            e.Handled = true;
        }

        private void OnDragMove(object sender, MouseEventArgs e)
        {
            if (!dragCandidate) return;
            if (e.LeftButton != MouseButtonState.Pressed)
            {
                dragCandidate = false; dragMoved = false;
                if (capsuleMain.IsMouseCaptured) capsuleMain.ReleaseMouseCapture();
                capsuleMain.Cursor = Cursors.Hand;
                return;
            }
            NativePoint cursor;
            if (!GetCursorPos(out cursor)) return;
            int dx = cursor.X - dragStartCursor.X;
            int dy = cursor.Y - dragStartCursor.Y;
            if (!dragMoved)
            {
                int thresholdX = Math.Max(2, GetSystemMetrics(SM_CXDRAG));
                int thresholdY = Math.Max(2, GetSystemMetrics(SM_CYDRAG));
                if (Math.Abs(dx) < thresholdX && Math.Abs(dy) < thresholdY) return;
                dragMoved = true;
                capsuleMain.Cursor = Cursors.SizeAll;
            }
            int width = Math.Max(1, dragStartWindow.Right - dragStartWindow.Left);
            int height = Math.Max(1, dragStartWindow.Bottom - dragStartWindow.Top);
            NativePoint target = ConstrainToMonitor(dragStartWindow.Left + dx, dragStartWindow.Top + dy, width, height, cursor);
            MoveWindowTo(target.X, target.Y);
            e.Handled = true;
        }

        private void OnDragEnd(object sender, MouseButtonEventArgs e)
        {
            if (!dragCandidate) return;
            bool moved = dragMoved;
            dragCandidate = false; dragMoved = false;
            if (capsuleMain.IsMouseCaptured) capsuleMain.ReleaseMouseCapture();
            capsuleMain.Cursor = Cursors.Hand;
            e.Handled = true;
            if (moved)
            {
                customPosition = true;
                NativeRect rect = CurrentWindowRect();
                PersistWindowPosition(rect.Left, rect.Top);
                return;
            }
            if (!expanded) SetExpanded(true);
            else if (picker) { picker = false; Render(); }
            else SetExpanded(false);
        }

        private void RequestSnapshot()
        {
            if (writer == null || closing) return;
            try { SendLine(new Dictionary<string, object> { { "type", "snapshot" } }); } catch { }
        }

        internal void SendAction(string action, Item item)
        {
            if (closing) return;
            string rowKey = RowKey(item.projectPath, item.commandId);
            if (pendingRows.Contains(rowKey)) return;
            string requestId = Guid.NewGuid().ToString("N");
            pendingRows.Add(rowKey);
            pendingRequests[requestId] = rowKey;
            itemErrors.Remove(rowKey);
            errorText = "";
            Render();
            try { SendLine(new Dictionary<string, object> { { "type", "action" }, { "requestId", requestId }, { "action", action }, { "projectPath", item.projectPath }, { "commandId", item.commandId } }); }
            catch
            {
                pendingRows.Remove(rowKey);
                pendingRequests.Remove(requestId);
                itemErrors[rowKey] = "无法连接 DSH，请确认 DSH 仍在运行。";
                Render();
            }
        }

        internal void SendNavigate(Item item)
        {
            if (closing || string.IsNullOrEmpty(item.projectPath) || string.IsNullOrEmpty(item.commandId)) return;
            if (writer == null)
            {
                errorText = "无法连接 DSH，请确认 DSH 仍在运行。";
                Render();
                return;
            }
            string requestId = Guid.NewGuid().ToString("N");
            pendingRequests[requestId] = "__navigate__";
            try { SendLine(new Dictionary<string, object> { { "type", "navigate" }, { "requestId", requestId }, { "projectPath", item.projectPath }, { "commandId", item.commandId } }); }
            catch
            {
                pendingRequests.Remove(requestId);
                errorText = "无法连接 DSH，请确认 DSH 仍在运行。";
                Render();
            }
        }

        private void CloseOverlay()
        {
            if (closing) return;
            closing = true; errorText = "";
            try { SendLine(new Dictionary<string, object> { { "type", "disable" }, { "requestId", Guid.NewGuid().ToString("N") } }); } catch { }
            new Timer(delegate { glass.Dispatcher.BeginInvoke(new Action(Close)); }, null, 250, Timeout.Infinite);
        }

        private void SendLine(object message)
        {
            lock (writeLock)
            {
                if (writer == null) return;
                writer.WriteLine(json.Serialize(message));
                writer.Flush();
            }
        }

        private void ConnectHost()
        {
            var thread = new Thread(new ThreadStart(delegate {
                try
                {
                    var client = new NamedPipeClientStream(".", pipeName, PipeDirection.InOut, PipeOptions.Asynchronous);
                    using (client)
                    {
                        client.Connect(2000);
                        pipe = client;
                        var utf8 = new UTF8Encoding(false);
                        var w = new StreamWriter(client, utf8) { AutoFlush = true, NewLine = "\n" };
                        lock (writeLock) writer = w;
                        SendLine(new Dictionary<string, object> { { "type", "hello" }, { "token", token } });
                        RequestSnapshot();
                        using (var reader = new StreamReader(client, Encoding.UTF8))
                        {
                            string line;
                            while ((line = reader.ReadLine()) != null)
                            {
                                if (line.Length == 0) continue;
                                OnMessage(line);
                            }
                        }
                    }
                }
                catch { }
                Dispatcher.BeginInvoke(new Action(Close));
            }));
            thread.IsBackground = true; thread.Start();
        }

        private void OnMessage(string line)
        {
            Dictionary<string, object> message;
            try { message = json.Deserialize<Dictionary<string, object>>(line); } catch { return; }
            if (message == null || !message.ContainsKey("type")) return;
            string type = Convert.ToString(message["type"], CultureInfo.InvariantCulture);
            if (type == "snapshot")
            {
                Snapshot next;
                try { next = json.Deserialize<Snapshot>(line); } catch { return; }
                Dispatcher.BeginInvoke(new Action(delegate { ApplySnapshot(next, line); }));
            }
            else if (type == "result")
            {
                bool ok = message.ContainsKey("ok") && Convert.ToBoolean(message["ok"], CultureInfo.InvariantCulture);
                string error = ok || !message.ContainsKey("error") ? "" : Convert.ToString(message["error"], CultureInfo.InvariantCulture);
                string requestId = message.ContainsKey("requestId") && message["requestId"] != null ? Convert.ToString(message["requestId"], CultureInfo.InvariantCulture) : "";
                Dispatcher.BeginInvoke(new Action(delegate { OnResult(requestId, ok, error); }));
            }
        }

        private void ApplySnapshot(Snapshot next, string raw)
        {
            if (closing || next == null) return;
            if (!positionRestored)
            {
                positionRestored = true;
                if (next.windowPosition != null)
                {
                    customPosition = true;
                    NativeRect rect = CurrentWindowRect();
                    int width = Math.Max(1, rect.Right - rect.Left);
                    int height = Math.Max(1, rect.Bottom - rect.Top);
                    int savedX = (int)Math.Round(next.windowPosition.x);
                    int savedY = (int)Math.Round(next.windowPosition.y);
                    NativePoint target = ConstrainToMonitor(savedX, savedY, width, height, new NativePoint { X = savedX + width / 2, Y = savedY + Math.Min(height / 2, 32) });
                    MoveWindowTo(target.X, target.Y);
                    if (target.X != savedX || target.Y != savedY) PersistWindowPosition(target.X, target.Y);
                }
            }
            bool unchanged = raw == lastSnapshotLine;
            lastSnapshotLine = raw;
            snapshot = next;
            if (snapshot.groups == null) snapshot.groups = new List<Group>();
            string hostSelection = snapshot.selectedProjectPath ?? "";
            if (pendingProject != null && Normalize(hostSelection) == Normalize(pendingProject)) pendingProject = null;
            string want = pendingProject ?? hostSelection;
            Group match = FindGroup(want);
            if (match == null)
            {
                pendingProject = null;
                match = snapshot.groups.Count > 0 ? snapshot.groups[0] : null;
            }
            selected = match;
            if (!unchanged) Render();
            Reveal();
        }

        private void Reveal()
        {
            if (revealed) return;
            revealed = true;
            Opacity = 1;
        }

        private Group FindGroup(string path)
        {
            foreach (Group g in snapshot.groups) if (Normalize(g.projectPath) == Normalize(path)) return g;
            return null;
        }

        private void OnResult(string requestId, bool ok, string error)
        {
            if (closing) return;
            Reveal();
            if (requestId == "")
            {
                if (!ok) { errorText = string.IsNullOrEmpty(error) ? "状态刷新失败，请稍后重试。" : error; Render(); }
                return;
            }
            string key;
            if (!pendingRequests.TryGetValue(requestId, out key)) return;
            pendingRequests.Remove(requestId);
            if (key == "__navigate__")
            {
                if (!ok)
                {
                    errorText = string.IsNullOrEmpty(error) ? "无法定位到运行面板，请稍后重试。" : error;
                    Render();
                }
                else { picker = false; SetExpanded(false); }
                return;
            }
            if (key == "__select__")
            {
                if (requestId != pendingSelectRequestId) return;
                pendingSelectRequestId = null;
                if (!ok)
                {
                    pendingProject = null;
                    selected = FindGroup(snapshot.selectedProjectPath) ?? selected;
                    errorText = string.IsNullOrEmpty(error) ? "切换项目失败，请重试。" : error;
                }
                Render();
                if (ok) RequestSnapshot();
                return;
            }
            pendingRows.Remove(key);
            if (!ok) itemErrors[key] = string.IsNullOrEmpty(error) ? "操作未完成，请重试。" : error;
            Render(); RequestSnapshot();
        }
    }
}
