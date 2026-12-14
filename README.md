# Magik Nodes First — 0.2.8

A frontend-only ComfyUI extension that puts Magik nodes first and lets you choose their order. No frontend rebuild or Python dependencies are required.

## Install or update

Replace the existing folder with this one:

`<your-comfyui>/custom_nodes/comfyui-magik-nodes-first-js/`

`__init__.py` and `web/` must be directly inside that folder. Keep only one installed copy. Restart ComfyUI and hard-refresh the app/browser with Ctrl+Shift+R.

## Edit the order

**Right-click an empty part of the canvas → Magik node order…**

- Drag rows, use the up/down or top/bottom buttons, or press Alt+Up/Down while a row has focus.
- Click **Save order** to apply and persist the preference in ComfyUI's user settings.
- **Cancel** discards changes. **Reset to default** prepares the default order; click Save to commit it.
- Reopen any existing search or context menu after saving to refresh its results.

The list uses backend node IDs so similarly named nodes remain distinct. Installed Magik nodes are included even if currently hidden from native search; native visibility and socket-compatibility filters still govern the actual results. Saved entries for temporarily unavailable nodes retain their position and are labeled as unavailable. New nodes that do not yet have a saved position follow the explicitly ordered nodes.

Your ordering applies to matching Magik nodes in:

- Native Add Node menus and nested categories.
- Typed search and empty-search suggestions.
- Legacy search, where it uses native registry enumeration.
- Native wire-release suggested nodes.

Wire-release suggestions are additionally sorted by socket fit: when you release a dragged wire (or add an input/output type filter in search), proposed nodes with an exact matching socket type come first, then wildcard (`*`) matches, then the remaining results. Your Magik order still applies within each group. This covers both the search box opened on wire release and the Add Node menu of the wire-release context menu. For example, extending a VAE input lists nodes with a VAE output first.

Native category nesting and menu separators are preserved. A category is positioned according to its earliest ranked eligible Magik descendant; nodes stay inside their existing categories. Other nodes retain their native relative order after Magik nodes. Socket compatibility and search matching are unchanged.

The existing **Prioritize Magik nodes** toggle in Settings still controls the feature. Disabling it restores native ordering; your saved custom order is retained for when you enable it again. Saving a custom order does not rewrite node IDs, workflows, frequency records, or node definitions.

## Scope and compatibility

Menus, searches and wire suggestions were confirmed working by the user in 0.1.1. Sidebar-specific support is excluded by request. Version 0.2.0 removes the sidebar lifecycle hooks and DOM observers; the shared category-organization hook remains for search category navigation and may also affect native views that use the same service.

This extension uses internal runtime hooks for the ComfyUI frontend 1.55.x–1.61.x builds. It recognizes the `settingStore-*.js` and `vendor-vue-core-*.js` asset chunks by name pattern (not by content hash, so frontend releases that rename the hashed suffix keep working). From frontend ~1.59 the `nodeDef` and `nodeFrequency` stores moved out of the setting bundle into their own statically-imported chunk (e.g. `nodeDefStore-*.js`); the extension therefore discovers their accessors by scanning the already-loaded asset chunks for a Pinia accessor whose `$id` matches, and creates the stores through the application's existing Pinia. Stores already created by the app are reused as-is. The `topNodeDefs` computed is taken from whichever store exposes it (`nodeFrequency` or `nodeDef`), so builds that move the computed are handled.

The node organization service is best-effort and never delays installation. It is checked in the setting bundle at install time, and if it is not there a bounded background probe (six attempts, five seconds apart) scans the loaded asset chunks and follows their dynamic-import references. If the service is found, the category-organization hook is installed and the warning cleared; if not, the extension reports it in `magikNodesFirst.status().warnings` and search category navigation keeps native order while search results, context menus, wire suggestions and empty-search keep the custom order. Some builds inline the service without re-exporting it, in which case it cannot be hooked. A different frontend build may still need a bridge update. It does not replace or freeze your installed frontend. Third-party node pickers that bypass native services may need separate integration.

Startup is deferred until after ComfyUI's setup hook returns. Lazy stores are created through their native accessors in the existing application Pinia once the Vue app has mounted. Missing prerequisites are retried for roughly 20 seconds (100 attempts x 200 ms); failures include their names.

## Diagnostics and removal

The developer-console diagnostic remains available, including when installation fails:

```javascript
console.log(JSON.stringify(magikNodesFirst.status(), null, 2))
```

You can also open the editor with:

```javascript
magikNodesFirst.editOrder()
```

Once installed, `customOrder` in the status output contains the saved backend IDs. `magikNodesFirst.restore()` disables and restores hooks in the current session; refresh to fully unload them. If startup failed, `magikNodesFirst.retry()` retries it. To uninstall, remove the extension folder, restart ComfyUI and refresh.

## Verification

Automated checks cover explicit ranking, normalization, new/missing nodes, duplicate display names, nested category ordering, menu separators, search cutoffs, socket-fit ranking for wire-release suggestions, compatibility membership, saving/cancelling/resetting the editor, save failure, drag event handling, startup and restoration. The editor tests use a minimal DOM fixture: they verify its actions and state, not visual appearance or native browser drag behavior. Integration tests use the supplied production Vue/Pinia runtime and mock browser/service objects. The updated dialog still needs a live browser check.

To run the dependency-free tests with Node.js 22.15+:

```bash
node --test tests/*.test.mjs
```

Production-runtime tests skip unless you point to an extracted copy of your original frontend package:

```bash
MAGIK_FRONTEND_STATIC="/path/to/comfyui_frontend_package/static" \
  node --test tests/*.test.mjs
```

The compiled frontend is not redistributed. Node.js is needed only to run development tests, not to use this extension.

License: GPL-3.0-only.
