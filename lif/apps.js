import { createAppBrowser } from '../src/gui/src/UI/Dashboard/AppBrowser.js';
import UIWindow from '../src/gui/src/UI/UIWindow.js';
import mime from '../src/gui/src/lib/mime.js';
import { lif_url_tr } from 'lif-kernel/util';
import { home } from './storage.js';

const documents = home + '/Documents';

function download (blob, name) {
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}

async function refresh (parent) {
    if ( window.dashboard_object?.currentPath === parent ) {
        await window.dashboard_object.renderDirectory(parent, { consistency: 'strong' });
    }
}

async function appWindow (app, title, options = {}) {
    const el = await UIWindow({
        title, app, center: true, show_minimize_button: false, allow_user_select: true,
        width: Math.min(innerWidth, 690), height: Math.min(innerHeight, app === 'import' ? 255 : 480),
        body_content: '<div class="local-viewer"></div>', ...options,
    });
    return $(el).find('.local-viewer');
}

async function openFile (p) {
    try {
        let file = p && await puter.fs.stat(p);
        if ( file?.is_dir ) {
            location.hash = 'files' + encodeURI(file.path).replaceAll('#', '%23');
            return;
        }
        const blob = file && await puter.fs.read(file.uid);
        const media = /^(image|video|audio)\//.exec(blob && (blob.type || mime.getType(file.name)))?.[1];
        if ( media ) {
            const url = URL.createObjectURL(blob);
            const body = await appWindow('viewer', file.name, { on_close: () => URL.revokeObjectURL(url) });
            const viewer = document.createElement(media === 'image' ? 'img' : media);
            viewer.src = url;
            viewer.controls = true;
            body.append(viewer);
            return;
        }
        // Imported documents are never executed in the desktop origin.
        const text = blob?.type.startsWith('text/') || /\.(txt|log|md|json|js|css|csv|xml|html|py|ts|yaml|yml)$/i.test(p);
        if ( blob && (!text || blob.size > 4000000) ) return download(blob, file.name);

        let dirty = false;
        const body = await appWindow('editor', file?.name ?? i18n('local_editor'), {
            on_before_exit: () => !dirty || window.confirm(i18n('local_discard')),
        });
        const editor = $('<textarea spellcheck="false">').val(blob ? await blob.text() : '');
        const name = $('<input type="text">').attr('aria-label', i18n('local_filename'))
            .val(file?.name ?? i18n('local_new_file'));
        const save = $('<button class="button button-primary">').text(i18n('save'));
        const status = $('<span role="status">');
        body.append($('<div class="local-tools">').append(name, save, status), editor);
        save.on('click', async () => {
            save.prop('disabled', true);
            try {
                const value = name.val().trim();
                if ( !value || /[\\/]/.test(value) ) throw new Error(i18n('local_invalid_name'));
                const parent = p ? p.slice(0, p.lastIndexOf('/')) : documents;
                const target = parent + '/' + value;
                const overwrite = file?.path === target;
                const revision = overwrite ? file.revision : undefined;
                const content = editor.val();
                const data = new Blob([content], { type: blob?.type || 'text/plain' });
                file = await puter.fs.write(target, data, { overwrite, revision });
                body.closest('.window').find('.window-head-title').text(value).attr('title', value);
                dirty = content !== editor.val() || value !== name.val().trim();
                if ( !dirty ) status.text(i18n('local_saved'));
                await refresh(parent);
            } catch (err) {
                status.text(err.code === 'file_changed' ? i18n('local_conflict') : err.message);
            } finally {
                save.prop('disabled', false);
            }
        });
        editor.add(name).on('input', () => {
            dirty = true;
            status.empty();
        });
        editor.on('keydown', event => {
            if ( (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's' ) {
                event.preventDefault();
                if ( !save.prop('disabled') ) save.trigger('click');
            }
        });
        editor.trigger('focus');
    } catch (err) {
        window.alert(err.message);
    }
}

async function importUrl () {
    const body = await appWindow('import', i18n('local_import'));
    const form = $('<form class="local-tools">');
    const input = $('<input required type="url" placeholder="https://">').attr('aria-label', i18n('local_import'));
    const button = $('<button class="button button-primary">').text(i18n('download'));
    const status = $('<p role="status">');
    body.append($('<p>').text(i18n('local_import_hint')), form.append(input, button), status);
    form.on('submit', async event => {
        event.preventDefault();
        button.prop('disabled', true);
        status.text(i18n('local_import_busy'));
        try {
            const url = new URL(input.val());
            const response = await puter.net.fetch(url);
            if ( !response.ok ) throw new Error(response.status + ' ' + response.statusText);
            const name = url.pathname.split('/').pop() || 'download';
            const file = await puter.fs.write(documents + '/' + name, await response.blob(), { dedupeName: true, overwrite: false });
            status.text(i18n('local_import_saved', [file.path], false));
            await refresh(documents);
        } catch (err) {
            status.text(err.message);
        } finally {
            button.prop('disabled', false);
        }
    });
    input.trigger('focus');
}

async function fetchPublic (input, options = {}) {
    const url = new URL(input);
    if ( !['http:', 'https:'].includes(url.protocol) || url.username || url.password ) {
        throw new Error(i18n('local_invalid_url'));
    }
    const { lif_fetch } = await import('lif-kernel/tcpip');
    return lif_fetch(url.href, options);
}

export function setup (catalog) {
    window.gui_params.localFiles.open = openFile;
    puter.net = { fetch: fetchPublic };
    window.suggest_apps_for_fsentry = async options => {
        options.onSuccess?.([]);
        return [];
    };
    window.mutate_user_preferences = async changes => {
        Object.assign(window.user_preferences, changes);
        for ( const [key, value] of Object.entries(changes) ) {
            await puter.kv.set('user_preferences.' + key, value);
        }
    };
    window.trigger_download = async paths => {
        for ( const p of paths ) {
            const entry = await puter.fs.stat(p);
            if ( entry.is_dir ) {
                const row = $('<div>').attr({ 'data-path': p, 'data-is_dir': '1' });
                await window.zipItems(row[0], home);
            } else download(await puter.fs.read(p), entry.name);
        }
    };
    const apps = [
        { name: 'files', title: i18n('files'), icon: icons['folder.svg'], launch: () => { location.hash = 'files'; } },
        { name: 'editor', title: i18n('local_editor'), icon: icons['file-text.svg'], launch: () => openFile() },
        { name: 'import', title: i18n('local_import'), icon: icons['world.svg'], launch: importUrl },
        ...Array.from(catalog?.apps ?? [], ([name, title]) => ({
            name, title, icon: catalog.appRoot(name) + 'icon-128.png',
            launch: () => window.open(catalog.appLink(name, import.meta.url), '_blank', 'noopener'),
        })),
        { name: 'os', title: 'daedalOS', icon: icons['folder-desktop.svg'] },
        { name: 'meet', title: 'Meet', icon: icons['file-video.svg'] },
        { name: 'inscription', title: i18n('local_domain'), icon: icons['file-image.svg'] },
        { name: 'start', title: 'LIF', icon: icons['website.svg'] },
    ];
    window.addEventListener('dashboard-will-open', ({ detail: { tabs } }) => {
        const browser = createAppBrowser({
            editable: false, guestApps: apps,
            onLaunch: ({ appName }) => {
                const app = apps.find(item => item.name === appName);
                if ( !app ) return;
                if ( app.launch ) return app.launch();
                const base = location.hostname === 'localhost' ? 'https://start.pub.site' : location.href;
                window.open(lif_url_tr('https://' + app.name + '.lif', base), '_blank', 'noopener');
            },
        });
        tabs.splice(0, tabs.length, browser, tabs.find(tab => tab.id === 'files'));
    });
    window.addEventListener('dashboard-ready', ({ detail }) => {
        detail.window.find('.dashboard-user-options').empty().append(
            $('<div>').text(i18n('local_storage', [], false)),
            $('<a href="https://github.com/lif-zone/puter" target="_blank" rel="noopener">').text(i18n('local_source')),
        );
    });
}
