import { css_paths, lib_paths } from '../src/gui/src/static-assets.js';
import { home, localServices, openStorage } from './storage.js';
import { installI18n } from '../src/gui/src/i18n/i18nCore.js';
import en from '../src/gui/src/i18n/translations/en.js';

const lifUtil = globalThis.$lif && await import('lif-kernel/util');
const params = new URLSearchParams(location.search);
const localApps = location.hostname === 'localhost' && params.get('apps') === 'local';
const appSource = localApps ? '/.lif/local/puter-apps//lif/' : '/.lif/git/github.com/lif-zone/puter-apps/lif/';

function load (src, css = false) {
    return new Promise((resolve, reject) => {
        const node = document.createElement(css ? 'link' : 'script');
        if ( css ) {
            node.rel = 'stylesheet';
            node.href = src;
        } else {
            // Preserve the GUI's script order while fetching in parallel.
            node.async = false;
            node.src = src;
        }
        node.onload = resolve;
        node.onerror = () => reject(new Error('Could not load ' + src));
        document.head.append(node);
    });
}

function route () {
    const [tab, ...parts] = location.hash.slice(1).split('/');
    let path = null;
    if ( tab === 'files' && parts.length ) {
        try { path = decodeURIComponent('/' + parts.join('/')); } catch { /* open home */ }
    }
    return { tab: tab || 'apps', path };
}

async function boot () {
    const app = globalThis.$lif?.boot?.pkg?.lif?.args?.app
        || lifUtil?.lif_url_parse().args[0] || params.get('app');
    if ( app ) {
        const { launch } = await import(appSource + 'launch.js');
        return launch(app, { localServices, openStorage });
    }

    document.title = 'Puter · LIF';
    const viewport = document.createElement('meta');
    viewport.name = 'viewport';
    viewport.content = 'width=device-width, initial-scale=1';
    document.head.append(viewport);
    const [storage] = await Promise.all([
        openStorage(),
        ...css_paths.map(src => load(src, true)),
        load(new URL('./local.css', import.meta.url).href, true),
        ...lib_paths.filter(src => !src.includes('socket.io')).map(src => load(src)),
    ]);
    const touchTablet = isMobile.tablet && !matchMedia('(hover: hover)').matches;
    document.body.classList.add(isMobile.phone ? 'device-phone' : touchTablet ? 'device-tablet' : 'device-desktop');
    window.icons = new Proxy({}, { get: (_, name) => '/icons/' + name });
    window.puter_gui_enabled = true;
    window.gui_origin = location.origin;
    window.url_query_params = new URLSearchParams(location.search);
    window.gui_params = {
        localFiles: { user: { username: home.slice(1), uuid: 'local', is_temp: false, profile: {} } },
    };
    window.max_item_name_length = 255;
    window.is_dashboard_mode = true;
    window.parseDashboardRoute = route;
    window.dashboard_initial_route = route();
    await import('../src/gui/src/init_sync.js');
    await import('../src/gui/src/globals.js');
    window.puter = localServices(storage);
    window.docs_path = window.documents_path;
    window.user_preferences = {
        language: 'en',
        show_hidden_files: await puter.kv.get('user_preferences.show_hidden_files') === true,
    };
    window.listSupportedLanguages = () => [en];
    installI18n({ en });
    await import('../src/gui/src/init_async.js');
    await import('../src/gui/src/helpers.js');
    await import('../src/gui/src/UI/UIDesktop.js');
    const { default: dashboard } = await import('../src/gui/src/UI/Dashboard/UIDashboard.js');
    const { setup } = await import('./apps.js');
    const events = new EventTarget();
    const socket = {
        id: crypto.randomUUID(),
        on: (name, fn) => events.addEventListener(name, event => fn(event.detail)),
        emit: (name, payload) => events.dispatchEvent(new CustomEvent(name, { detail: payload })),
    };
    const catalog = await import(appSource + 'catalog.js').catch(err => {
        console.warn('Puter Apps unavailable', err);
    });
    setup(catalog, lifUtil);
    await dashboard({ socket, notifications: false });
}

try {
    await boot();
} catch (err) {
    console.error(err);
    const message = document.createElement('pre');
    message.textContent = 'Puter · LIF\n' + err.message;
    document.body.append(message);
}
