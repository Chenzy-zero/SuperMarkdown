const tauri = window.__TAURI__;
const invoke = tauri?.core?.invoke;
const listen = tauri?.event?.listen;

if (!window.workspaceFiles && typeof invoke === "function") {
  const call = async (command, args = {}) => {
    try {
      return await invoke(command, args);
    } catch (error) {
      return { error: error?.message || String(error) };
    }
  };

  // Begin loading preferences and recovery data while editor scripts initialize.
  performance.mark('sm-ipc-start');
  let initial = call("startup").finally(() => performance.mark('sm-ipc-end'));
  window.workspaceFiles = {
    exportHtml: request => call("export_html", { request }),
    exportPdf: request => call("export_pdf", { request }),
    recentList: () => call("recent_list"),
    recentRecord: request => call("recent_record", {request}),
    recentRemove: request => call("recent_remove", {request}),
    recentClear: () => call("recent_clear"),
    recentOpen: request => call("recent_open", {request}),
    sessionLoad: () => call("session_load"),
    sessionOpenTab: key => call("session_open_tab", {key}),
    sessionOpenFolder: () => call("session_open_folder"),
    sessionSave: request => call("session_save", {request}),
    readExportImage: request => call("read_export_image", { request }),
    preferences: value => call("preferences", { value }),
    parentFolder: root => call("parent_folder", { root }),
    startup: () => {
      const result = initial ?? call("startup");
      initial = null;
      return result;
    },
    activeFolder: key => call("active_folder", { key }),
    takeOpenFiles: () => call("take_open_files"),
    onFilesPending: callback => {
      if (typeof listen === "function") {
        listen("application:files-pending", callback).catch(error => {
          console.error("Tauri file-open listener failed:", error);
        });
      }
      queueMicrotask(callback);
    },
    openDefaultApps: () => call("open_default_apps"),
    openFile: () => call("open_file"),
    // Image files are always imported relative to an already opened Markdown file.
    // Never pass a caller-selected destination path to the Rust backend.
    chooseImageAndImport: documentKey => call("choose_image_and_import", { documentKey }),
    importImageBytes: request => call("import_image_bytes", { request }),
    readImageAsset: request => call("read_image_asset", { request }),
    auditImageAssets: request => call("audit_image_assets", { request }),
    previewAssetMigration: request => call("preview_asset_migration", { request }),
    copyAssetMigration: request => call("copy_asset_migration", { request }),
    renameAssetMigration: request => call("rename_asset_migration", { request }),
    importDroppedImages: request => call("import_dropped_images", { request }),
    discardDroppedImages: tokens => call("discard_dropped_images", { tokens }),
    // Native OS drag-and-drop is queued by the Rust window event handler.
    openDroppedFiles: async () => [],
    save: request => call("save", { request }),
    saveAs: request => call("save_as", { request }),
    reloadEncoding: request => call("reload_encoding", { request }),
    inspect: key => call("inspect", { key }),
    writeRecovery: documents => call("write_recovery", { documents }),
    readRecovery: () => call("read_recovery"),
    onCloseRequested: callback => {
      if (typeof listen === "function") {
        listen("application:request-close", callback).catch(error => {
          console.error("Tauri close listener failed:", error);
        });
      }
    },
    approveClose: () => call("approve_close"),
    testFiles: async () => ({ error: "测试专用接口仅在 Electron 验证环境中提供。" }),
    chooseFolder: () => call("choose_folder"),
    list: (id, root) => call("list", { id, root }),
    read: (id, root) => call("read", { id, root }),
    createMarkdown: request => call("create_markdown", { request }),
    entryAction: request => call("entry_action", { request }),
    prepareFileRename: request => call("prepare_file_rename", { request }),
    renameFile: request => call("rename_file", { request }),
    recycleDocument: request => call("recycle_document", { request }),
    listRecycledDocuments: root => call("list_recycled_documents", { root }),
    referenceInventory: root => call("reference_inventory", { root }),
    checkWorkspaceReferences: request => call("check_workspace_references", { request }),
    restoreRecycledDocument: request => call("restore_recycled_document", { request }),
    describeLink: request => call("describe_link", { request }),
    activateLink: request => call("activate_link", { request }),
    fileAction: request => call("file_action", { request })
  };
}
