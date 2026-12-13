using System.Text;
using System.Windows;

namespace Viwer;

public partial class App : Application
{
    protected override void OnStartup(StartupEventArgs e)
    {
        Encoding.RegisterProvider(CodePagesEncodingProvider.Instance);
        DispatcherUnhandledException += (_, args) =>
        {
            MessageBox.Show(args.Exception.Message, "Viwer");
            args.Handled = true;
        };
        base.OnStartup(e);
    }
}
