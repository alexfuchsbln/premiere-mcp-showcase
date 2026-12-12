// Allowlist: the only commands bridge and panel accept – exactly the MCP tools.
// Runs in the UXP panel (via <script>, sets globalThis.BridgeAllowed) and in Node (require).
(function () {
  const ALLOWED = [
    "status", "tree", "list", "create_bin", "import_files",
    "sequences", "create_sequence_from_bin", "create_rough_cut", "add_clip_markers", "save",
    "clip_info", "markers", "sequence_items",
    "plan_sort", "plan_status",
    "open_project", "create_project",
    "export_sequence", "export_xml", "package",
  ];
  if (typeof globalThis !== "undefined") globalThis.BridgeAllowed = ALLOWED;
  if (typeof module !== "undefined" && module.exports) module.exports = ALLOWED;
})();
