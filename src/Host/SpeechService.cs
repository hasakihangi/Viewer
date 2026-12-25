using System.Runtime.InteropServices;
using Windows.Media.SpeechSynthesis;
using Windows.Storage.Streams;

namespace Viewer.Host;

internal static class SpeechService
{
    public sealed record VoiceOption(string Id, string Name, string Language);

    private const uint SndAsync = 0x0001;
    private const uint SndNoDefault = 0x0002;
    private const uint SndMemory = 0x0004;
    private const uint SndPurge = 0x0040;

    private static readonly object InitGate = new();
    private static readonly SemaphoreSlim SynthGate = new(1, 1);
    private static readonly object PlayLock = new();

    private static SpeechSynthesizer? _synth;
    private static VoiceInformation[] _voices = [];
    private static string _selectedId = "";
    private static string? _warning;
    private static bool _initialized;
    private static int _generation;
    private static int _disposed;
    private static byte[]? _buffer;
    private static GCHandle _pin;
    private static bool _pinned;

    public static object ListVoices()
    {
        EnsureInitialized();
        var options = _voices
            .Select(v => new VoiceOption(v.Id, v.DisplayName, v.Language))
            .ToArray();
        return new
        {
            available = _voices.Length > 0,
            selectedId = _selectedId,
            warning = _warning ?? "",
            voices = options
        };
    }

    public static object SelectVoice(string id)
    {
        EnsureInitialized();
        if (string.IsNullOrWhiteSpace(id))
        {
            lock (InitGate)
                _selectedId = "";
            SettingsStore.SaveSpeechVoiceId("");
            return new { ok = true, selectedId = "" };
        }

        if (_voices.Length == 0)
            return new { ok = false, selectedId = _selectedId };

        var match = Array.Find(_voices, v => string.Equals(v.Id, id, StringComparison.Ordinal));
        if (match == null)
            return new { ok = false, selectedId = _selectedId };

        lock (InitGate)
        {
            _selectedId = match.Id;
            if (_synth != null)
                _synth.Voice = match;
        }
        SettingsStore.SaveSpeechVoiceId(_selectedId);
        return new { ok = true, selectedId = _selectedId };
    }

    public static async Task SpeakAsync(string text)
    {
        if (string.IsNullOrWhiteSpace(text) || Volatile.Read(ref _disposed) != 0)
            return;

        EnsureInitialized();
        if (_voices.Length == 0 || _synth == null || string.IsNullOrWhiteSpace(_selectedId))
            return;

        int generation = Interlocked.Increment(ref _generation);
        StopPlayback();

        await SynthGate.WaitAsync().ConfigureAwait(false);
        try
        {
            if (generation != Volatile.Read(ref _generation) || Volatile.Read(ref _disposed) != 0)
                return;

            var voice = Array.Find(_voices, v => string.Equals(v.Id, _selectedId, StringComparison.Ordinal)) ?? _voices[0];
            _synth.Voice = voice;
            using var stream = await _synth.SynthesizeTextToStreamAsync(text);
            if (generation != Volatile.Read(ref _generation) || Volatile.Read(ref _disposed) != 0)
                return;

            var bytes = await ReadAllAsync(stream).ConfigureAwait(false);
            if (generation != Volatile.Read(ref _generation) || Volatile.Read(ref _disposed) != 0)
                return;
            if (bytes.Length < 12 || bytes[0] != (byte)'R' || bytes[1] != (byte)'I')
                return;

            Play(bytes);
        }
        catch
        {
            // Ignore transient synthesis errors so UI stays responsive.
        }
        finally
        {
            SynthGate.Release();
        }
    }

    public static void Dispose()
    {
        if (Interlocked.Exchange(ref _disposed, 1) != 0)
            return;

        Interlocked.Increment(ref _generation);
        SynthGate.Wait();
        try
        {
            StopPlayback();
            lock (PlayLock)
            {
                if (_pinned)
                {
                    _pin.Free();
                    _pinned = false;
                }
                _buffer = null;
            }
            _synth?.Dispose();
            _synth = null;
        }
        finally
        {
            SynthGate.Release();
        }
    }

    private static void EnsureInitialized()
    {
        if (_initialized)
            return;

        lock (InitGate)
        {
            if (_initialized)
                return;

            try
            {
                _synth = new SpeechSynthesizer();
                _voices = SpeechSynthesizer.AllVoices
                    .Where(item => item.Language.StartsWith("ja", StringComparison.OrdinalIgnoreCase))
                    .OrderBy(item => item.DisplayName, StringComparer.Ordinal)
                    .ToArray();

                if (_voices.Length == 0)
                {
                    _warning = Localizer.T("lyrics.speechMissingWarning");
                    _selectedId = "";
                }
                else
                {
                    var savedId = SettingsStore.ReadSpeechVoiceId();
                    if (savedId == null)
                    {
                        var initial = _voices[0];
                        _selectedId = initial.Id;
                        _synth.Voice = initial;
                    }
                    else if (string.IsNullOrWhiteSpace(savedId))
                    {
                        _selectedId = "";
                    }
                    else
                    {
                        var preferred = Array.Find(_voices, v => string.Equals(v.Id, savedId, StringComparison.Ordinal));
                        if (preferred != null)
                        {
                            _selectedId = preferred.Id;
                            _synth.Voice = preferred;
                        }
                        else
                        {
                            _selectedId = "";
                        }
                    }
                    _warning = null;
                }
            }
            catch (Exception ex)
            {
                _voices = [];
                _selectedId = "";
                _warning = Localizer.T("lyrics.speechInitError", ("error", ex.Message));
                _synth?.Dispose();
                _synth = null;
            }
            finally
            {
                _initialized = true;
            }
        }
    }

    private static void Play(byte[] bytes)
    {
        lock (PlayLock)
        {
            var next = GCHandle.Alloc(bytes, GCHandleType.Pinned);
            PlaySound(next.AddrOfPinnedObject(), IntPtr.Zero, SndAsync | SndMemory | SndNoDefault);
            if (_pinned)
                _pin.Free();
            _pin = next;
            _pinned = true;
            _buffer = bytes;
        }
    }

    private static void StopPlayback()
    {
        lock (PlayLock)
            PlaySound(IntPtr.Zero, IntPtr.Zero, SndPurge);
    }

    private static async Task<byte[]> ReadAllAsync(SpeechSynthesisStream stream)
    {
        if (stream.Size <= 0)
            return [];

        var size = (uint)Math.Min(stream.Size, int.MaxValue);
        using var reader = new DataReader(stream.GetInputStreamAt(0));
        await reader.LoadAsync(size);
        var bytes = new byte[size];
        reader.ReadBytes(bytes);
        return bytes;
    }

    [DllImport("winmm.dll", EntryPoint = "PlaySoundW", SetLastError = true)]
    private static extern bool PlaySound(IntPtr sound, IntPtr module, uint flags);
}
