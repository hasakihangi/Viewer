namespace Viewer.Host;

public sealed partial class FileBridge
{
    public Task<string> notepadListTree(string rootDir, string folderPath) => Task.Run(() => NotepadStore.ListTreeNode(rootDir, folderPath));

    public Task<string> notepadListAllNotes(string rootDir) => Task.Run(() => NotepadStore.ListAllNotes(rootDir));

    public Task<string> notepadListAllFolders(string rootDir) => Task.Run(() => NotepadStore.ListAllFolders(rootDir));

    public Task<string> notepadLoadNote(string rootDir, string notePath) => Task.Run(() => NotepadStore.LoadNoteJson(rootDir, notePath));

    public Task<string> notepadSaveNote(string json) => Task.Run(() => NotepadStore.SaveNoteJson(json));

    public Task<string> notepadCreateNote(string rootDir, string parentDir, string name) => Task.Run(() => NotepadStore.CreateNote(rootDir, parentDir, name));

    public Task<string> notepadCreateNoteFromClipboard(string rootDir, string parentDir) => NotepadStore.CreateNoteFromClipboardAsync(rootDir, parentDir);

    public Task<string> notepadImageNoteInfo(string rootDir, string imagePath) => Task.Run(() => NotepadStore.GetImageNoteInfo(rootDir, imagePath));

    public Task<string> notepadEnsureImageNote(string rootDir, string imagePath) => Task.Run(() => NotepadStore.EnsureImageNote(rootDir, imagePath, plainText: false));

    public Task<string> notepadEnsurePlainImageNote(string rootDir, string imagePath) => Task.Run(() => NotepadStore.EnsureImageNote(rootDir, imagePath, plainText: true));

    public Task<string> notepadCreateFolder(string rootDir, string parentDir, string name) => Task.Run(() => NotepadStore.CreateFolder(rootDir, parentDir, name));

    public Task<string> notepadCreateAlbum(string rootDir, string parentDir, string name) => Task.Run(() => NotepadStore.CreateAlbum(rootDir, parentDir, name));

    public Task<string> notepadRenameItem(string rootDir, string targetPath, string newName) => Task.Run(() => NotepadStore.RenameItem(rootDir, targetPath, newName));

    public Task<string> notepadMoveItem(string rootDir, string sourcePath, string destFolderPath) => Task.Run(() => NotepadStore.MoveItem(rootDir, sourcePath, destFolderPath));

    public Task<string> notepadDeleteItem(string rootDir, string targetPath) => Task.Run(() => NotepadStore.DeleteItem(rootDir, targetPath));

    public Task<string> notepadGetLinks(string rootDir) => Task.Run(() => NotepadStore.GetLinksJson(rootDir));

    public Task<string> notepadGetTags(string rootDir) => Task.Run(() => NotepadStore.GetTagsJson(rootDir));

    public Task<string> notepadCreateTag(string rootDir, string name, string color) => Task.Run(() => NotepadStore.CreateTag(rootDir, name, color));

    public Task<string> notepadUpdateTag(string rootDir, string oldName, string newName, string color) => Task.Run(() => NotepadStore.UpdateTag(rootDir, oldName, newName, color));

    public Task<string> notepadDeleteTag(string rootDir, string name) => Task.Run(() => NotepadStore.DeleteTag(rootDir, name));

    public Task<string> notepadSetNoteTags(string rootDir, string notePathsJson, string tagName, bool add) => Task.Run(() => NotepadStore.SetNoteTags(rootDir, notePathsJson, tagName, add));

    public Task<string> notepadFilterByTags(string rootDir, string tagNamesJson) => Task.Run(() => NotepadStore.FilterNotesByTags(rootDir, tagNamesJson));

    public Task<string> notepadLoadScrollState() => Task.Run(NotepadStore.LoadScrollStateJson);

    public Task<string> notepadSaveScrollState(string payloadJson) => Task.Run(() => NotepadStore.SaveScrollStateJson(payloadJson));

    public Task<string> notepadLinkNotes(string rootDir, string leftNotePath, string rightNotePath) => Task.Run(() => NotepadStore.LinkNotes(rootDir, leftNotePath, rightNotePath));

    public Task<string> notepadUnlinkNote(string rootDir, string notePath) => Task.Run(() => NotepadStore.UnlinkNote(rootDir, notePath));

    public Task<string> notepadClearNote(string rootDir, string notePath) => Task.Run(() => NotepadStore.ClearNote(rootDir, notePath));

    public Task<string> notepadOpenFolder(string rootDir, string notePath) => Task.Run(() => NotepadStore.OpenNoteFolder(rootDir, notePath));

    public Task<string> notepadGetCopyPath(string rootDir, string targetPath) => Task.Run(() => NotepadStore.GetCopyPath(rootDir, targetPath));

    public Task<string> notepadPasteImage(string rootDir, string notePath) => NotepadStore.PasteImage(rootDir, notePath);

    public Task<string> notepadLoadImageAnnotations(string rootDir, string notePath, string fileOrPath) =>
        Task.Run(() => NotepadStore.LoadImageAnnotations(rootDir, notePath, fileOrPath));

    public Task<string> notepadSaveImageAnnotations(string rootDir, string notePath, string fileOrPath, string dataJson) =>
        Task.Run(() => NotepadStore.SaveImageAnnotations(rootDir, notePath, fileOrPath, dataJson));

    public Task<string> notepadApplyImageEdits(string rootDir, string notePath, string fileOrPath, string base64) =>
        Task.Run(() => NotepadStore.ApplyImageEdits(rootDir, notePath, fileOrPath, base64));

    public Task<string> notepadSaveImageData(string rootDir, string notePath, string base64) => Task.Run(() => NotepadStore.SaveImageData(rootDir, notePath, base64));

    public Task<string> notepadCopyImage(string rootDir, string notePath, string fileOrPath) => NotepadStore.CopyImage(rootDir, notePath, fileOrPath);

    public Task<string> notepadCopyMixed(string json) => NotepadStore.CopyMixed(json);

    public Task<string> notepadSetInternalClipboard(string json) => NotepadStore.SetInternalClipboardAsync(json);

    public Task<string> notepadPasteInternalClipboard(string rootDir, string notePath) => Task.Run(() => NotepadStore.PasteInternalClipboard(rootDir, notePath));

    public Task<string> notepadOpenPopup(string rootDir, string notePath)
    {
        var dispatcher = System.Windows.Application.Current?.Dispatcher;
        if (dispatcher == null)
            return Task.FromResult(Json(new { ok = false }));

        return dispatcher.InvokeAsync(() =>
        {
            try
            {
                NotepadWindow.OpenOrFocus(rootDir, notePath);
                return Json(new { ok = true });
            }
            catch (Exception ex)
            {
                return Json(new { ok = false, reason = ex.Message });
            }
        }).Task;
    }

    public Task<string> notepadSetWindowTopmost(string windowId, bool topmost)
    {
        var dispatcher = System.Windows.Application.Current?.Dispatcher;
        if (dispatcher == null)
            return Task.FromResult(Json(new { ok = false }));

        return dispatcher.InvokeAsync(() =>
        {
            var ok = NotepadWindow.SetTopmostById(windowId, topmost);
            return Json(new { ok, topmost });
        }).Task;
    }
}
