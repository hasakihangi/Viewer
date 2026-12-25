using System.Text;
using System.Windows;

namespace Viewer;

public partial class App : Application
{
    protected override void OnStartup(StartupEventArgs e)
    {
        Encoding.RegisterProvider(CodePagesEncodingProvider.Instance);
        Host.Localizer.Load(Host.SettingsStore.ReadLanguage());
        DispatcherUnhandledException += (_, args) =>
        {
            MessageBox.Show(args.Exception.Message, "Viewer");
            args.Handled = true;
        };
        base.OnStartup(e);
    }
}
