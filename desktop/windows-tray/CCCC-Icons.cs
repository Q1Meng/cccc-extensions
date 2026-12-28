using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;

internal static class Artwork
{
    private static GraphicsPath Tile(float edge, float radius)
    {
        var path = new GraphicsPath();
        float d = radius * 2, far = 100 - edge - d;
        path.AddArc(edge, edge, d, d, 180, 90);
        path.AddArc(far, edge, d, d, 270, 90);
        path.AddArc(far, far, d, d, 0, 90);
        path.AddArc(edge, far, d, d, 90, 90);
        path.CloseFigure();
        return path;
    }

    private static Bitmap Draw(string kind, int pixels)
    {
        var bitmap = new Bitmap(pixels, pixels, PixelFormat.Format32bppArgb);
        bool stop = kind == "stop";
        bool tray = kind != "start" && !stop;
        Color top = Color.FromArgb(22, 141, 227), bottom = Color.FromArgb(36, 57, 173);
        if (stop) { top = Color.FromArgb(255, 88, 76); bottom = Color.FromArgb(182, 25, 55); }
        if (kind == "offline") { top = Color.FromArgb(118, 138, 162); bottom = Color.FromArgb(61, 72, 93); }
        if (kind == "busy") { top = Color.FromArgb(249, 169, 37); bottom = Color.FromArgb(200, 88, 9); }
        if (kind == "issue") { top = Color.FromArgb(237, 87, 57); bottom = Color.FromArgb(182, 30, 66); }
        using (var g = Graphics.FromImage(bitmap))
        using (var tile = Tile(tray ? 1 : 3, 21))
        using (var fill = new LinearGradientBrush(new Rectangle(0,0,100,100), top, bottom, 60))
        using (var pen = new Pen(Color.White, 8))
        {
            g.ScaleTransform(pixels/100f, pixels/100f);
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.PixelOffsetMode = PixelOffsetMode.Half;
            g.FillPath(fill, tile);
            pen.StartCap = pen.EndCap = LineCap.Round;
            if (stop)
            {
                pen.Width = 9;
                g.DrawArc(pen, 23, 24, 54, 54, -50, 280);
                g.DrawLine(pen, 50, 20, 50, 47);
            }
            else
            {
                int bands = pixels >= 44 ? 3 : 2;
                pen.Width = bands == 3 ? 6.1f : 9;
                for (int i = 0; i < bands; i++)
                {
                    float r = 32 - i * (bands == 3 ? 10 : 15);
                    pen.Color = i == bands-1 && (kind == "online" || kind == "start")
                        ? Color.FromArgb(132, 255, 235) : Color.White;
                    g.DrawArc(pen, 52 - r, 50 - r, 2*r, 2*r, 41, 278);
                }
            }
            if (tray)
            {
                Color mark = kind == "online" ? Color.FromArgb(54, 237, 148) :
                    kind == "offline" ? Color.FromArgb(209, 219, 230) : Color.White;
                using (var badge = new SolidBrush(mark))
                {
                    if (kind == "issue")
                    {
                        g.FillRectangle(badge, 76, 30, 9, 25);
                        g.FillEllipse(badge, 75, 61, 11, 11);
                    }
                    else g.FillEllipse(badge, 70, 41, 18, 18);
                }
            }
        }
        return bitmap;
    }

    private static byte[] Encode(string kind, int[] sizes)
    {
        using (var stream = new MemoryStream())
        using (var w = new BinaryWriter(stream))
        {
            w.Write((short)0); w.Write((short)1); w.Write((short)sizes.Length);
            int offset = 6 + sizes.Length * 16;
            byte[][] images = new byte[sizes.Length][];
            for (int i = 0; i < sizes.Length; i++)
            {
                int n = sizes[i];
                using (var b = Draw(kind, n))
                using (var png = new MemoryStream())
                {
                    b.Save(png, ImageFormat.Png);
                    images[i] = png.ToArray();
                }
                w.Write((byte)n); w.Write((byte)n); w.Write((short)0);
                w.Write((short)1); w.Write((short)32); w.Write(images[i].Length); w.Write(offset);
                offset += images[i].Length;
            }
            foreach (var image in images) w.Write(image);
            return stream.ToArray();
        }
    }

    internal static Icon Tray(string kind)
    {
        int n = System.Windows.Forms.SystemInformation.SmallIconSize.Width;
        using (var input = new MemoryStream(Encode(kind, new int[] {n})))
        using (var source = new Icon(input, n, n)) return (Icon)source.Clone();
    }

#if MAKE_ICONS
    public static void Main()
    {
        int[] dims = {16, 20, 24, 32, 40, 48, 64, 96, 128, 256};
        File.WriteAllBytes("CCCC-Open.ico", Encode("start", dims));
        File.WriteAllBytes("CCCC-Stop.ico", Encode("stop", dims));
    }
#endif
}
