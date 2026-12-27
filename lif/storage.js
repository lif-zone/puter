import path from '../src/gui/src/lib/path.js';
import { dedupedName } from '../src/gui/src/helpers/dedupedName.js';

export const home = '/local';
const folders = ['Desktop', 'Documents', 'Photos', 'Videos', 'Audio', 'Public', 'AppData', 'Trash'];

function error (code, name) {
    return Object.assign(new Error(`${code}: ${name}`), { code, entry_name: name });
}

function entry (name, parent, blob) {
    const now = Math.floor(Date.now() / 1000);
    return {
        uid: crypto.randomUUID(), name, path: path.join(parent, name), created: now, modified: now,
        is_dir: !blob, size: blob?.size ?? 0, type: blob?.type ?? '', blob,
    };
}

export function initialFiles () {
    const files = new Map();
    for ( const p of [home, ...folders.map(name => home + '/' + name)] ) {
        files.set(p, {
            ...entry(path.basename(p), path.dirname(p)),
            immutable: true, is_trash: p === home + '/Trash',
        });
    }
    return files;
}

// Keep the directory and its Blob references in one transaction. A rename,
// replacement or recursive move must either commit in full or leave both paths intact.
export async function openStorage () {
    const db = await new Promise((resolve, reject) => {
        const request = indexedDB.open('lif-zone/puter', 1);
        request.onupgradeneeded = () => {
            const store = request.result.createObjectStore('local');
            store.put(initialFiles(), 'files');
            store.put(new Map(), 'kv');
        };
        request.onerror = () => reject(request.error);
        request.onsuccess = () => resolve(request.result);
    });
    db.onversionchange = () => db.close();
    return (key, write, fn) => new Promise((resolve, reject) => {
        const tx = db.transaction('local', write ? 'readwrite' : 'readonly');
        const store = tx.objectStore('local');
        const read = store.get(key);
        let result;
        tx.oncomplete = () => resolve(result);
        tx.onabort = () => reject(tx.error);
        read.onsuccess = () => {
            try {
                result = fn(read.result);
                if ( write ) store.put(read.result, key);
            } catch (err) {
                tx.abort();
                reject(err);
            }
        };
    });
}

function filename (name) {
    if ( !name || name === '.' || name === '..' || /[\/\\\0]/.test(name) ) throw error('invalid_name', name);
    return name;
}

function lookup (files, ref) {
    const key = typeof ref === 'string' ? ref : ref.uid || ref.path;
    const file = files.get(key) ?? [...files.values()].find(item => item.uid === key);
    if ( !file ) throw error('subject_does_not_exist', key);
    return file;
}

const children = (files, parent) => [...files.values()].filter(item => path.dirname(item.path) === parent);
const subtree = (files, root) => [...files.values()].filter(item => item.path === root || item.path.startsWith(root + '/'));

function describe (files, file) {
    const { blob, ...info } = file;
    if ( file.is_dir ) info.is_empty = !children(files, file.path).length;
    if ( file.shortcut_to ) info.shortcut_to_path = [...files.values()].find(f => f.uid === file.shortcut_to)?.path;
    return info;
}

function directory (files, p, create) {
    if ( (!p.startsWith(home + '/') && p !== home) || path.normalize(p) !== p || p.endsWith('/') ) {
        throw error('invalid_path', p);
    }
    if ( !files.has(p) && create ) {
        const parent = directory(files, path.dirname(p), true);
        files.set(p, entry(filename(path.basename(p)), parent.path));
    }
    const folder = lookup(files, p);
    if ( !folder.is_dir ) throw error('not_a_directory', p);
    return folder;
}

function destination (files, parent, name, options) {
    directory(files, parent, options.createMissingParents);
    filename(name);
    if ( options.dedupeName || options.rename ) name = dedupedName(name, children(files, parent).map(f => f.name));
    const p = path.join(parent, name);
    const existing = files.get(p);
    if ( existing && (!options.overwrite || existing.is_dir || existing.immutable) ) {
        throw error('item_with_same_name_exists', name);
    }
    return p;
}

function create (files, p, blob, options) {
    const parent = path.dirname(p);
    const target = destination(files, parent, path.basename(p), options);
    const prev = files.get(target);
    const item = entry(path.basename(target), parent, blob);
    if ( options.revision && options.revision !== prev?.revision ) throw error('file_changed', target);
    if ( blob ) item.revision = crypto.randomUUID();
    if ( prev ) {
        if ( !blob ) throw error('item_with_same_name_exists', item.name);
        item.uid = prev.uid;
        item.created = prev.created;
    }
    if ( options.shortcutTo ) item.shortcut_to = lookup(files, options.shortcutTo).uid;
    files.set(target, item);
    return describe(files, item);
}

function transfer (files, options, copy) {
    const source = lookup(files, options.source);
    if ( !copy && source.immutable ) throw error('immutable', source.path);
    const parent = options.destination ?? path.dirname(source.path);
    if ( parent === source.path || parent.startsWith(source.path + '/') ) throw error('invalid_destination', parent);
    const target = destination(files, parent, options.newName ?? source.name, options);
    const existing = files.get(target);
    if ( existing?.uid === source.uid || (existing && source.is_dir) ) throw error('item_with_same_name_exists', target);
    for ( const item of subtree(files, source.path) ) {
        const p = target + item.path.slice(source.path.length);
        if ( !copy ) files.delete(item.path);
        const next = { ...item, path: p, name: path.basename(p) };
        if ( copy ) {
            Object.assign(next, { uid: crypto.randomUUID(), immutable: false, is_trash: false });
            if ( item.blob ) next.revision = crypto.randomUUID();
        }
        if ( item === source && options.newMetadata ) next.metadata = options.newMetadata;
        files.set(p, next);
    }
    return { moved: describe(files, files.get(target)), overwritten: existing && { id: existing.uid } };
}

// Capture the dropped entries while the browser still grants access to the drag data.
function capture (item) {
    const entry = item.webkitGetAsEntry?.();
    if ( entry?.isDirectory ) return entry;
    return item.getAsFile ? item.getAsFile() : item;
}

async function collect (items, signal, prefix = '', result = []) {
    for ( const item of items ) {
        signal.throwIfAborted();
        if ( item?.isDirectory ) {
            const dir = prefix + filename(item.name);
            result.push({ name: dir, file: null });
            const reader = item.createReader();
            while ( true ) {
                const batch = await new Promise((resolve, reject) => reader.readEntries(resolve, reject));
                if ( !batch.length ) break;
                await collect(batch, signal, dir + '/', result);
            }
        } else {
            const file = item?.isFile ? await new Promise((resolve, reject) => item.file(resolve, reject)) : item;
            if ( !file?.name ) throw error('invalid_name', prefix);
            result.push({ name: prefix + (file.webkitRelativePath || filename(file.name)), file });
        }
    }
    return result;
}

async function callbacks (options, fn) {
    let result;
    try {
        result = await fn();
    } catch (err) {
        if ( !options.error ) throw err;
        return options.error(err);
    }
    await options.success?.(result);
    return result;
}

export function localServices (transaction) {
    const read = fn => transaction('files', false, fn);
    const write = fn => transaction('files', true, fn);
    const keyOf = key => typeof key === 'string' ? key : key.key;
    const kv = {
        get: key => transaction('kv', false, map => map.get(keyOf(key)) ?? null),
        set: (key, value) => transaction('kv', true, map => {
            map.set(keyOf(key), typeof key === 'string' ? value : key.value);
            return true;
        }),
        del: key => transaction('kv', true, map => map.delete(keyOf(key))),
        // Cap Table uses atomic appends to determine which concurrent save won.
        add: (key, items) => transaction('kv', true, map => {
            const previous = map.get(key) ?? [];
            if ( !Array.isArray(previous) || !Array.isArray(items) ) throw error('invalid_type', key);
            const next = previous.concat(items);
            map.set(key, next);
            return next;
        }),
        incr: (key, by = 1) => transaction('kv', true, map => {
            const value = (map.get(key) ?? 0) + by;
            map.set(key, value);
            return value;
        }),
        list: (pattern = '*', values = false) => transaction('kv', false, map =>
            [...map].filter(([key]) => key.startsWith(pattern.replace(/\*$/, '')))
                .map(([key, value]) => values ? { key, value } : key)),
    };
    const fs = {
        stat: ref => callbacks(ref, () => read(files => {
            const file = lookup(files, ref);
            const info = describe(files, file);
            if ( ref.returnSize && file.is_dir ) info.size = subtree(files, file.path).reduce((sum, f) => sum + f.size, 0);
            return info;
        })),
        readdir: ref => read(files => {
            const dir = lookup(files, ref);
            if ( !dir.is_dir ) throw error('not_a_directory', dir.path);
            return children(files, dir.path).map(file => describe(files, file));
        }),
        read: ref => read(files => {
            const file = lookup(files, ref);
            if ( file.is_dir ) throw error('is_a_directory', file.path);
            return file.blob;
        }),
        mkdir: (ref, opts = {}) => {
            const options = typeof ref === 'string' ? { ...opts, path: ref } : ref;
            return callbacks(options, () => write(files => create(files, options.path, null, options)));
        },
        write: (p, data, opts = {}) => write(files => create(files, p,
            data instanceof Blob ? data : new Blob([data], { type: 'text/plain' }), { overwrite: true, ...opts })),
        upload: (items, parent, opts = {}) => callbacks(opts, async () => {
            const id = crypto.randomUUID();
            const controller = new AbortController();
            const single = items instanceof Blob;
            const list = single ? [items] : Array.from(items, capture);
            await opts.init?.(id, controller);
            await opts.start?.();
            const entries = await collect(list, controller.signal);
            const folders = new Map();
            const uploaded = await write(files => entries.map(({ name, file }) => {
                controller.signal.throwIfAborted();
                const parts = name.split('/').map(filename);
                const leaf = parts.pop();
                const folder = folders.get(parts.join('/')) ?? path.join(parent, ...parts);
                const info = create(files, path.join(folder, leaf), file, {
                    dedupeName: !opts.overwrite, ...opts, createMissingParents: true,
                });
                if ( !file ) folders.set(name, info.path);
                return info;
            }));
            await opts.progress?.(id, 100);
            return single ? uploaded[0] : uploaded;
        }),
        rename: opts => callbacks(opts, () => write(files =>
            transfer(files, { source: opts.uid ?? opts.path, newName: opts.new_name }, false).moved)),
        move: opts => write(files => transfer(files, opts, false)),
        copy: opts => write(files => {
            const { moved, overwritten } = transfer(files, opts, true);
            return [{ copied: moved, overwritten }];
        }),
        delete: opts => callbacks(opts, () => write(files => {
            for ( const ref of [opts.paths ?? opts.path ?? opts].flat() ) {
                const root = lookup(files, ref);
                for ( const file of subtree(files, root.path) ) {
                    if ( file === root && opts.descendantsOnly ) continue;
                    if ( file.immutable ) throw error('immutable', file.path);
                    files.delete(file.path);
                }
            }
            return true;
        })),
        readdirSubdomains: async () => [],
        listShared: async () => ({ items: [] }),
    };
    return {
        fs, kv,
        workers: { list: async () => [] },
        hosting: { list: async callback => { callback?.([]); return []; } },
    };
}
