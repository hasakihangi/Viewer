namespace JpDict;

public static class KanaUtil
{
    public static string KatakanaToHiragana(string? input)
    {
        if (string.IsNullOrEmpty(input))
            return string.Empty;

        var chars = input.ToCharArray();
        for (int i = 0; i < chars.Length; i++)
        {
            char c = chars[i];
            if (c >= '\u30A1' && c <= '\u30F6')
                chars[i] = (char)(c - 0x60);
        }
        return new string(chars);
    }

    public static bool ContainsJapanese(string? input)
    {
        if (string.IsNullOrEmpty(input))
            return false;

        foreach (char c in input)
        {
            if ((c >= '\u3040' && c <= '\u30FF') || (c >= '\u4E00' && c <= '\u9FFF'))
                return true;
        }
        return false;
    }
}
