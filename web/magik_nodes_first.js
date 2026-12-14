import { app } from '../../scripts/app.js';
import { isMagik, orderMenu, wrapMethod, wrapSearch, replaceComputed, deferInstallation, getOrCreateStore, findStoreAccessors, isOrganizationService, findExport } from './priority.mjs';

import {normalizeOrder, nodeId, nodeRank, rankItems, rankItemsBy, rankNodes, rankNodesFit, rankTree, menuRank, menuFit, socketFilter, linkFilter, fitRank} from './order.mjs';
import {openOrderEditor} from './order_editor.mjs';

const ORDER_SETTING = 'Magik.NodesFirst.Order';
const SETTING = 'Magik.NodesFirst.Enabled';
// Build gate by module *name*, not by content hash: ComfyUI's bundler renames
// e.g. settingStore-DZ2-HL-F.js on every frontend release, which broke the
// previous exact-filename gate. A stable name + hashed suffix now matches.
const REVIEWED = {
  service: 'settingStore',
  vue: 'vendor-vue-core'
};
let control, startup;
const diagnostics = {
  get active() { return control?.active ?? false; },
  status() { return control?.status() ?? startup?.status() ?? {phase: 'registered', active: false}; },
  restore() { if (control) return control.restore(); startup?.cancel(); return diagnostics.status(); },
  retry() { return startup?.retry() ?? false; }
};
if (!globalThis.magikNodesFirst?.active) globalThis.magikNodesFirst = diagnostics;
function unavailable(missing) {
  const error = Error(`Waiting for: ${missing.join(', ')}`);
  error.retryable = true; error.missing = missing; return error;
}
function loadedUrls() {
  return [...new Set([
    ...performance.getEntriesByType('resource').map(e => e.name),
    ...[...document.querySelectorAll('script[src],link[href]')].map(e => e.src || e.href)
  ])].map(url => new URL(url, document.baseURI)).filter(url => url.origin === location.origin);
}
function loadedModule(name) {
  const pattern = new RegExp(`/${name}-[A-Za-z0-9_-]+\\.js$`);
  return loadedUrls().find(url => pattern.test(url.pathname))?.href;
}
// The resource-timing buffer is capped (~250 entries) and can drop chunk URLs;
// fall back to the asset references in the entry HTML.
async function htmlJsUrls() {
  try {
    const text = await (await fetch(location.href)).text();
    return [...text.matchAll(/(?:src|href)\s*=\s*["']([^"']+\.js)["']/g)].map(m => new URL(m[1], document.baseURI).href);
  } catch { return []; }
}
// The organization service may sit in a lazily loaded chunk that is not in the
// resource list yet. Crawl dynamic-import references starting from the loaded
// asset directory (bounded); freshly imported chunks appear as new resources.
// Results and fetched sources are cached across install retries so each attempt
// only scans newly loaded URLs.
const orgProbe = {found: undefined, checked: new Set(), fetched: new Map()};
async function findOrganization(serviceUrl) {
  if (orgProbe.found) return orgProbe.found;
  const rootPath = new URL('.', serviceUrl).pathname;
  const isAsset = url => url.origin === location.origin && url.pathname.endsWith('.js') && url.pathname.startsWith(rootPath);
  let queue = loadedUrls().filter(isAsset).map(url => url.href).filter(href => !orgProbe.checked.has(href));
  for (let round = 0; round < 3 && queue.length; round++) {
    const found = await findExport(queue, url => import(url), isOrganizationService);
    if (found) { orgProbe.found = found; return found; }
    const next = [];
    for (const url of queue) {
      orgProbe.checked.add(url);
      let text = orgProbe.fetched.get(url);
      if (text === undefined) {
        try { text = await (await fetch(url)).text(); } catch { text = null; }
        orgProbe.fetched.set(url, text);
      }
      if (!text) continue;
      for (const match of text.matchAll(/import\(\s*["']([^"']+\.js)["']/g)) {
        let href;
        try { href = new URL(match[1], url).href; } catch { continue; }
        if (!orgProbe.checked.has(href) && !next.includes(href) && isAsset(new URL(href))) next.push(href);
      }
    }
    for (const url of loadedUrls()) if (isAsset(url) && !orgProbe.checked.has(url.href) && !next.includes(url.href)) next.push(url.href);
    queue = next;
  }
  return undefined;
}
function namedExport(module, name) {
  const fn = Object.values(module).find(value => typeof value === 'function' && value.name === name);
  if (!fn) throw Error(`Missing bundled Vue export: ${name}`);
  return fn;
}
async function install(isCancelled = () => false) {
  if (globalThis.magikNodesFirst?.active) throw Error('Magik Nodes First is already installed');
  let serviceUrl = loadedModule(REVIEWED.service), vueUrl = loadedModule(REVIEWED.vue);
  if (!serviceUrl || !vueUrl) {
    const pattern = name => new RegExp(`/${name}-[A-Za-z0-9_-]+\\.js$`);
    const extra = (await htmlJsUrls()).map(href => new URL(href)).filter(url => url.origin === location.origin);
    serviceUrl ??= extra.find(url => pattern(REVIEWED.service).test(url.pathname))?.href;
    vueUrl ??= extra.find(url => pattern(REVIEWED.vue).test(url.pathname))?.href;
  }
  if (!serviceUrl || !vueUrl) throw unavailable([!serviceUrl && 'reviewed service module', !vueUrl && 'reviewed Vue module'].filter(Boolean));
  const [bundle, runtime] = await Promise.all([import(serviceUrl), import(vueUrl)]);
  const vue = Object.fromEntries(['computed', 'ref', 'toRaw', 'isRef', 'getActivePinia'].map(name => [name, namedExport(runtime, name)]));
  const element = document.getElementById('vue-app');
  const vueApp = element?.__vue_app__;
  const pinia = vueApp?.config.globalProperties.$pinia ?? vue.getActivePinia();
  const stores = pinia?._s;
  // Setup stores are lazy. Create them through their exported useStore accessor,
  // with the application's existing Pinia, rather than waiting for a search to open.
  let defs = getOrCreateStore(pinia, bundle, 'nodeDef');
  let frequency = getOrCreateStore(pinia, bundle, 'nodeFrequency');
  // Frontend >= ~1.59 moved the node stores out of the reviewed bundle into their own
  // chunk (e.g. nodeDefStore-*.js) that the app imports statically, so the accessor is
  // no longer exported from the bundle. Scan already-loaded chunks for it; pinia._s still
  // wins whenever the app has created the stores. Store creation needs the application
  // Pinia, so it is skipped (and retried by deferInstallation) until the Vue app mounts.
  if (pinia && (!defs || !frequency)) {
    const wanted = [!defs && 'nodeDef', !frequency && 'nodeFrequency'].filter(Boolean);
    const accessors = await findStoreAccessors(
      loadedUrls().filter(url => url.pathname.endsWith('.js')).map(url => url.href),
      url => import(url), wanted);
    defs ??= accessors.get('nodeDef')?.(pinia);
    frequency ??= accessors.get('nodeFrequency')?.(pinia);
  }
  // The organization service is best-effort and never blocks installation: check the
  // bundle here, and let the background probe below install the hook if it appears later.
  let organization = Object.values(bundle).find(isOrganizationService);
  // Newer builds moved the topNodeDefs computed from nodeFrequency to nodeDef.
  const topStore = [frequency, defs].find(store => store && vue.isRef(Object.getOwnPropertyDescriptor(vue.toRaw(store), 'topNodeDefs')?.value));
  const graph = globalThis.LiteGraph;
  const missing = [
    !element && 'Vue root element', !vueApp && 'mounted Vue app',
    !stores && 'Pinia store registry', !defs && 'nodeDef store',
    !defs?.nodeSearchService && 'node search service', !topStore && 'topNodeDefs computed',
    !graph?.ContextMenu && 'LiteGraph context menu'
  ].filter(Boolean);
  if (missing.length) throw unavailable(missing);
  if (isCancelled()) throw Error('Installation cancelled before installing hooks');
  const enabled = vue.ref(app.extensionManager.setting.get(SETTING) !== false);
  const customOrder = vue.ref(normalizeOrder(app.extensionManager.setting.get(ORDER_SETTING)));
  const orderNodes = (nodes, resolve) => rankNodes(nodes, customOrder.value, resolve);
  // Wire-release searches carry an input/output type filter: exact socket matches
  // first, wildcard matches next, saved Magik order within each tier.
  const searchFit = context => fitRank(socketFilter(context?.filters));
  const orderSearch = (nodes, context) => rankNodesFit(nodes, customOrder.value, searchFit(context));
  const preferSearch = (node, context) => isMagik(node) || searchFit(context)(node) === 0;
  const restores = [];
  let orgProbeTimer;
  const state = {version: '0.2.8', phase: 'installed', active: true, enabled: enabled.value, build: REVIEWED.service, hooks: {}, customOrder: customOrder.value,
    warnings: organization ? [] : ['exported node organization service not found; search category navigation keeps native order']};
  function add(name, restore) { restores.push(restore); state.hooks[name] = true; }
  const api = {
    get active() { return state.active; },
    setEnabled(value) { if (!state.active) return; enabled.value = value !== false; state.enabled = enabled.value; },
    setOrder(value) { customOrder.value = normalizeOrder(value); state.customOrder = customOrder.value; },
    editOrder() {
      openOrderEditor({
        getNodes: () => (Array.isArray(defs.nodeDefs) ? defs.nodeDefs : defs.visibleNodeDefs ?? []).filter(isMagik),
        readOrder: () => customOrder.value,
        async saveOrder(value) {
          if (!state.active) throw Error('Extension is no longer active. Refresh the page.');
          const next = normalizeOrder(value);
          await app.extensionManager.setting.set(ORDER_SETTING, next);
          api.setOrder(next);
        }
      });
    },
    status() { return JSON.parse(JSON.stringify(state)); },
    retry() { return startup?.retry() ?? false; },
    restore() {
      if (!state.active) return api.status();
      state.active = false; state.phase = 'restored'; enabled.value = false;
      if (orgProbeTimer !== undefined) { clearTimeout(orgProbeTimer); orgProbeTimer = undefined; }
      let skipped = 0;
      for (const restore of [...restores].reverse()) {
        try { if (restore() === false) skipped++; } catch (e) { console.warn('[Magik Nodes First] Restore:', e); skipped++; }
      }
      restores.length = 0;
      state.restoreSkipped = skipped;
      console.info('[Magik Nodes First] Disabled and restored. Refresh to fully unload the extension.');
      return api.status();
    }
  };
  try {
    add('searchBeforeCutoff', wrapSearch(defs.nodeSearchService, () => enabled.value, orderSearch, preferSearch));
    add('emptySearch', replaceComputed(topStore, 'topNodeDefs', vue, original => {
      if (!enabled.value) return original;
      const visible = defs.visibleNodeDefs, allowed = new Set(visible.map(n => n.name));
      // Re-resolve the frequency store lazily: it may be created after installation.
      const freq = frequency ?? pinia?._s?.get?.('nodeFrequency');
      const ranked = (freq?.nodeNamesByFrequency ?? []).flatMap(name => {
        const node = typeof defs.getNodeDefByName === 'function' ? defs.getNodeDefByName(name) : visible.find(n => n.name === name);
        return node && allowed.has(name) ? [node] : [];
      });
      const existing = new Set(ranked.map(n => n.name));
      return orderNodes([...ranked, ...visible.filter(n => isMagik(n) && !existing.has(n.name))]).slice(0, 64);
    }));
    const applyOrganization = service => {
      if (!service || !state.active || state.hooks.categoryAndClassicSidebar) return false;
      add('categoryAndClassicSidebar', wrapMethod(service, 'organizeNodes', original => function(...args) {
        const tree = original.apply(this, args); return enabled.value ? rankTree(tree, nodeRank(customOrder.value)) : tree;
      }));
      state.warnings = [];
      return true;
    };
    if (!applyOrganization(organization)) {
      console.warn('[Magik Nodes First] Node organization service not found yet; probing in the background. Search, menus and suggestions still reorder.');
      // Best-effort: the service may live in a lazily loaded chunk. Never block installation
      // on it; re-probe a bounded number of times and install the hook if it appears. The timer
      // is cancellable so restore() stops the probe instead of leaving a pending timeout.
      const wait = ms => new Promise(resolve => { orgProbeTimer = setTimeout(resolve, ms); });
      void (async () => {
        for (let round = 0; round < 6 && state.active && !state.hooks.categoryAndClassicSidebar; round++) {
          await wait(5000);
          if (!state.active || state.hooks.categoryAndClassicSidebar) break;
          const service = await findOrganization(serviceUrl);
          if (service) { organization = service; applyOrganization(service); }
        }
      })();
    }
    // Native legacy search enumerates the registry in all its filtering passes.
    // A proxy changes enumeration order, preserving every key and constructor.
    const originalRegistry = graph.registered_node_types;
    const registryProxy = new Proxy(originalRegistry, {
      ownKeys(target) {
        const keys = Reflect.ownKeys(target);
        return enabled.value ? orderNodes(keys, key => typeof key === 'string' ? target[key] : null) : keys;
      }
    });
    graph.registered_node_types = registryProxy;
    add('legacySearchEnumeration', () => {
      if (graph.registered_node_types !== registryProxy) return false;
      graph.registered_node_types = originalRegistry; return true;
    });
    const previousMenu = graph.ContextMenu;
    const proxyMenu = new Proxy(previousMenu, {
      construct(target, args, newTarget) {
        let next = args;
        if (enabled.value && Array.isArray(args[0])) {
          const canvas = app.canvasOrUndefined;
          const filter = canvas?.filter || canvas?.graph?.filter;
          const score = menuRank(graph.registered_node_types, customOrder.value, filter);
          // Menus opened from a released wire rank socket-fitting nodes first.
          const link = linkFilter(canvas?.linkConnector?.renderLinks?.[0]);
          let rankRun = run => rankItems(run, score);
          if (link) {
            const fit = fitRank(link);
            const allDefs = Array.isArray(defs.nodeDefs) ? defs.nodeDefs : defs.visibleNodeDefs ?? [];
            const defById = new Map(allDefs.map(node => [nodeId(node), node]));
            const entryFit = menuFit(graph.registered_node_types, filter, `${link.side}:${link.values.join(',')}`, node => fit(defById.get(nodeId(node)) ?? node));
            rankRun = run => rankItemsBy(run, entry => [entryFit(entry), score(entry)]);
          }
          next = [orderMenu(args[0], () => false, rankRun), ...args.slice(1)];
        }
        return Reflect.construct(target, next, newTarget);
      }
    });
    graph.ContextMenu = proxyMenu;
    add('nativeContextMenusAndWireDefaults', () => {
      if (graph.ContextMenu !== proxyMenu) return false;
      graph.ContextMenu = previousMenu; return true;
    });
    globalThis.magikNodesFirst = api;
    console.info('[Magik Nodes First] Installed. Right-click the canvas → Magik node order…');
    return api;
  } catch (error) {
    api.restore(); throw error;
  }
}
app.registerExtension({
  name: 'Magik.NodesFirst',
  settings: [{id: SETTING, name: 'Prioritize Magik nodes', category: ['Magik', 'Nodes', 'Priority'], type: 'boolean', defaultValue: true,
    onChange(value) { control?.setEnabled(value); }},
    {id: ORDER_SETTING, name: 'Magik node display order', type: 'hidden', defaultValue: [], onChange(value) { control?.setOrder(value); }}],
  getCanvasMenuItems() { return [{content: 'Magik node order…', callback: () => { if (control?.active) control.editOrder(); else console.warn('[Magik Nodes First] Editor unavailable:', diagnostics.status()); }}]; },
  setup() {
    if (startup || control?.active) return;
    // Do not return/await the installer: graph-ready initialization runs only
    // after ComfyUI's extension setup calls have finished.
    startup = deferInstallation({
      install,
      onSuccess(api) { control = api; },
      onStatus(status) {
        if (status.phase === 'failed') {
          console.error('[Magik Nodes First] Installation failed:', status);
        }
      }
    });
  }
});
