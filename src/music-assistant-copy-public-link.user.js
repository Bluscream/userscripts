// ==UserScript==
// @name         Music Assistant: Copy Public Link
// @namespace    https://github.com/Bluscream/userscripts
// @version      1.0.0
// @description  Adds "Copy Public Link" to the item menus of the Music Assistant web UI (needs the guest player plugin on the server).
// @author       Bluscream
// @homepageURL  https://github.com/Bluscream/userscripts
// @downloadURL  https://raw.githubusercontent.com/Bluscream/userscripts/master/src/music-assistant-copy-public-link.user.js
// @updateURL    https://raw.githubusercontent.com/Bluscream/userscripts/master/src/music-assistant-copy-public-link.user.js
// @match        https://music.minopia.de/*
// @match        https://music.tail230321.ts.net/*
// @run-at       document-start
// @inject-into  page
// @grant        none
// @noframes
// ==/UserScript==

/*
 * The app has two item menus, and both are given an extra entry in the app's own
 * menu item format, so the app itself renders the row and handles its keyboard,
 * click and closing:
 *
 *  - ItemContextMenu, opened by a "contextmenu" event on the app's event bus,
 *    which names the item it is for (itemUri). Used by lists, cards and search.
 *  - OverflowMenu, the three-dot menu of a detail page, rendered from the props of
 *    the DetailHero component, which also holds the item.
 */
(function () {
    'use strict';

    /**
     * @typedef {{ label: string, text?: string, icon?: unknown, action?: () => unknown }} MenuItem
     * @typedef {{ items: MenuItem[], itemUri?: string }} MenuEvent
     * @typedef {{ type: string, provider: string, id: string }} ItemRef
     */

    // The guest player pages (/s, /s/...) share the host but have no item menus.
    if (/^\/s(\/|$)/.test(location.pathname)) return;

    const PUBLIC_BASE = 'https://music.minopia.de';
    const RESOLVE_TIMEOUT_MS = 10_000;
    const TOAST_MS = 2500;
    const LABEL = 'Copy Public Link';
    const MENU_EVENT = 'contextmenu';
    const LOG_PREFIX = '[Copy Public Link]';

    const ITEM_URI = /^([^:/]+):\/\/(track|album|artist|playlist|radio)\/(.+)$/;
    // Known only by an external id, so there is nothing on the server to share.
    const EXTERNAL_PROVIDER = 'external';

    // Entries (translation keys) only a full item menu has; the play button's menu,
    // which names its item too, has none of them.
    const ITEM_MENU_LABELS = new Set([
        'show_info', 'add_playlist', 'refresh_item', 'find_on_music_services', 'update_metadata',
    ]);
    // The entry goes below the last of these, or at the end without any.
    const INSERT_AFTER = new Set(['share.open_preview', 'share_playlist', 'add_playlist']);

    /* ------------------------------------------------------------------ *
     *  Link
     * ------------------------------------------------------------------ */

    /** @returns {ItemRef | null} null for an item without a public page. */
    function parseItemUri(/** @type {unknown} */ uri) {
        const match = typeof uri === 'string' ? ITEM_URI.exec(uri) : null;
        if (!match || match[1] === EXTERNAL_PROVIDER) return null;
        return { provider: match[1], type: match[2], id: match[3] };
    }

    /**
     * The permanent link. The server picks the item's most lasting provider, as
     * library ids change; the item's own reference is the fallback.
     */
    async function resolvePublicLink(/** @type {ItemRef} */ ref) {
        const direct = `${PUBLIC_BASE}/s/${ref.type}/${ref.provider}/${encodeURIComponent(ref.id)}`;
        try {
            const response = await fetch(
                `/api_guest/resolve_url?url=${encodeURIComponent(direct)}`,
                { signal: AbortSignal.timeout(RESOLVE_TIMEOUT_MS) },
            );
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            const { canonical_url: canonical } = await response.json();
            if (!canonical) return direct;
            // Always the public host, whatever base the server was asked under.
            return PUBLIC_BASE + new URL(canonical).pathname;
        } catch (error) {
            console.warn(LOG_PREFIX, 'could not resolve the permanent link, using', direct, error);
            return direct;
        }
    }

    async function copyPublicLink(/** @type {ItemRef} */ ref) {
        const link = resolvePublicLink(ref);
        try {
            // Handed over as a promise: the write has to start within the click,
            // before the server has answered.
            await navigator.clipboard.write([
                new ClipboardItem({
                    'text/plain': link.then((url) => new Blob([url], { type: 'text/plain' })),
                }),
            ]);
            showToast('Public link copied.');
        } catch (error) {
            console.error(LOG_PREFIX, 'clipboard write failed', error);
            window.prompt('Could not write to the clipboard. Copy the public link here:', await link);
        }
    }

    /** @type {HTMLElement | undefined} */
    let toast;
    let toastTimer = 0;

    function showToast(/** @type {string} */ message) {
        toast?.remove();
        clearTimeout(toastTimer);
        toast = document.createElement('div');
        toast.setAttribute('role', 'status');
        toast.textContent = message;
        toast.style.cssText = `
            position: fixed; left: 50%; bottom: 120px; transform: translateX(-50%);
            z-index: 9999999; padding: 10px 16px; border-radius: 8px;
            border: 1px solid var(--border, #444); font-size: 14px; pointer-events: none;
            background: var(--popover, #232323); color: var(--popover-foreground, #fff);
            box-shadow: 0 4px 16px rgb(0 0 0 / 40%);`;
        document.body.append(toast);
        toastTimer = setTimeout(() => toast?.remove(), TOAST_MS);
    }

    /* ------------------------------------------------------------------ *
     *  Menu entry
     * ------------------------------------------------------------------ */

    /** A copy of the menu's items with the entry added; the app may reuse its array. */
    function withCopyEntry(/** @type {readonly MenuItem[]} */ items, /** @type {ItemRef} */ ref) {
        const entry = {
            label: LABEL,
            text: LABEL,
            icon: 'mdi-link-variant',
            action: () => copyPublicLink(ref),
        };
        const after = items.findLastIndex((item) => INSERT_AFTER.has(item.label));
        return items.toSpliced(after === -1 ? items.length : after + 1, 0, entry);
    }

    const hasCopyEntry = (/** @type {readonly MenuItem[]} */ items) =>
        items.some((item) => item.label === LABEL);

    /* ------------------------------------------------------------------ *
     *  Vue component tree
     *  A production build leaves no link from an element to its component,
     *  so components are looked up from the app's root.
     * ------------------------------------------------------------------ */

    /** The first component below a vnode that matches, or undefined. */
    function findComponent(/** @type {any} */ vnode, /** @type {(instance: any) => boolean} */ matches) {
        const pending = [vnode];
        while (pending.length) {
            const node = pending.pop();
            if (!node || typeof node !== 'object') continue;
            if (Array.isArray(node)) {
                pending.push(...node);
                continue;
            }
            if (node.component) {
                if (matches(node.component)) return node.component;
                pending.push(node.component.subTree);
            }
            if (node.suspense) pending.push(node.suspense.activeBranch);
            if (Array.isArray(node.children)) pending.push(node.children);
        }
        return undefined;
    }

    const isNamed = (/** @type {any} */ instance, /** @type {string} */ name) =>
        instance.type.__name === name;

    /** The header of the open detail page, or undefined on any other page. */
    function findDetailHero() {
        const root = /** @type {any} */ (document.querySelector('#app'))?._vnode;
        return findComponent(root, (instance) => isNamed(instance, 'DetailHero'));
    }

    /* ------------------------------------------------------------------ *
     *  Detail page: three-dot menu
     * ------------------------------------------------------------------ */

    // Runs ahead of the app's own handler, so the entry is there when the menu renders.
    function onMenuTrigger(/** @type {Event} */ event) {
        const target = event.target;
        if (!(target instanceof Element)) return;
        if (!target.closest('.detail-hero [data-slot="dropdown-menu-trigger"]')) return;

        const hero = findDetailHero();
        const ref = parseItemUri(hero?.props.item?.uri);
        if (!ref) return;
        const menu = findComponent(hero.subTree, (instance) => isNamed(instance, 'OverflowMenu'));
        if (!menu || hasCopyEntry(menu.props.items)) return;
        menu.props.items = withCopyEntry(menu.props.items, ref);
    }

    for (const type of ['pointerdown', 'keydown', 'click']) {
        window.addEventListener(type, onMenuTrigger, true);
    }

    /* ------------------------------------------------------------------ *
     *  Event bus: every other item menu
     * ------------------------------------------------------------------ */

    /** The item of a detail page whose own menu this is (the bar on a phone). */
    function detailItemUri(/** @type {readonly MenuItem[]} */ items) {
        const hero = findDetailHero();
        const owner = hero && findComponent(hero.subTree, (instance) => instance.props.menuItems === items);
        return owner && hero.props.item?.uri;
    }

    function onMenuEvent(/** @type {MenuEvent} */ event) {
        // An error here would keep the app's own handler from opening the menu.
        try {
            if (hasCopyEntry(event.items)) return;
            if (!event.items.some((item) => ITEM_MENU_LABELS.has(item.label))) return;
            const ref = parseItemUri(event.itemUri ?? detailItemUri(event.items));
            if (ref) event.items = withCopyEntry(event.items, ref);
        } catch (error) {
            console.error(LOG_PREFIX, 'could not extend the menu', error);
        }
    }

    /**
     * Put our handler first in the bus's list of menu handlers, as the app's one
     * reads the items as soon as it runs. The app replaces the list when it drops
     * its handlers (on logout), so later lists get ours too.
     */
    function hookEventBus(/** @type {Map<string, Function[]>} */ handlersByEvent) {
        const nativeSet = Map.prototype.set;
        handlersByEvent.set = function (type, handlers) {
            if (type === MENU_EVENT && !handlers.includes(onMenuEvent)) handlers.unshift(onMenuEvent);
            return nativeSet.call(this, type, handlers);
        };
        handlersByEvent.set(MENU_EVENT, handlersByEvent.get(MENU_EVENT) ?? []);
    }

    const isHandlerList = (/** @type {unknown} */ value) =>
        Array.isArray(value) && value.every((handler) => typeof handler === 'function');

    /**
     * The event bus (mitt) is private to the app's bundle, but keeps its handlers in
     * a Map. It is caught when the app registers its menu handler; the patch is
     * removed right there, so it is gone once the UI is up.
     */
    function catchEventBus() {
        const nativeSet = Map.prototype.set;
        /** @this {Map<unknown, unknown>} */
        function catchingSet(/** @type {unknown} */ key, /** @type {unknown} */ value) {
            const result = nativeSet.call(this, key, value);
            if (key === MENU_EVENT && isHandlerList(value)) {
                Map.prototype.set = nativeSet;
                hookEventBus(/** @type {Map<string, Function[]>} */ (this));
            }
            return result;
        }
        Map.prototype.set = catchingSet;
    }

    catchEventBus();
})();
